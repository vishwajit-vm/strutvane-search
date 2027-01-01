/**
 * The one error type of `@strutvane/search`, with stable lowercase codes (RFC-0003) and messages
 * from a catalog (never written inline at the throw site), each saying how to fix the problem.
 *
 * Why one class with a code instead of a class per failure: callers branch on `error.code`, the
 * HTTP layer maps `status` to an RFC 9457 problem, and adding a failure is one catalog line.
 *
 * Two audiences, two texts. `error.message` is for the developer (logs, the console, a test): it
 * names the model, the option and the command that fixes it. A client gets the framework's
 * problem: the `code`, a short title ({@link SEARCH_ERRORS}) and, only for its own mistakes (4xx),
 * a detail about its input ({@link SEARCH_PROBLEM_MESSAGES_EN}). A 5xx problem never carries a
 * model name, a column or an engine reply.
 *
 * @module
 */

import type { ErrorDefinition } from '@strutvane/framework/core'
import { StrutvaneError } from '@strutvane/framework/core'

/** Every failure this package reports, by stable code. */
export type SearchErrorCode =
  | 'not_configured'
  | 'invalid_config'
  | 'not_a_model'
  | 'not_searchable'
  | 'invalid_options'
  | 'unknown_field'
  | 'hidden_field'
  | 'unsupported_field'
  | 'not_filterable'
  | 'not_sortable'
  | 'invalid_filter'
  | 'unsafe_filter_value'
  | 'invalid_query'
  | 'invalid_page'
  | 'tenant_required'
  | 'all_tenants_required'
  | 'authorization_required'
  | 'invalid_actor'
  | 'policy_required'
  | 'invalid_policy'
  | 'secret_in_document'
  | 'invalid_document'
  | 'engine_failed'
  | 'unknown_model'

/** Parameters a message template may use. */
export type MessageParams = Readonly<Record<string, string | number>>

/**
 * The English message catalog. `{name}` placeholders are filled from the error's parameters.
 * Messages name the setting or call to change, so the reader can act on them.
 */
export const SEARCH_MESSAGES_EN: Readonly<Record<SearchErrorCode, string>> = Object.freeze({
  not_configured:
    'Search is not configured in this app. Run `node strut install:search` (it registers SearchServiceProvider and writes config/search.ts), or wrap scripts and tests in runWithSearch(manager, …).',
  invalid_config: 'config/search.ts: {detail}',
  not_a_model:
    "Searchable() needs a model class made with Model('table', …) from @strutvane/framework/database; got {got}.",
  not_searchable:
    '{model} is not searchable. Extend it with Searchable(Model(…), { searchable: [...] }) to index it.',
  invalid_options: '{model}: {detail}',
  unknown_field:
    '{model} lists "{field}" for search, but the table "{table}" has no such column.{hint}',
  hidden_field:
    '{model} lists "{field}" for search, but it is hidden or secret (the model\'s hidden list, .hidden()/.secret() in the migration, or a secret-looking name). Hidden columns are never sent to a search engine; remove it from the search options.',
  unsupported_field: '{model}: "{field}" is a {kind} column, which search can not {use}. {fix}',
  not_filterable:
    '"{field}" is not filterable on {model}. Add it to `filterable` in the Searchable options (and run node strut search:import {model}).',
  not_sortable:
    '"{field}" is not sortable on {model}. Add it to `sortable` in the Searchable options (and run node strut search:import {model}).',
  invalid_filter: 'The filter on "{field}" is invalid: {detail}',
  unsafe_filter_value:
    'The filter value for "{field}" contains characters the {engine} engine can not quote safely ({detail}), so the search was refused.',
  invalid_query: 'The search text is invalid: {detail}',
  invalid_page: 'Invalid pagination: {detail}',
  tenant_required:
    '{model} belongs to tenants, so searching or indexing it needs an active tenant. Run it inside a request of a tenant, or runWithTenant(tenantId, …).',
  all_tenants_required:
    '{model} belongs to tenants and no tenant is active, so this would empty the documents of every tenant. Run it inside runWithTenant(tenantId, …) (search:flush --tenant <uuid>) to empty one tenant, or pass { allTenants: true } (search:flush --all-tenants) to empty them all.',
  authorization_required:
    '{model}.search(…) must say whose results these are: add .for(actor), so the PermissionProvider and the model policy decide what is visible. Trusted code that may see every row (an export, a queue job) says so with .unauthorized(reason).{detail}',
  invalid_actor:
    "{model}.search(…).for(actor) needs the request's actor (ctx.actor: id, type, roles, attrs) because a PermissionProvider decides what is visible; got {got}.",
  policy_required:
    '{model}.search(…).for(actor) needs something to decide what the actor may see: bind a PermissionProvider (install @strutvane/auth, or pass `permissions` to the SearchManager), pass a policy with .for(actor, policy), or set `policy` in the Searchable options.',
  invalid_policy:
    "{model}'s policy answered something search can not apply: {detail} Return what the CRUD API accepts, so .for(user) and the list show the same rows.",
  secret_in_document:
    '{model}: the search document has a value equal to the hidden column "{field}". Hidden and secret values are never indexed; fix toSearchableDocument().',
  invalid_document: '{model}: the search document is invalid: {detail}',
  engine_failed: 'The {engine} search engine failed while trying to {action}: {detail}',
  unknown_model:
    'No searchable model named "{model}" was found in app/models. Pass the class name (e.g. Post) of a model that extends Searchable(…).',
})

