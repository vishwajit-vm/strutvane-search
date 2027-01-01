/**
 * `Post.search('hello')`: the search builder (Laravel Scout's `Builder`).
 *
 * ```ts
 * const page = await Post.search(request.query.q)
 *   .where('status', 'published')
 *   .whereIn('author_id', [1, 2])
 *   .orderBy('published_on', 'desc')
 *   .query((q) => q.with('author'))
 *   .for(ctx.actor)                     // what this actor may see: required
 *   .paginate(20, 2)
 * ```
 *
 * Everything that reaches the engine is validated here, at run time, against the model's index
 * definition: filter and sort fields against the `filterable`/`sortable` allow-lists, values
 * against the field types, page sizes against the limits. On a tenant model the tenant condition
 * is added here from the active tenant (never from the caller), and a search without an active
 * tenant fails closed: 403 `tenant_required` (the framework's answer for a team table), or 401
 * `unauthenticated` for `.for(null)`, where nobody is signed in to pick a tenant. Both are the
 * caller's state, never a server fault, so neither is a 5xx.
 *
 * **Authorization is part of every search.** A search runs only after it says whose results these
 * are:
 * - `.for(user)`: the same rows the model's own CRUD API shows. When the app has a policy for the
 *   model (`app/policies/<model>.policy.ts` or a registered one), it decides alone (`viewAny`,
 *   `viewScope` in the SQL, `view` per hit, `readableFields`; `app-policy.ts`). Otherwise the
 *   PermissionProvider (from @strutvane/auth, or the manager's `permissions`) gives the row filter
 *   for `<model>.view`, applied in the SQL that loads the hits, and the fields the actor may read
 *   (`filterableFields`). Filters, sorts and text matching use only readable fields, and a filter
 *   on any other field gets the same answer as an unknown field. An extra policy object
 *   (`.for(actor, policy)` or the `policy` option) is checked on top. Counts come from
 *   what the actor can see: `total` and `lastPage` are exact when the whole result fitted in
 *   the first page, otherwise `null`, never the index's raw count.
 * - `.unauthorized(reason)`: trusted code (an export, a job) that may see every row says so
 *   explicitly; it is logged once per model and reason. Review every use.
 * - neither: `authorization_required`, before anything runs.
 *
 * @module
 */
import type { AuthUser } from '@strutvane/framework'
import type { Actor, Permission } from '@strutvane/framework/contracts'
import { UnauthenticatedError } from '@strutvane/framework/core'
import { currentTenant } from '@strutvane/framework/database'
import { bothPolicies, policyAccess } from './app-policy.ts'
import type { EngineQuery, FilterCondition, IndexDefinition, SortSpec } from './contract.ts'
import { documentKey, MAX_PER_PAGE } from './definition.ts'
import { SearchError } from './errors.ts'
import { filterCondition, sortSpec, tenantCondition } from './filters.ts'
import {
  type Authorization,
  type HydrateQuery,
  hydrate,
  type RowFilter,
  type SearchPolicy,
} from './hydrate.ts'
import { currentSearch, type SearchManager } from './manager.ts'
import { attribute } from './model.ts'
import { indexFor, permissionResource, type SearchableModel } from './settings.ts'

/** Longest search text accepted (characters). */
export const MAX_SEARCH_TEXT = 512

/** Deepest result a page may reach (`(page - 1) * perPage`): engines refuse deep paging anyway. */
export const MAX_OFFSET = 10_000

/** Longest reason `.unauthorized()` accepts (characters). */
export const MAX_UNAUTHORIZED_REASON = 200

/** One page of results (the ORM's `Page` shape). */
export interface SearchPage<TModel> {
  readonly data: TModel[]
  /**
   * How many results there are. With `.for(actor)`: the visible count when the whole result fitted
   * in the first page, otherwise `null` (unknown without reading every match). With
   * `.unauthorized()`: the engine's count of matches in the index.
   */
  readonly total: number | null
  readonly perPage: number
  readonly currentPage: number
  /** From `total`; `null` when `total` is. */
  readonly lastPage: number | null
}

interface PendingFilter {
  readonly field: string
  readonly operator: string
  readonly value: unknown
}

/** What the caller asked for: results for an actor, or explicitly without authorization. */
type Requested<TModel> =
  | {
      readonly kind: 'actor'
      readonly user: AuthUser | Actor | null
      readonly policy: SearchPolicy<TModel> | undefined
    }
  | { readonly kind: 'unauthorized'; readonly reason: string }

