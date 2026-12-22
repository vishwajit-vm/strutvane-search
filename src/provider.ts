/**
 * `@strutvane/search/provider`: the service provider an app lists in `bootstrap/providers.ts`
 * (`node strut install:search` adds it).
 *
 * It binds the app's {@link SearchManager} to `SearchManagerToken` (integration map: container
 * tokens), built from `config/search.ts` (key `search`) and logging through the framework's
 * `LoggerToken` (ADR-0022: no `console`, redaction always on). The engine is created on first
 * use, so booting never connects to a search server; a misconfigured `config/search.ts` fails the
 * boot, naming the setting.
 *
 * It also keeps the index in step: at boot it subscribes to the app's event bus (integration
 * map: domain events) for the lifecycle events of every searchable model (`post.created`, …,
 * emitted by the framework after the outermost commit), including models imported later, and
 * unsubscribes at shutdown (see `sync.ts`).
 *
 * Failure scenarios:
 * - **No `config/search.ts`:** the defaults (the database engine, no prefix).
 * - **An invalid setting or a server engine without its key outside local development:** the boot
 *   fails with `SearchError('invalid_config')`.
 * - **The search server is down:** saves go on (the failure is logged, `onSyncError: 'report'`),
 *   searches fail with `engine_failed` (HTTP 503).
 *
 * @module
 */
import { type Application, ServiceProvider } from '@strutvane/framework'
import {
  defineMessages,
  ErrorRegistryToken,
  EventBusToken,
  LoggerToken,
} from '@strutvane/framework/core'
import { createEngine, resolveSearchConfig } from './config.ts'
import { SEARCH_ERRORS, SEARCH_PROBLEM_MESSAGES_EN } from './errors.ts'
import { maybeCurrentSearch, SearchManager, SearchManagerToken } from './manager.ts'
import { alreadySynced, syncEvent, syncEventTypes, watchSearchableModels } from './sync.ts'

/** The config key the installer registers `config/search.ts` under. */
export const CONFIG_KEY = 'search'

/**
 * Search for a Strutvane app: binds the search manager from `config/search.ts`.
 *
 * @example
 * // bootstrap/providers.ts
 * import SearchServiceProvider from '@strutvane/search/provider'
 * const providers = [AppServiceProvider, SearchServiceProvider]
 */
export class SearchServiceProvider extends ServiceProvider {
  /** Unsubscribe functions for the event bus and the model watcher. */
  readonly #stops: (() => void)[] = []

  override register(app: Application): void {
    app.container.singleton(SearchManagerToken, () => {
      const config = resolveSearchConfig(
        app.configRepository.has(CONFIG_KEY) ? app.config(CONFIG_KEY) : {},
      )
      return new SearchManager({
        engine: () => createEngine(config, { environment: app.environment }),
        prefix: config.prefix,
        sync: config.sync,
        onSyncError: config.onSyncError,
        chunkSize: config.chunkSize,
        logger: () => app.make(LoggerToken),
      })
    })
  }

  override boot(app: Application): void {
    registerProblems(app)
    // Resolve once at boot, so a bad config/search.ts fails the boot instead of the first search.
    const manager = app.make(SearchManagerToken)
    const bus = app.make(EventBusToken)
    const subscribed = new Set<string>()
    this.#stops.push(
      watchSearchableModels((model) => {
        for (const type of syncEventTypes(model)) {
          // One subscription per event: syncEvent() syncs every model on that table.
          if (subscribed.has(type)) continue
          subscribed.add(type)
          this.#stops.push(
            bus.on(type, async (event) => {
              // Already synced by runWithSearch()'s dispatcher, which handed the event on.
              if (alreadySynced()) return
              const payload = event.payload
              if (typeof payload !== 'object' || payload === null) return
              const record: unknown = Reflect.get(payload, 'record')
              await syncEvent(
                maybeCurrentSearch() ?? manager,
                type,
                Reflect.get(payload, 'key'),
                event.tenantId,
                typeof record === 'object' && record !== null
                  ? (record as Readonly<Record<string, unknown>>)
                  : undefined,
              )
            }),
          )
        }
      }),
    )
  }

  override async shutdown(app: Application): Promise<void> {
    for (const stop of this.#stops.splice(0)) stop()
    if (app.container.has(SearchManagerToken)) await app.make(SearchManagerToken).close()
  }
}

export default SearchServiceProvider

/**
 * Teach the app's error handler about search failures: each code's status and title (so a
 * `SearchError` in a route answers 400 / 503 with its code instead of a generic 500), and the
 * client-facing details of the 4xx codes. A code the app already registered keeps the app's
 * definition. `addMessages` is looked up at run time because older framework lines lack it; the
 * problem then has the title only.
 */
function registerProblems(app: Application): void {
  const registry = app.make(ErrorRegistryToken)
  for (const definition of SEARCH_ERRORS)
    if (registry.get(definition.code) === undefined) registry.register(definition)
  const add: unknown = Reflect.get(app, 'addMessages')
  if (typeof add === 'function')
    Reflect.apply(add, app, [defineMessages('en', { ...SEARCH_PROBLEM_MESSAGES_EN })])
}
