# @strutvane/search

## 0.2.3

### Patch Changes

- 5c5d1e3: Accepts @strutvane/framework 0.8: the peer range and `strutvane.compat` add `^0.8.0` (now `^0.4.0 || ^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0`), so the package installs next to framework 0.8.0 and the 0.8 CLI loads it. The lower bound is unchanged.

## 0.2.2

### Patch Changes

- 44d5b38: Accepts @strutvane/framework 0.7: the peer range and `strutvane.compat` become `^0.4.0 || ^0.5.0 || ^0.6.0 || ^0.7.0`, so the package installs next to framework 0.7.0 and the 0.7 CLI loads it. The lower bound is unchanged.
- 3d8b4f8: A search on a tenant model with no active tenant now answers a 4xx instead of a 500 (search#27). A signed-in actor outside any team, or trusted code without `runWithTenant`, gets 403 `tenant_required` (with the framework's "Workspace required" title), the status the framework uses for a team table; `.for(null)`, where nobody is signed in to pick a tenant, gets 401 `unauthenticated`. Before, both were a 500 and were logged as server errors, so a client or a monitor counting 5xx couldn't tell this from a real fault. The search still fails closed: nothing reaches the engine without a tenant. `SearchError('tenant_required').status` is now 403.

## 0.2.1

### Patch Changes

- 2440ecd: Accepts `@strutvane/framework` 0.6. The peer range and `strutvane.compat` are now `^0.4.0 || ^0.5.0 || ^0.6.0`, so the package installs next to framework 0.6 and the 0.6 CLI loads it (the CLI refuses a package whose compat range does not accept its version). No code change: framework 0.5 keeps working as before.

## 0.2.0

### Minor Changes

- a006a2f: `.for(user)` now shows the same rows as the model's own CRUD API (search#13). When the app has a policy for the model (`app/policies/<model>.policy.ts`, or one registered with the `PolicyRegistry`), that policy decides alone, as it does for `GET /api/<table>`: `viewAny` must allow, `viewScope` is applied in the SQL that loads the hits, `view` re-checks every hit, and `readableFields` narrows what the text, filters and sorts may use. Before, search asked only the PermissionProvider's role map, so a team owner the policy allows got no results. Models without an app policy still follow the PermissionProvider; an extra policy (`.for(user, policy)` or the `policy` option) is still checked on top. A `viewScope()` answer search can't apply fails closed with the new `invalid_policy` code.

## 0.1.2

### Patch Changes

- A `SearchError` that reaches a response now answers with its own status and code instead of a generic 500: a filter on a field that is not filterable or sortable, an invalid filter value, bad search text or a bad page answer 400; an engine outage answers 503. `SearchError` now extends the framework's `StrutvaneError`, and the provider registers every search code (`SEARCH_ERRORS`) and a client-facing catalog for the 4xx codes (`SEARCH_PROBLEM_MESSAGES_EN`). A client sees only facts about its own request (the field it named); `error.message` keeps the full developer text, and a 5xx problem never names a model, a column or an engine reply.

## 0.1.1

### Patch Changes

- `node strut add search` / `install:search` without `--engine` now picks the **database** engine (no server), so search works right after installing (N-14). Before, it wrote `SEARCH_DRIVER=meilisearch`, and a new user without a Meilisearch server got a search add-on that couldn't answer.
  
  - Meilisearch is still picked without `--engine` when `MEILISEARCH_HOST` is already set (in `.env`, or in the environment, as Docker compose sets it). `--engine meilisearch|typesense|database` always wins.
  - The installer's last line names the engine, why it was picked, and the next step (`npm install meilisearch` for Meilisearch; how to switch to a server later, or back to `SEARCH_DRIVER=database`).
  - `config/search.ts` written by the installer lists `database` first in its comment. Existing apps are unchanged: `.env` keys and an existing `config/search.ts` are never overwritten.

## 0.1.0

### Minor Changes

- e459dff: Results, counts and the index now follow the database and the actor's permissions.
  
  - **Results match the database.** Every filter of a search (`where`, `whereNot`, `whereIn`,
    `filter`) is applied again in the SQL that loads the hits, so a hit whose current values no
    longer match is left out, whatever the index says.
  - **Index writes come from the framework's model events** (`post.created`, `.updated`, `.deleted`,
    `.restored`), which are emitted after the outermost commit and dropped on a rollback. A
    rolled-back write or a dry run no longer changes the index, whatever opened the transaction.
    Each event reads its row again, so the index ends up equal to the database. In an app the
    provider subscribes to the event bus; in scripts and tests `runWithSearch()` syncs writes. The
    `save()`/`forceDelete()` overrides are gone and `searchTransaction()` is now a plain transaction.
    Requires `@strutvane/framework` 0.2.0-next.2 or later.
  - **Every search states its authorization.** Add `.for(actor)` or, for trusted code only,
    `.unauthorized(reason)`; a search with neither fails with `authorization_required`. `.for(actor)`
    applies the PermissionProvider's `<model>.view` row filter in SQL (new manager option
    `permissions`, Searchable option `permission`), limits filters, sorting and text matching to
    `filterableFields(actor)` (other fields get the same answer as unknown ones), and checks a policy
    object on top. With `.for(actor)`, `SearchPage.total` and `lastPage` come from the visible rows
    (exact on a complete first page) or are `null`. `keys()` returns the keys of the rows `get()`
    returns.
  - **Flushing a tenant model is tenant-scoped.** Inside a tenant, `removeAllFromSearch()` /
    `search:flush --tenant` removes only that tenant's documents; with no active tenant it needs
    `{ allTenants: true }` / `--all-tenants` (otherwise `all_tenants_required`). Engines take an
    optional flush scope, and `EngineQuery.fields` narrows the matched fields.
- 03a4940: Full-text search for Strutvane models, in the spirit of Laravel Scout: `Searchable(Model(…), {
  searchable, filterable, sortable })`, `Post.search(q).where(…).orderBy(…).for(user).paginate()`,
  engines database (default), memory, Meilisearch and Typesense, after-commit index sync with
  `searchTransaction()` and `withoutSyncingToSearch()`, tenant-isolated and policy-checked results,
  hidden and secret columns never indexed, `node strut install:search`, `search:import` and
  `search:flush`.

### Patch Changes

- First plain 0.x release (no `-next` tag). `@strutvane/framework` is a peer at `^0.4.0 || ^0.5.0` (also `strutvane.compat`, so the 0.4 and 0.5 CLIs accept the package): it works with framework 0.4 or 0.5, and is built and tested against `0.5.0`, the version npm serves as `latest`.