/** The authorization a run applies, resolved from {@link Requested}. */
interface Access<TModel> {
  /** `true` for `.for(actor)` (counts come from the visible set). */
  readonly authorized: boolean
  /** The provider allows nothing (`{ op: 'false' }`): no engine call at all. */
  readonly nothing: boolean
  readonly rows?: RowFilter
  /** The fields the actor may filter, sort and search on; `undefined` = no narrowing. */
  readonly readable?: ReadonlySet<string> | undefined
  readonly policy?: Authorization<TModel>
}

/**
 * A search on one model. Methods return the builder, so calls chain; nothing runs until
 * `get()`, `paginate()` or `keys()`.
 *
 * @example
 * const posts = await Post.search('release notes').where('status', 'published').for(actor).get()
 */
export class SearchBuilder<TModel extends object> {
  readonly #model: SearchableModel
  readonly #text: string
  readonly #filters: PendingFilter[] = []
  readonly #sort: { readonly field: string; readonly direction: string }[] = []
  #constrain: ((query: HydrateQuery) => void) | undefined
  #requested: Requested<TModel> | undefined
  #take: number | undefined

  constructor(model: SearchableModel, text: unknown) {
    this.#model = model
    this.#text = searchText(text)
  }

  /**
   * Keep results whose `field` equals `value` (`null` matches a missing value).
   *
   * @example
   * Post.search('a').where('status', 'published')
   */
  where(field: string, value: unknown): this {
    return this.filter(field, 'eq', value)
  }

  /**
   * Keep results whose `field` is not `value`.
   *
   * @example
   * Post.search('a').whereNot('status', 'archived')
   */
  whereNot(field: string, value: unknown): this {
    return this.filter(field, 'ne', value)
  }

  /**
   * Keep results whose `field` is one of `values`.
   *
   * @example
   * Post.search('a').whereIn('author_id', [1, 2, 3])
   */
  whereIn(field: string, values: readonly unknown[]): this {
    return this.filter(field, 'in', values)
  }

  /**
   * Any filter: `eq`, `ne`, `gt`, `gte`, `lt`, `lte` or `in`. Ordering operators work on number
   * and date fields. Every filter is checked again against the database when the hits are loaded.
   *
   * @example
   * Post.search('a').filter('published_on', 'gte', new Date('2026-01-01'))
   */
  filter(field: string, operator: string, value: unknown): this {
    this.#filters.push({ field, operator, value })
    return this
  }

  /**
   * Sort by a `sortable` field instead of relevance (several calls sort by several fields).
   *
   * @example
   * Post.search('').orderBy('published_on', 'desc')
   */
  orderBy(field: string, direction: 'asc' | 'desc' = 'asc'): this {
    this.#sort.push({ field, direction })
    return this
  }

  /**
   * Narrow or enrich the database query that loads the hits: eager loads, extra conditions. Rows
   * it excludes are dropped from the results.
   *
   * @example
   * Post.search('a').query((q) => q.with('author'))
   */
  query(constrain: (query: HydrateQuery) => void): this {
    this.#constrain = constrain
    return this
  }

  /**
   * Return only what `actor` may see (see the module notes): the model's app policy when there is
   * one (as in the CRUD API; pass `ctx.user`), else the PermissionProvider's row filter for
   * `<model>.view` in the SQL and its readable fields for filters, sorts and matching; plus an
   * extra policy's `view` (the one given here, else the `policy` option). With no app policy, no
   * provider and no extra policy, the search fails with `policy_required`; it never silently
   * skips the check.
   *
   * @example
   * Post.search('a').for(ctx.user)
   * Post.search('a').for(ctx.user, new PublishedOnly())
   */
  for(actor: AuthUser | Actor | null, policy?: SearchPolicy<TModel>): this {
    this.#choose({ kind: 'actor', user: actor, policy })
    return this
  }

  /**
   * Search without authorization: every row the tenant scope allows, whatever the user. Only for
   * trusted code that is not answering a user (an export, a queue job, an admin tool that checks
   * access itself). `reason` says why; it is logged once per model and reason.
   *
   * @example
   * await Post.search('').unauthorized('nightly sitemap export').get()
   */
  unauthorized(reason: string): this {
    if (
      typeof reason !== 'string' ||
      reason.trim() === '' ||
      reason.length > MAX_UNAUTHORIZED_REASON ||
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused on purpose
      /[\u0000-\u001f\u007f]/.test(reason)
    )
      throw new SearchError('authorization_required', {
        model: this.#model.runtime.name,
        detail: ` The reason must be 1 to ${MAX_UNAUTHORIZED_REASON} printable characters.`,
      })
    this.#choose({ kind: 'unauthorized', reason: reason.trim() })
    return this
  }