/** The HTTP status each code maps to when it reaches a response. */
const STATUS: Readonly<Record<SearchErrorCode, number>> = {
  not_configured: 500,
  invalid_config: 500,
  not_a_model: 500,
  not_searchable: 500,
  invalid_options: 500,
  unknown_field: 500,
  hidden_field: 500,
  unsupported_field: 500,
  not_filterable: 400,
  not_sortable: 400,
  invalid_filter: 400,
  unsafe_filter_value: 400,
  invalid_query: 400,
  invalid_page: 400,
  // The caller's state (no workspace chosen), not a server fault: the framework's own status for
  // `tenant_required` (its `TenantRequiredError` is a 403 too), so search and CRUD answer alike.
  tenant_required: 403,
  all_tenants_required: 500,
  authorization_required: 500,
  invalid_actor: 500,
  policy_required: 500,
  invalid_policy: 500,
  secret_in_document: 500,
  invalid_document: 500,
  engine_failed: 503,
  unknown_model: 400,
}

/** Fill a template's `{name}` placeholders; unknown placeholders are left as they are. */
export function formatMessage(template: string, params: MessageParams): string {
  return template.replace(/\{([a-z]+)\}/g, (whole, key: string) => {
    const value = params[key]
    return value === undefined ? whole : String(value)
  })
}

/** The package name, recorded as the owner of each error code. */
export const PACKAGE_NAME = '@strutvane/search'

/** The short, client-safe title of each code: the problem's `title`. */
const TITLES: Readonly<Record<SearchErrorCode, string>> = {
  not_configured: 'Search is not available',
  invalid_config: 'Search is not available',
  not_a_model: 'Search is not available',
  not_searchable: 'Search is not available',
  invalid_options: 'Search is not available',
  unknown_field: 'Search is not available',
  hidden_field: 'Search is not available',
  unsupported_field: 'Search is not available',
  not_filterable: 'Field can not be filtered',
  not_sortable: 'Field can not be sorted',
  invalid_filter: 'Invalid filter',
  unsafe_filter_value: 'Invalid filter value',
  invalid_query: 'Invalid search text',
  invalid_page: 'Invalid page',
  tenant_required: 'Workspace required',
  all_tenants_required: 'Search is not available',
  authorization_required: 'Search is not available',
  invalid_actor: 'Search is not available',
  policy_required: 'Search is not available',
  invalid_policy: 'Search is not available',
  secret_in_document: 'Search is not available',
  invalid_document: 'Search is not available',
  engine_failed: 'Search is temporarily unavailable',
  unknown_model: 'Unknown searchable model',
}

