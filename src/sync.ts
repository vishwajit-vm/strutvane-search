/**
 * Keeping the index in step with the database, through the framework's model events.
 *
 * **After the outermost commit, never before.** Search listens to the framework's model events
 * (`post.created`, `post.updated`, `post.deleted`, `post.restored`), which the ORM emits only
 * after the outermost COMMIT (`Connection.afterCommit`) and drops on a rollback, a rolled-back
 * savepoint or a dry run. So a write that never became durable never reaches the index, whatever
 * transaction API opened it: `DB.transaction()`, `transaction()`, the CRUD routes or
 * {@link searchTransaction}.
 *
 * **The database decides what is indexed.** An event is only a hint that a key changed: search
 * re-reads that key through the model's ORM query (inside the row's tenant) and then
 * - indexes the row as it is now, when it exists and passes `shouldBeSearchable`;
 * - removes the key otherwise (deleted, soft-deleted, out of a global scope, rejected).
 * So events that arrive late, twice or out of order still leave the index equal to the database,
 * and an event emitted by other code (the bus is open) can only re-sync a key, never plant data.
 *
 * **Where the events come from.**
 * - In an app, `SearchServiceProvider` subscribes to the app's event bus (integration map: domain
 *   events) for every searchable model, including models imported after boot.
 * - In scripts and tests, {@link runWithSearch} (or `runWithModelEvents(searchModelEvents(), …)`)
 *   puts a model-event dispatcher in scope that syncs and then hands the event on to any
 *   dispatcher that was already there; the app's own listener then skips it, so nothing is
 *   indexed twice.
 *
 * **Switching it off.** {@link withoutSyncingToSearch} is checked when the event is delivered
 * (after the commit), so wrap the whole transaction in it, not only the writes inside.
 *
 * **Failures after the commit** follow the manager's `onSyncError`: `report` (default) logs them
 * and lets the request finish (the row *is* saved; `node strut search:import` repairs the index),
 * `throw` lets them reach the caller (or the event bus's error reporter).
 *
 * @module
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import {
  currentModelEvents,
  currentTenant,
  defaultConnection,
  type ModelEventDispatcher,
  type ModelEventVerb,
  modelEventName,
  runWithModelEvents,
  runWithTenant,
} from '@strutvane/framework/database'
import { buildDocument, documentKey, primaryKeyOf, tenantColumnOf } from './definition.ts'
import { SearchError } from './errors.ts'
import {
  type IndexJob,
  maybeCurrentSearch,
  type SearchManager,
  withSearchManager,
} from './manager.ts'
import { attribute } from './model.ts'
import { indexFor, type SearchableModel } from './settings.ts'

/** The model events search listens to. */
export const SYNC_VERBS: readonly ModelEventVerb[] = Object.freeze([
  'created',
  'updated',
  'deleted',
  'restored',
])

/** Inside {@link withoutSyncingToSearch}: model writes don't touch the index. */
const disabled = new AsyncLocalStorage<true>()

/** Set while search's own dispatcher hands an event on, so the app's bus listener skips it. */
const delivered = new AsyncLocalStorage<true>()

/** Searchable models by event name (`post.updated` → the models on table `posts`). */
const byEvent = new Map<string, Set<SearchableModel>>()
const models: SearchableModel[] = []
const watchers = new Set<(model: SearchableModel) => void>()

/** Is syncing switched off for the current async call chain? */
export function syncingDisabled(): boolean {
  return disabled.getStore() === true
}

/**
 * Run `work` without saving and deleting models touching the index (Scout's
 * `withoutSyncingToSearch`): bulk seeding, data migrations, then one `search:import`. Wrap the
 * whole transaction: the check runs when the event is delivered, after the commit.
 *
 * @example
 * await withoutSyncingToSearch(() => seedTenThousandPosts())
 */
export function withoutSyncingToSearch<TResult>(work: () => TResult): TResult {
  return disabled.run(true, work)
}

/**
 * Run `work` in a database transaction. Kept for existing code: every transaction now defers
 * index writes to its outermost commit (model events), so this is the plain `transaction()`.
 *
 * @example
 * await searchTransaction(async () => {
 *   const post = await Post.create({ title: 'Hello' })
 *   await post.tags().attach([1, 2])
 * }) // Post is indexed here, after COMMIT
 */
export function searchTransaction<TResult>(work: () => Promise<TResult>): Promise<TResult> {
  return defaultConnection().transaction(work)
}

/**
 * Record a searchable model, so its events are synced (called by `Searchable()`).
 *
 * @example
 * registerSearchableModel(searchableModel(Post))
 */
export function registerSearchableModel(model: SearchableModel): void {
  models.push(model)
  for (const verb of SYNC_VERBS) {
    const type = modelEventName(model.runtime.table, verb)
    const set = byEvent.get(type) ?? new Set()
    set.add(model)
    byEvent.set(type, set)
  }
  for (const watch of watchers) watch(model)
}

/**
 * Call `watch` for every searchable model, now and whenever one is declared later. Returns the
 * function that stops watching (the provider subscribes the app's event bus with this).
 *
 * @example
 * const stop = watchSearchableModels((model) => subscribe(model))
 */