  /**
   * How many results `get()` returns (1–100). Default: the model's `perPage`.
   *
   * @example
   * Post.search('a').take(5).for(actor).get()
   */
  take(count: number): this {
    this.#take = pageSize(count)
    return this
  }

  /**
   * The first results (see {@link SearchBuilder.take}), as models in result order.
   *
   * @example
   * const posts = await Post.search('hello').for(actor).get()
   */
  async get(): Promise<TModel[]> {
    const limit = this.#take ?? this.#perPage()
    return (await this.#run(limit, 0)).data
  }

  /**
   * One page of results.
   *
   * @example
   * const page = await Post.search('hello').for(actor).paginate(20, 2)
   */
  async paginate(perPage?: number, page = 1): Promise<SearchPage<TModel>> {
    const size = perPage === undefined ? this.#perPage() : pageSize(perPage)
    if (!Number.isSafeInteger(page) || page < 1)
      throw new SearchError('invalid_page', { detail: `pages start at 1; got ${String(page)}.` })
    const offset = (page - 1) * size
    if (offset > MAX_OFFSET)
      throw new SearchError('invalid_page', {
        detail: `results deeper than ${MAX_OFFSET} can't be paged to; narrow the search instead.`,
      })
    const { data, total } = await this.#run(size, offset)
    return {
      data,
      total,
      perPage: size,
      currentPage: page,
      lastPage: total === null ? null : Math.max(1, Math.ceil(total / size)),
    }
  }

  /**
   * The keys of the first results, in result order: the same rows `get()` returns (checked
   * against the database and the authorization), without keeping the models.
   *
   * @example
   * const keys = await Post.search('hello').for(actor).keys()
   */
  async keys(): Promise<string[]> {
    const { data } = await this.#run(this.#take ?? this.#perPage(), 0)
    const primaryKey = this.#model.runtime.info().primaryKey.name
    return data.map((row) => documentKey(attribute(row, primaryKey)))
  }

  #perPage(): number {
    return this.#model.settings.perPage ?? 15
  }

  #choose(requested: Requested<TModel>): void {
    if (this.#requested !== undefined && this.#requested.kind !== requested.kind)
      throw new SearchError('authorization_required', {
        model: this.#model.runtime.name,
        detail: ' Use .for(actor) or .unauthorized(reason), not both.',
      })
    this.#requested = requested
  }

