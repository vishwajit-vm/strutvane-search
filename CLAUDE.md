# CLAUDE.md: strutvane-search (`@strutvane/search`)

Project memory for Claude Code in this repo. The ecosystem rules are in `.claude/ECOSYSTEM.md`
(synced, identical in every repo): read it first.

@.claude/ECOSYSTEM.md

## What this is

Full-text search for Strutvane models, Laravel Scout's flow: `Searchable(Model('posts'), {...})`,
`Post.search('q').where(...).for(user).paginate()`, engines `database` (default), `memory`,
Meilisearch (`/meilisearch`, official client) and Typesense (`/typesense`, built-in fetch client),
`search:import` / `search:flush` / `install:search` commands, `SearchServiceProvider`.

## Invariants (security; each has tests)

- Hidden/secret columns (the framework's `settings().hidden`) are refused in the options and never
  in a document. Documents hold only `id`, declared fields and the tenant field.
- Tenant isolation: one shared index per model; every search on a tenant model carries
  `__tenant = currentTenant()` added by the builder (never by callers); no tenant → `tenant_required`.
  Hits are re-read through the ORM (tenant scope, soft deletes, global scopes) before returning,
  with every validated filter re-applied in that SQL: results match the database, not the index.
- Authorization is mandatory: no `.for(actor)` and no `.unauthorized(reason)` →
  `authorization_required`. `.for(user)` follows the model's app policy when there is one (it
  decides alone, as in the CRUD API: `viewAny`, `viewScope` in the hydration SQL, `view` per hit,
  `readableFields`; `src/app-policy.ts`, search#13). Otherwise it applies the PermissionProvider's `filterFor('<model>.view')`
  in the hydration SQL, intersects filter/sort/match fields with `filterableFields(actor)` (refused
  like unknown fields), and a policy object's `view` on top; neither provider nor policy →
  `policy_required`. With `.for()`, `total`/`lastPage` come from the visible set or are `null`.
- Filters: names from the `filterable`/`sortable` allow-lists only; values typed; strings quoted by
  one function per engine (`filters.ts`), fuzzed.
- Index writes come only from the framework's after-commit model events (`sync.ts`: app event bus
  via the provider, or `runWithSearch()`'s dispatcher); each event re-reads the key from the
  database. A rolled-back write never changes the index. No write method is overridden.
- Flush on a tenant model: inside a tenant only that tenant's documents (filtered delete); outside
  one only with `{ allTenants: true }` / `--all-tenants`, else `all_tenants_required`.

## State

0.1.0 is on npm `latest` (checked 2026-12-14); peer `@strutvane/framework` `^0.4.0 || ^0.5.0 || ^0.6.0 || ^0.7.0 || ^0.8.0` (framework 0.4, 0.5, 0.6, 0.7 or 0.8; dev `0.8.0`). 0.1.1 (N-14: the installer defaults to the `database` engine unless `MEILISEARCH_HOST` is set) is on `fix/acceptance-1214`. See `NEXT.md` for what is done, the framework gaps and the next steps.
