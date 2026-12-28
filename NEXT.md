## `fix/test-cleanup` (2026-12-15): test runs leave nothing behind (PR open, not merged)

- Done: `test/support/run-hygiene.ts` (first `globalSetup`: per-run temp root `sv-search-run-*`, removed at teardown, the run fails on leaks, killed runs swept); `test/support/docker-hygiene.ts` (`docker rm -fv`, labels `strutvane.test.suite=search` + pid, removal on exit/signals, sweep of dead runs' containers) used by `test/support/servers.ts`; `engines.test.ts` keeps a started server when the other fails (allSettled). Unit tests for both helpers. Test-only, no changeset.
- Proof: `npm run ci` 307 passed, 1 skipped; 4 containers started, 0 left, 0 volumes left, 0 temp folders left (before: also 0; these images mount no volume, so this is protection, not a measured leak).
- Next: merge after the coordinator's 3x gate.

# NEXT: `@strutvane/search` on `v2/search`

## 2026-12-14: `fix/acceptance-1214` (0.1.1, N-14), PR open, not merged

Acceptance N-14 (no-Docker report 2026-12-13): `install:search` wrote `SEARCH_DRIVER=meilisearch`, so a new user without a Meilisearch server got a search add-on that couldn't answer.
- `src/installer.ts`: without `--engine`, `chosenEngine(answers, meilisearchHost)` gives `database` (no server), or `meilisearch` when `MEILISEARCH_HOST` is already set (process environment first, as Docker compose would set it, then `.env`; empty or commented-out values don't count). `--engine` always wins. The last message names the engine, why, and how to switch.
- `install:search` details text, `config/search.ts` template comment, README install section.
- Tests: database default (no Meilisearch keys written), explicit meilisearch (keys, `npm install meilisearch` hint), `MEILISEARCH_HOST` in `.env` (plain, `export`, quoted, CRLF) and in the environment, blank/commented values, `--engine` over the host.
- Gate (Windows, *agent-reported*): `npm run ci` exit 0, 14 files, 298 passed + 1 skipped (symlink test, Windows without developer mode), coverage 98.71 / 93.14 / 98.3 / 99.29, build OK.
- Other repos: create-strutvane's catalogue still describes search as "Meilisearch or Typesense" and its preview fixture's `engine` follow-up defaults to `meilisearch`; if that follow-up ships, it should offer `database` and default to it (or pass nothing). D-11 (Docker mode has no meilisearch service) is create-strutvane's.

## 2026-12-13: framework 0.4 or 0.5 (`release/0.1.0`, PR #1)

- Framework 0.5.0 is on npm `latest`, so the package now accepts both lines: peer and
  `strutvane.compat` `^0.4.0 || ^0.5.0`, dev `@strutvane/framework` `0.5.0` (tests run on the newest
  line). CHANGELOG 0.1.0, CLAUDE.md and README ("Needs": framework 0.4 or 0.5) say so. Version stays
  `0.1.0`, no changeset.
- No source or test change was needed: 0.5.0's changes (admin screens, many-to-many manifest, query
  aggregates, the CSRF Origin check on API writes, `install:<name>`) don't change the model events,
  `PermissionProviderToken`, `ModelBase` or the tenancy helpers the package uses.
- Lockfile resolves only from the npm registry; `npm audit --omit=dev --audit-level=high`: 0.
- `npm ci` then `npm run ci` 3x in a row, all exit 0, with Docker running: 14 files, 292 passed + 1
  skipped (the Windows symlink test), so the 19 real-server cases (Meilisearch, Typesense, in their
  own `strutvane-search-test-*` containers) ran each time. Coverage 98.69 / 93.08 / 98.29 / 99.27.
- Still not merged: the lead merges once the npm trusted publisher and `RELEASE_ENABLED` are set up.

## 2026-12-12: framework 0.4 (`release/0.1.0`, PR #1)

- `@strutvane/framework` dev `0.4.2` (npm `latest`), peer and `strutvane.compat` `^0.4.0` (the 0.4 CLI
  refuses add-ons that still declare `^0.3.0`). CHANGELOG 0.1.0, CLAUDE.md and README say so. No source
  or test change was needed: every subpath used (`.`, `/contracts`, `/core`, `/database`, `/devkit`)
  exists in 0.4.2, both typechecks pass, and the model events, `PermissionProviderToken`, `ModelBase`
  and tenancy helpers behave as before (0.4's relation and pivot changes don't touch them).
- Synced from strutvane-tooling `origin/main` 5c2946e: `.npmrc` (`min-release-age-exclude` for
  `strutvane`/`create-strutvane`, `prefer-online`) and `ci.yml` (new `integration` job; this repo has
  no `test:integration`, so it passes without running anything).
- Version stays `0.1.0` (already versioned; no pending changeset). Lockfile resolves only from the npm
  registry; `npm audit --omit=dev --audit-level=high`: 0 vulnerabilities.
- `npm ci` then `npm run ci` 3x in a row, all exit 0: 14 files, 273 passed + 20 skipped, coverage
  98.69 / 92.79 / 98.29 / 99.27. The 20 skips: the 19 real-server cases (Meilisearch, Typesense)
  because Docker Desktop was not running, plus the Windows symlink test. GitHub's Linux runners have
  Docker, so CI runs the real-server cases. `check-code-rules`, `check-deps`, `check-package` (41
  files) pass.
- Left: re-run the real-server suites locally once Docker is up; `RELEASE-READINESS.md` still names
  `0.2.0-next.0` (header line) and needs its rows refreshed for 0.1.0.
- Still not merged: the lead merges once the npm trusted publisher and `RELEASE_ENABLED` are set up.

## 2026-12-06: framework 0.3 (plan item 0.4-6, decision #141)

- `@strutvane/framework` dev `0.3.1` (npm `latest`), peer and `strutvane.compat` `^0.3.0` (README too).
  No source change was needed: every subpath used exists in 0.3.1 and both typechecks and the tests pass.
  Version stays `0.1.0`.
- `npm ci` then `npm run ci` 3x in a row, all exit 0: 14 files, 292 passed + 1 skipped, coverage
  98.69 / 93.08 / 98.29 / 99.27. Real-server suites (Docker) not re-run.
- Still not merged: the lead merges once the npm trusted publisher and `RELEASE_ENABLED` are set up.

## 2026-12-02: release preparation for `0.1.0` (plain 0.x)

- Merged `origin/main` (copyright holder, TRADEMARKS.md). Changesets pre mode exited. The never-published
  `0.2.0-next.0` was reset so the first release is **0.1.0** (decision: unreleased add-ons start at
  0.1.0); its changelog entry is folded into 0.1.0.
- `@strutvane/framework`: dev `0.2.0-next.6` (npm `latest` on 2026-12-02), peer and `strutvane.compat`
  `^0.2.0-next.6`. Every subpath used (`.`, `/contracts`, `/core`, `/database`, `/devkit`) exists in
  next.6. The range does not accept framework 0.3.x: widen it (and re-test) once 0.3.0 is out.
- Example credentials in tests carry `// trufflehog:ignore`.
- `npm ci` then `npm run ci` 3x in a row, all exit 0: 14 files, 292 passed + 1 skipped, coverage
  98.69 / 93.08 / 98.29 / 99.27.
- PR to `main` from the single-commit branch `release/0.1.0`. Not merged (the lead merges after the
  npm trusted publisher and `RELEASE_ENABLED` are set).

## Session 2026-11-27: hardening (committed in e459dff)

The project lead asked for no commit, no push and no publish today (the office git identity was
active). Everything below is in the working tree of `v2/search` on top of 501722f.

### Done
1. **Results match the database's truth.**
   - `hydrate.ts` re-applies every validated filter (all operators: eq, ne, in, gt/gte/lt/lte,
     null, not null; every field type) to the SQL that loads the hits, through the database
     engine's `applyCondition` (now exported). The tenant condition is skipped (the ORM's tenant
     scope already applies). A hit whose current row doesn't match is dropped.
   - Index sync moved onto the framework's after-commit model events (`post.created`, `.updated`,
     `.deleted`, `.restored`). The `save()`/`forceDelete()` overrides and the pre-commit path
     (`afterCommit()` + "foreign transaction" warning) are gone. `SearchServiceProvider` subscribes
     to the app's event bus (one subscription per event type, models imported after boot included,
     unsubscribed at shutdown); `runWithSearch()` installs a model-event dispatcher that syncs and
     hands the event on to the dispatcher already in scope (marked, so the bus listener skips it;
     no double sync). Every event re-reads its key through the ORM (inside the event's tenant, or
     the record's own tenant column) and upserts or removes accordingly, so stale, repeated or
     forged events can only re-sync database truth. `searchTransaction()` is a plain transaction.
   - With framework 0.2.0-next.2 the old mixin no longer saw soft deletes (they no longer go
     through `save()`), which the baseline run showed (1 failing test before the change).
2. **Authorization is mandatory.**
   - No `.for(actor)` and no `.unauthorized(reason)` → `authorization_required` (get, paginate,
     keys). Calling both → `authorization_required`. `.unauthorized()` needs a 1–200 character
     printable reason and is logged once per model and reason (`manager.warnOnce`). Flagged in the
     README ("review every use").
   - `.for(actor)` uses the PermissionProvider (`SearchManager` option `permissions`, else the
     app's `PermissionProviderToken`): `filterFor(actor, '<resource>.view', '<resource>')` is
     applied with `wherePolicy` in the hydration SQL; `{ op: 'false' }` returns an empty page
     without calling the engine. Resource key = Searchable option `permission`, else the class name
     in camelCase (the framework's rule). A non-Actor value → `invalid_actor`.
   - `filterableFields(actor)` narrows filter fields (`not_filterable`), sort fields
     (`not_sortable`) and the fields the text matches (`EngineQuery.fields`: Meilisearch
     `attributesToSearchOn`, Typesense `query_by`, database columns, memory fields), with the same
     error as an unknown field.
   - A policy object (`.for(actor, policy)` / `policy` option) still applies on top; with neither
     provider nor policy → `policy_required`.
   - With `.for()`, `total`/`lastPage` are the visible count when the engine returned every match
     on the first page, else `null` (`SearchPage.total: number | null`). `keys()` now returns the
     keys of the rows `get()` returns (database-checked, authorized).
3. **Tenant-scoped flush.** `flushModel(model, { allTenants? })` / `removeAllFromSearch(options)`:
   inside a tenant only that tenant's documents (engine `flush(index, { tenant })`: Meilisearch
   filtered `deleteDocuments`, Typesense `DELETE documents?filter_by=__tenant:=…`, memory filtered);
   outside a tenant on a tenant model only with `allTenants: true`, else `all_tenants_required`.
   `search:flush` gained `--tenant <uuid>` and `--all-tenants` (exclusive).
4. New error codes: `authorization_required`, `invalid_actor`, `all_tenants_required` (catalog).
5. `npm ci` fix: dev dependency `@strutvane/framework` 0.2.0-next.2 and the sibling repos' pinned
   `allowScripts` (esbuild 0.18.20 / 0.25.12 / 0.28.2 allowed, fsevents 2.3.3 denied); lockfile
   regenerated from the registry.
6. Docs: README (search, safety, sync, flush, testing), CLAUDE.md invariants, changeset.

### Tests added (each covers the whole class)
- `test/hydrate.test.ts`: an engine that ignores every filter, compared with the SQL engine for 20
  operator/type cases (eq/ne string, int, bool; in; gt/gte/lt/lte int, decimal, date; null, not
  null, in-with-null; two filters); a stale real index per operator (eq, ne, in, gt, lt, null,
  not null) → dropped. Mutation check: with the re-apply removed, all 27 fail.
- `test/authorization.test.ts`: authorization required; reason rules and exclusivity; the log;
  provider filter on memory and database engines; anonymous actor; "total never exceeds visible
  rows" over actors × page sizes; `{ op: 'false' }`; `invalid_actor`; policy on top; the SQL
  filter proven with an engine that answers every key; unreadable filter/sort fields give the
  same answer as unknown ones; text never matches unreadable fields; `permission` option.
- `test/sync.test.ts` (rewritten): rollback after save → old filter finds nothing; rolled-back
  create; failed savepoint; dry run; nested transaction defers to the outermost commit; stale and
  forged events re-sync from the database; dispatcher chain (hand-on, once, failure still hands
  on); `runWithSearch`.
- `test/provider.test.ts`: sync through the app's event bus, rollback inside the app, no double
  sync with `runWithSearch` inside the app, unsubscribe at shutdown, odd bus payloads.
- `test/tenancy.test.ts`: tenant-scoped `removeAllFromSearch` (the flag can't widen it), the
  all-tenants flag, tenant events without a tenant.
- `test/commands.test.ts`: `search:flush` `--tenant` / `--all-tenants` / both / bad UUID.
- `test/engines.test.ts`: Meilisearch and Typesense scoped flush and `fields` requests.
- `test/servers/engines.test.ts`: scoped flush and `fields` on real Meilisearch v1.57.0 and
  Typesense 30.2; end-to-end rollback on both servers.
- `test/types.test-d.ts`: `.for()`, `.unauthorized()` needs a reason, `total: number | null`,
  flush options.

### Gate results (agent-reported, this session, Windows / Node 24.21 / npm 11.19)
Plain `npm ci` (exit 0), then `npm run ci` 3× in a row on the final tree, exit 0 each time:
- run 1: 273 passed, 20 skipped; run 2: 273 passed, 20 skipped. The 19 extra skips are the
  real-server suites: `docker info` took ~38 s on this loaded machine, longer than the 20 s probe
  in `test/support/servers.ts`, so they skipped with the reason.
- run 3: 292 passed, 1 skipped (the Windows symlink test), real Meilisearch and Typesense
  included. A separate real-server run earlier in the session: 28 passed.
- Coverage (statements / branches / functions / lines): 98.69 / 92.79–93.08 / 98.29 / 99.27.
- No `strutvane-search-test-*` containers left behind.
- Consider raising the Docker probe timeout (20 s) so a slow Docker Desktop doesn't skip the
  server suites.

### Failures seen / known limits
- Baseline before the change (framework next.2): 1 failing test (soft delete no longer through
  `save()`), fixed by the move to model events.
- `withoutSyncingToSearch()` is checked when the event is delivered (after the commit): a
  transaction opened outside it with writes inside it still syncs. Documented; wrap the
  transaction.
- With Meilisearch, string equality filters are case-insensitive in the engine; hydration now
  applies the database's comparison, so results follow the database (documented).
- `total` is `null` for `.for()` searches beyond a complete first page (exact counts would need
  every match read or the policy pushed into the engine).
- The `Actor` shape is required for `.for()` when a PermissionProvider decides; an app whose
  `AuthUser` is its own user model passes `ctx.actor`.

## Next
1. Coordinator: re-run `npm ci && npm run ci` 3× on this tree; review the diff; commit with the
   personal identity (`identity-check` OK) as conventional, signed-off commits.
2. Security review (`security-reviewer`) of the new authorization and sync paths; written threat
   model (R3). R2 CI matrix (the symlink test runs on Linux/macOS only).
3. Hub: integration map / catalogue entry: search listens to `<model>.created/.updated/.deleted/
   .restored` (domain events) and reads `PermissionProviderToken`; frameworkRange `^0.2.0-next.2`.
4. Later: exact visible counts (push the provider filter into the database engine's query; for
   server engines, a count over the hydrated set), queued indexing (framework queues),
   `toSearchableArray`, policy lookup by model name, hybrid/vector search.

## Framework gaps (for the project lead)
- `PolicyRegistryToken` / `allows()` not exported → a policy object is passed or set in options.
- No public tenancy accessor (tenant column / mode) → tenant models detected by the `t.tenant()`
  flag.
- No built-in `install:<name>`; no devkit helper for `bootstrap/providers.ts` / `config/index.ts`
  edits.
- `isolatedDeclarations` forbids `class Post extends Searchable(...)` in the package's own tests,
  so tests type-check through `test/tsconfig.json`.
- (Resolved by framework 0.2.0-next.2: model events and `Connection.afterCommit()`.)