export function watchSearchableModels(watch: (model: SearchableModel) => void): () => void {
  for (const model of models) watch(model)
  watchers.add(watch)
  return () => {
    watchers.delete(watch)
  }
}

/** The event names one searchable model is synced on. */
export function syncEventTypes(model: SearchableModel): string[] {
  return SYNC_VERBS.map((verb) => modelEventName(model.runtime.table, verb))
}

/** Does search sync on this event type? */
export function isSyncEvent(type: string): boolean {
  return byEvent.has(type)
}

/** Is this event already being handed on by search's own dispatcher (see the module notes)? */
export function alreadySynced(): boolean {
  return delivered.getStore() === true
}

/**
 * A model-event dispatcher that syncs searchable models, then hands every event on to `parent`
 * (the dispatcher already in scope, by default). {@link runWithSearch} installs it.
 *
 * @example
 * await runWithModelEvents(searchModelEvents(), () => post.save())
 */
export function searchModelEvents(
  parent: ModelEventDispatcher | undefined = currentModelEvents(),
): ModelEventDispatcher {
  return {
    wants: (type) => isSyncEvent(type) || (parent?.wants(type) ?? false),
    dispatch: async (type, payload, tenantId) => {
      let failure: { readonly error: unknown } | undefined
      if (isSyncEvent(type)) {
        const manager = maybeCurrentSearch()
        if (manager !== undefined)
          try {
            await syncEvent(manager, type, payload.key, tenantId, payload.record)
          } catch (error) {
            failure = { error }
          }
      }
      if (parent?.wants(type) === true)
        await delivered.run(true, () => parent.dispatch(type, payload, tenantId))
      if (failure !== undefined) throw failure.error
    },
  }
}

/**
 * Sync one key of every searchable model behind `type` with the database (see the module notes).
 *
 * @example
 * await syncEvent(manager, 'post.updated', 7, undefined)
 */
export async function syncEvent(
  manager: SearchManager,
  type: string,
  key: unknown,
  tenantId: string | undefined,
  record?: Readonly<Record<string, unknown>>,
): Promise<void> {
  if (syncingDisabled() || manager.sync === 'off') return
  for (const model of byEvent.get(type) ?? []) await syncKey(manager, model, key, tenantId, record)
}

async function syncKey(
  manager: SearchManager,
  model: SearchableModel,
  key: unknown,
  tenantId: string | undefined,
  record: Readonly<Record<string, unknown>> | undefined,
): Promise<void> {
  let job: IndexJob
  try {
    const engine = await manager.engine()
    if (!engine.keepsIndex) return
    const index = indexFor(model, manager)
    const documentId = documentKey(key)
    const row = await reload(
      model,
      primaryKeyOf(index, documentId),
      tenantFor(model, tenantId, record),
    )
    const keep = row !== undefined && (model.settings.shouldBeSearchable?.(row) ?? true)
    job =
      row !== undefined && keep
        ? {
            index: index.name,
            operation: 'upsert',
            documents: [buildDocument(index, model.runtime, row)],
            keys: [],
          }
        : { index: index.name, operation: 'remove', documents: [], keys: [documentId] }
  } catch (error) {
    manager.syncFailed(error, { model: model.runtime.name, operation: 'sync' })
    return
  }
  await manager.dispatch(job)
}

/**
 * The tenant to re-read a tenant model's row in: the event's, else the row's own tenant column
 * from the event's record. Neither: `tenant_required` (reported like any sync failure).
 */
function tenantFor(
  model: SearchableModel,
  tenantId: string | undefined,
  record: Readonly<Record<string, unknown>> | undefined,
): string | undefined {
  const column = tenantColumnOf(model.runtime)
  if (column === undefined) return undefined
  if (tenantId !== undefined) return tenantId
  const own = record?.[column]
  if (typeof own === 'string' && own !== '') return own
  throw new SearchError('tenant_required', { model: model.runtime.name })
}

/** The builder methods a re-read uses (the framework's `Builder` has them). */
interface ReloadQuery {
  whereIn(column: string, values: readonly unknown[]): ReloadQuery
  get(): Promise<object[]>
}

/** Read one row through the model's ORM query (tenant scope, soft deletes, global scopes). */
async function reload(
  model: SearchableModel,
  key: string | number,
  tenant: string | undefined,
): Promise<object | undefined> {
  const read = async (): Promise<object | undefined> => {
    // The framework's Builder implements ReloadQuery at runtime (see the note in hydrate.ts).
    const query = model.runtime.query() as ReloadQuery
    const primaryKey = model.runtime.info().primaryKey.name
    const rows = await query.whereIn(primaryKey, [key]).get()
    return rows.find((row) => documentKey(attribute(row, primaryKey)) === String(key))
  }
  return tenant === undefined || currentTenant() === tenant ? read() : runWithTenant(tenant, read)
}

/**
 * Run `work` with `manager` as the current search manager (tests, scripts, queue workers), and
 * with model writes inside it synced to the index after their commit (see the module notes).
 *
 * @example
 * await runWithSearch(new SearchManager({ engine: new MemoryEngine() }), () => post.save())
 */
export function runWithSearch<TResult>(manager: SearchManager, work: () => TResult): TResult {
  return withSearchManager(manager, () => runWithModelEvents(searchModelEvents(), work))
}