/**
 * The error definitions the provider registers with the app's error registry, so a
 * {@link SearchError} that reaches a response becomes a problem with this status and title.
 *
 * @example
 * for (const definition of SEARCH_ERRORS) registry.register(definition)
 */
export const SEARCH_ERRORS: readonly ErrorDefinition[] = Object.freeze(
  (Object.keys(STATUS) as SearchErrorCode[]).map((code) =>
    Object.freeze({ code, status: STATUS[code], title: TITLES[code], owner: PACKAGE_NAME }),
  ),
)

/**
 * The parameters a client may see, per 4xx code: only facts about its own request (the field it
 * named, what was wrong with its input). Every other parameter stays in `error.message`.
 */
const CLIENT_PARAMS: Readonly<Partial<Record<SearchErrorCode, readonly string[]>>> = {
  not_filterable: ['field'],
  not_sortable: ['field'],
  invalid_filter: ['field', 'detail'],
  unsafe_filter_value: ['field'],
  invalid_query: ['detail'],
  invalid_page: ['detail'],
}

/**
 * The client-facing catalog (RFC-0003 keys) for the codes a client causes. The provider adds it
 * to the app's messages; a 5xx code has no detail on purpose.
 *
 * @example
 * SEARCH_PROBLEM_MESSAGES_EN['errors.not_filterable.detail'] // '"{field}" can not be used …'
 */
export const SEARCH_PROBLEM_MESSAGES_EN: Readonly<Record<string, string>> = Object.freeze({
  'errors.not_filterable.detail': '"{field}" can not be used as a search filter.',
  'errors.not_sortable.detail': '"{field}" can not be used to sort search results.',
  'errors.invalid_filter.detail': 'The filter on "{field}" is invalid: {detail}',
  'errors.unsafe_filter_value.detail':
    'The filter value for "{field}" contains characters that can not be searched for.',
  'errors.invalid_query.detail': 'The search text is invalid: {detail}',
  'errors.invalid_page.detail': 'Invalid pagination: {detail}',
})

/** The subset of `params` a client may see for `code` (none for a 5xx code). */
function clientParams(code: SearchErrorCode, params: MessageParams): MessageParams {
  const allowed = CLIENT_PARAMS[code]
  if (allowed === undefined) return {}
  const out: Record<string, string | number> = {}
  for (const key of allowed) {
    const value = params[key]
    if (value !== undefined) out[key] = value
  }
  return out
}

/**
 * A search failure. `code` is stable (branch on it), `status` is the HTTP status it maps to, and
 * the message says how to fix it.
 *
 * It is a framework `StrutvaneError`, so when it reaches a response the framework answers with
 * that status and code (a 400 for a bad filter, a 503 for an engine outage) instead of a generic
 * 500. The client sees only the parameters about its own input; the message stays server-side.
 *
 * @example
 * try { await Post.search(q).where('secret', 1).get() } catch (error) {
 *   if (error instanceof SearchError && error.code === 'not_filterable') …
 * }
 */
export class SearchError extends StrutvaneError {
  override readonly name: string = 'SearchError'
  /** The stable failure code. */
  override readonly code: SearchErrorCode
  /**
   * The HTTP status this failure maps to: 400 for bad input, 403 for a missing tenant, 503 for an
   * engine outage, 500 otherwise.
   */
  override readonly status: number

  constructor(code: SearchErrorCode, params: MessageParams = {}, options?: ErrorOptions) {
    super(code, {
      status: STATUS[code],
      params: clientParams(code, params),
      ...(options?.cause === undefined ? {} : { cause: options.cause }),
    })
    // The developer's message: the full catalog text with every parameter.
    this.message = formatMessage(SEARCH_MESSAGES_EN[code], params)
    this.code = code
    this.status = STATUS[code]
  }
}

/**
 * Is `value` a {@link SearchError} (optionally with this code)?
 *
 * @example
 * if (isSearchError(error, 'tenant_required')) …
 */
export function isSearchError(value: unknown, code?: SearchErrorCode): value is SearchError {
  return value instanceof SearchError && (code === undefined || value.code === code)
}
