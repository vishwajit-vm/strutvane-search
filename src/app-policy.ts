/**
 * `.for(user)` under the app's own policy for the model (acceptance A-09, search#13).
 *
 * The CRUD API lists a model under its policy (`app/policies/<model>.policy.ts`, or one registered
 * with the `PolicyRegistry`), and that policy **decides alone**: the PermissionProvider's role map
 * applies only to models without one. Search follows the same rule, so `Order.search(q).for(user)`
 * shows exactly the rows `GET /api/orders` would show the same user. Before, search asked only the
 * provider: a team owner the policy allows got no results, because the role map had no grant for
 * the model.
 *
 * The list semantics are the framework's (`ResourceController.index`), deny by default:
 * - `viewAny(user)` must allow, as for a list (`before()` decides first);
 * - `viewScope(user)` (the SQL form of `view`) is ANDed into the query that loads the hits:
 *   `true` every row, `false` none, or `{ column, equals }` / `{ anyOf: [...] }` constraints;
 * - `view(user, row)` re-checks every hit, so no row the policy refuses is ever returned, even
 *   when `viewScope` is missing or looser;
 * - `readableFields(user)` limits what filters, sorts and the text may use.
 *
 * Anything else from `viewScope()` or `readableFields()` fails closed with `invalid_policy`.
 *
 * @module
 */
import { type AuthUser, allows, type Policy } from '@strutvane/framework'
import type { QueryFilter } from '@strutvane/framework/contracts'
import { SearchError } from './errors.ts'
import type { SearchPolicy } from './hydrate.ts'

/** What the app policy lets one user search: nothing, or the SQL rows filter and fields. */
export interface PolicyAccess {
  /** The policy allows no row: no engine call at all. */
  readonly nothing: boolean
  /** The `viewScope` constraints as a filter for the hydration SQL; `undefined` = every row. */
  readonly filter?: QueryFilter | undefined
  /** The fields the user may read; `undefined` = every field. */
  readonly readable?: ReadonlySet<string> | undefined
}

/**
 * Resolve what `policy` lets `user` search on `model` (the model's class name, for messages).
 *
 * @example
 * await policyAccess(new OrderPolicy(), ctx.user, 'Order')
 * // { nothing: false, filter: { op: 'and', filters: [{ op: 'eq', field: 'tenant_id', value: '…' }] } }
 */
export async function policyAccess(
  policy: Policy<unknown>,
  user: AuthUser | null,
  model: string,
): Promise<PolicyAccess> {
  if (!(await allows(policy, 'viewAny', user))) return { nothing: true }
  const early = policy.before?.(user, 'view')
  if (early === true) return { nothing: false }
  if (early !== undefined) return { nothing: true }
  const readable = await readableFields(policy, user, model)
  if (typeof policy.viewScope !== 'function') return { nothing: false, readable }
  const scope: unknown = await policy.viewScope(user)
  if (scope === true) return { nothing: false, readable }
  if (scope === false) return { nothing: true }
  if (!Array.isArray(scope))
    throw invalid(model, 'viewScope() must return true, false or a list of constraints.')
  return {
    nothing: false,
    filter: { op: 'and', filters: scope.map((constraint) => constraintFilter(constraint, model)) },
    readable,
  }
}

/**
 * One policy that allows a row only when both do: the app policy and an extra one passed to
 * search (`.for(user, policy)` or the `policy` option), which is checked on top.
 *
 * @example
 * const both = bothPolicies(new OrderPolicy(), { view: (user, order) => order.status !== 'draft' })
 */
export function bothPolicies<TModel>(
  app: Policy<unknown>,
  extra: SearchPolicy<TModel> | undefined,
): SearchPolicy<TModel> {
  return {
    view: async (user, model) =>
      (await allows(app, 'view', user, model)) &&
      (extra === undefined || (await allowsExtra(extra, user, model))),
  }
}

/** An extra policy's `view`, with the framework gate's semantics (`before()` first). */
async function allowsExtra<TModel>(
  policy: SearchPolicy<TModel>,
  user: AuthUser | null,
  model: TModel,
): Promise<boolean> {
  return allows(policy as Policy<TModel>, 'view', user, model)
}

/** The fields `readableFields()` names, or `undefined` for every field. */
async function readableFields(
  policy: Policy<unknown>,
  user: AuthUser | null,
  model: string,
): Promise<ReadonlySet<string> | undefined> {
  if (typeof policy.readableFields !== 'function') return undefined
  const fields: unknown = await policy.readableFields(user)
  if (fields === undefined) return undefined
  if (Array.isArray(fields) && fields.every((field) => typeof field === 'string'))
    return new Set(fields)
  throw invalid(
    model,
    'readableFields() must return a list of field names, or undefined for every field.',
  )
}

/** A `viewScope` constraint as a query filter: `{ column, equals }` or `{ anyOf: [...] }`. */
function constraintFilter(constraint: unknown, model: string): QueryFilter {
  if (typeof constraint === 'object' && constraint !== null) {
    const anyOf: unknown = Reflect.get(constraint, 'anyOf')
    if (Array.isArray(anyOf)) {
      // An empty anyOf matches nothing, as in the framework's list query.
      if (anyOf.length === 0) return { op: 'false' }
      return { op: 'or', filters: anyOf.map((member) => constraintFilter(member, model)) }
    }
    const column: unknown = Reflect.get(constraint, 'column')
    if (typeof column === 'string' && Object.hasOwn(constraint, 'equals')) {
      const equals: unknown = Reflect.get(constraint, 'equals')
      if (equals === null) return { op: 'isNull', field: column }
      if (typeof equals === 'string' || typeof equals === 'number' || typeof equals === 'boolean')
        return { op: 'eq', field: column, value: equals }
    }
  }
  throw invalid(
    model,
    'each viewScope() constraint must be { column, equals } (a string, number, boolean or null) or { anyOf: [...] }.',
  )
}

function invalid(model: string, detail: string): SearchError {
  return new SearchError('invalid_policy', { model, detail })
}
