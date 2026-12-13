// biome-ignore-all lint/complexity/noThisInStatic: the statics act on the subclass they are called on (Post.search() searches Post), as the framework's Model statics do.
/**
 * `Searchable()`: the opt-in that makes a model searchable (Laravel Scout's `Searchable` trait).
 *
 * ```ts
 * // app/models/post.ts
 * import { Model } from '@strutvane/framework/database'
 * import { Searchable } from '@strutvane/search'
 *
 * export class Post extends Searchable(Model('posts', { fillable: ['title', 'body'] }), {
 *   searchable: ['title', 'body'],
 *   filterable: ['status', 'author_id'],
 *   sortable: ['published_on'],
 * }) {}
 *
 * await Post.search('release').where('status', 'published').get()
 * ```
 *
 * Why a mixin around `Model()`: it adds the statics (`search()`, `makeAllSearchable()`,
 * `removeAllFromSearch()`) and records the model, so its lifecycle events (`post.created`,
 * `.updated`, `.deleted`, `.restored`, emitted by the framework after the outermost commit) keep
 * the index in step (see `sync.ts`). It overrides no write method: a write that rolls back never
 * produces an event, so it never reaches the index. Mass updates and raw SQL go around models,
 * as in Laravel: run `node strut search:import` after them.
 *
 * @module
 */
import type { ModelBase } from '@strutvane/framework/database'
import { SearchBuilder } from './builder.ts'
import { type ModelRecord, modelRuntime } from './model.ts'
import {
  type FlushOptions,
  flushModel,
  type ImportOptions,
  type ImportReport,
  importModel,
} from './operations.ts'
import {
  checkSettings,
  requireSearchable,
  SEARCHABLE,
  type SearchableOptions,
  type SearchableSettings,
} from './settings.ts'
import { registerSearchableModel } from './sync.ts'

/** The instance type of a class. */
export type InstanceOfClass<TClass> = TClass extends abstract new () => infer TInstance
  ? TInstance
  : never

/** A model class (what `Model('table', …)` returns, or a class extending it). */
export type ModelConstructor = abstract new () => object

/** The statics `Searchable()` adds to a model class. */
export interface SearchableStatics {
  /**
   * Start a search. An empty text matches everything (filters and sorting still apply).
   *
   * @example
   * await Post.search('hello').get()
   */
  search<TSelf extends ModelConstructor>(
    this: TSelf,
    text?: string,
  ): SearchBuilder<InstanceOfClass<TSelf>>
  /**
   * Index every row (in chunks, by primary key), like `node strut search:import`.
   *
   * @example
   * await Post.makeAllSearchable()
   */
  makeAllSearchable(options?: ImportOptions): Promise<ImportReport>
  /**
   * Remove this model's documents from the index, like `node strut search:flush`. On a tenant
   * model, inside a tenant: only that tenant's documents; outside one, only with
   * `{ allTenants: true }` (otherwise `all_tenants_required`).
   *
   * @example
   * await runWithTenant(tenantId, () => Project.removeAllFromSearch())
   * await Post.removeAllFromSearch()
   */
  removeAllFromSearch(options?: FlushOptions): Promise<void>
}

/**
 * Make a model searchable. Wrap the `Model(…)` call your model extends; the options name the
 * columns to index (hidden and secret columns are refused).
 *
 * @example
 * export class Post extends Searchable(Model('posts'), { searchable: ['title', 'body'] }) {}
 */
export function Searchable<TBase extends ModelConstructor>(
  Base: TBase,
  options: SearchableOptions<InstanceOfClass<TBase>>,
): TBase & SearchableStatics {
  const base = modelRuntime(Base) as unknown as typeof ModelBase
  // The options are typed for the model's own instances; the runtime keeps them as plain data.
  const settings = Object.freeze({ ...options }) as unknown as SearchableSettings
  checkSettings(base.name || 'The model', settings)

  class SearchableModelClass extends base {
    static readonly [SEARCHABLE]: SearchableSettings = settings

    static search(text?: string): SearchBuilder<ModelRecord> {
      return new SearchBuilder(requireSearchable(this), text)
    }

    static makeAllSearchable(options?: ImportOptions): Promise<ImportReport> {
      return importModel(this, options)
    }

    static removeAllFromSearch(options?: FlushOptions): Promise<void> {
      return flushModel(this, options)
    }
  }
  registerSearchableModel(requireSearchable(SearchableModelClass))
  // The class above is `Base` plus the statics declared in SearchableStatics; TypeScript can't
  // express a mixin over a generic base without `any`, so the result is typed here, once.
  return SearchableModelClass as unknown as TBase & SearchableStatics
}