  async #run(limit: number, offset: number): Promise<{ data: TModel[]; total: number | null }> {
    const manager = currentSearch()
    const index = indexFor(this.#model, manager)
    const access = await this.#access(manager)
    const filters: FilterCondition[] = this.#filters.map((pending) =>
      filterCondition(index, pending.field, pending.operator, pending.value, access.readable),
    )
    if (index.tenantField !== undefined) {
      const tenant = currentTenant()
      if (tenant === undefined) throw this.#noTenant(index.model)
      filters.unshift(tenantCondition(index, tenant))
    }
    const sort: SortSpec[] = this.#sort.map((spec) =>
      sortSpec(index, spec.field, spec.direction, access.readable),
    )
    const fields = searchFields(index, access.readable)
    // Nothing visible, or text that could only match fields the actor can't read: no engine call.
    if (access.nothing || (fields?.length === 0 && this.#text !== '')) return { data: [], total: 0 }
    const query: EngineQuery = {
      text: this.#text,
      filters,
      sort,
      limit,
      offset,
      ...(fields === undefined || fields.length === 0 ? {} : { fields }),
    }
    const engine = await manager.ready(index)
    const result = await engine.search(index, query)
    const data = await hydrate<TModel>(index, this.#model.runtime, result.keys, {
      conditions: filters,
      constrain: this.#constrain,
      rows: access.rows,
      policy: access.policy,
    })
    if (!access.authorized) return { data, total: result.total }
    // Only the visible set is counted: exact when the engine returned every match on this first
    // page (all of them were checked), unknown otherwise.
    const complete = offset === 0 && result.keys.length < limit
    return { data, total: complete ? data.length : null }
  }

  /**
   * The refusal of a tenant-model search with no active tenant. Nobody signed in (`.for(null)`):
   * 401, the client has to sign in first, as the CRUD API of a team table answers. Signed in
   * outside any team, or trusted code that forgot `runWithTenant`: 403 `tenant_required` (the
   * framework's status for it). Before, both were a 500, so clients and monitors counting 5xx
   * could not tell this from a server fault (search#27).
   */
  #noTenant(model: string): Error {
    const requested = this.#requested
    if (requested?.kind === 'actor' && requested.user === null) return new UnauthenticatedError()
    return new SearchError('tenant_required', { model })
  }

  async #access(manager: SearchManager): Promise<Access<TModel>> {
    const requested = this.#requested
    const model = this.#model.runtime.name
    if (requested === undefined)
      throw new SearchError('authorization_required', { model, detail: '' })
    if (requested.kind === 'unauthorized') {
      manager.warnOnce(
        `unauthorized:${model}:${requested.reason}`,
        'search: results returned without authorization (.unauthorized())',
        { model, reason: requested.reason },
      )
      return { authorized: false, nothing: false }
    }
    const policyObject =
      requested.policy ?? (this.#model.settings.policy as SearchPolicy<TModel> | undefined)
    // The model's own policy in the app decides alone, as in the CRUD API (search#13): the role
    // map is asked only for a model without one. An extra policy is still checked on top.
    const appPolicy = await manager.policyFor(this.#model.runtime)
    if (appPolicy !== undefined) {
      const user = asUser(requested.user, model)
      const granted = await policyAccess(appPolicy, user, model)
      return {
        authorized: true,
        nothing: granted.nothing,
        ...(granted.filter === undefined ? {} : { rows: { filter: granted.filter, actor: null } }),
        readable: granted.readable,
        policy: { user, policy: bothPolicies(appPolicy, policyObject) },
      }
    }
    const policy =
      policyObject === undefined
        ? undefined
        : { user: requested.user as AuthUser | null, policy: policyObject }
    const provider = manager.permissions()
    if (provider === undefined) {
      if (policy === undefined) throw new SearchError('policy_required', { model })
      return { authorized: true, nothing: false, policy }
    }
    const actor = asActor(requested.user, model)
    const resource = permissionResource(this.#model)
    const action: Permission = `${resource}.view`
    const filter = await provider.filterFor(actor, action, resource)
    const readable = await provider.filterableFields?.(actor, resource)
    return {
      authorized: true,
      nothing: filter.op === 'false',
      rows: { filter, actor },
      readable,
      ...(policy === undefined ? {} : { policy }),
    }
  }
}

/** The searchable fields the text may match: all of them, or only the readable ones. */
function searchFields(
  index: IndexDefinition,
  readable: ReadonlySet<string> | undefined,
): string[] | undefined {
  if (readable === undefined) return undefined
  const searchable = index.fields.filter((field) => field.searchable).map((field) => field.name)
  const allowed = searchable.filter((name) => readable.has(name))
  return allowed.length === searchable.length ? undefined : allowed
}

/**
 * The user an app policy is asked about: `null` or an object, passed as it is (the policy gets
 * what the CRUD API gives it, `ctx.user`). Anything else is a programming error.
 */
function asUser(value: unknown, model: string): AuthUser | null {
  if (value === null || (typeof value === 'object' && !Array.isArray(value)))
    return value as AuthUser | null
  throw new SearchError('invalid_actor', {
    model,
    got: value === undefined ? 'undefined' : Array.isArray(value) ? 'a list' : typeof value,
  })
}

/** The actor a PermissionProvider is asked about: `null`, or a value with the Actor shape. */
function asActor(value: unknown, model: string): Actor | null {
  if (value === null) return null
  if (
    typeof value === 'object' &&
    typeof Reflect.get(value, 'id') === 'string' &&
    ['user', 'service', 'system'].includes(String(Reflect.get(value, 'type'))) &&
    Array.isArray(Reflect.get(value, 'roles')) &&
    typeof Reflect.get(value, 'attrs') === 'object' &&
    Reflect.get(value, 'attrs') !== null
  )
    return value as Actor
  throw new SearchError('invalid_actor', {
    model,
    got: value === undefined ? 'undefined' : Array.isArray(value) ? 'a list' : typeof value,
  })
}

/** Validate the search text: a string (or nothing), at most {@link MAX_SEARCH_TEXT} characters. */
function searchText(text: unknown): string {
  if (text === undefined || text === null) return ''
  if (typeof text !== 'string')
    throw new SearchError('invalid_query', { detail: 'the search text must be a string.' })
  const trimmed = text.trim()
  if (trimmed.length > MAX_SEARCH_TEXT)
    throw new SearchError('invalid_query', {
      detail: `it is longer than ${MAX_SEARCH_TEXT} characters.`,
    })
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are refused on purpose
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed))
    throw new SearchError('invalid_query', { detail: 'it contains control characters.' })
  return trimmed
}

function pageSize(count: number): number {
  if (!Number.isSafeInteger(count) || count < 1 || count > MAX_PER_PAGE)
    throw new SearchError('invalid_page', {
      detail: `a page holds 1 to ${MAX_PER_PAGE} results; got ${String(count)}.`,
    })
  return count
}
