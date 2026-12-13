# @strutvane/search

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
