# @strutvane/search

[![npm](https://img.shields.io/npm/v/@strutvane/search)](https://www.npmjs.com/package/@strutvane/search)

**npm:** [`@strutvane/search`](https://www.npmjs.com/package/@strutvane/search) · **Changelog:** [CHANGELOG.md](CHANGELOG.md) · **Docs:** [strutvane-docs.vercel.app](https://strutvane-docs.vercel.app/)

Full-text search for [Strutvane](https://github.com/vishwajit-vm/strutvane) models, in the
spirit of Laravel Scout. Mark a model searchable, and it stays in step with a search index as you
save and delete rows. Then search it with filters, sorting, pagination and policy checks.

| | |
|---|---|
| Package | `@strutvane/search` (`0.1.0`) |
| Engines | **database** (default, no server), **Meilisearch**, **Typesense**, **memory** (tests) |
| Needs | `@strutvane/framework` 0.4, 0.5 or 0.6 (peer), Node 24.3+ |
| License | MIT © Vishwajit Mall |

## Install

```bash
node strut add search                         # database (no server), or Meilisearch if MEILISEARCH_HOST is set
node strut add search --engine meilisearch
node strut add search --engine typesense
```

Without `--engine`, the installer picks the **database** engine, which needs no server, so search
works as soon as it is installed. If `MEILISEARCH_HOST` is already set (in `.env`, or in the
container's environment in Docker mode), it picks Meilisearch instead. `--engine` always wins.
Switching later is one line in `.env` (`SEARCH_DRIVER=meilisearch`, plus `MEILISEARCH_HOST` and
`MEILISEARCH_KEY`), then `node strut search:import <Model>`.

`node strut add search` installs the package and runs its installer. If you installed the package
yourself (`npm install @strutvane/search`), `node strut install:search` runs the same installer with
the same flags (framework 0.5 or later).

The installer writes `config/search.ts`, lists it in `config/index.ts`, adds `SEARCH_DRIVER` and
the engine's keys to `.env` / `.env.example` (key values are written empty, never invented), and
registers `SearchServiceProvider` in `bootstrap/providers.ts`. `--dry-run --diff` previews it.
Running it again changes nothing. `node strut remove search` reverses it and keeps
`config/search.ts`.

For Meilisearch, also run `npm install meilisearch` (the official client is an optional peer). The
Typesense engine needs nothing extra.

## Make a model searchable

```ts
// app/models/post.ts
import { Model } from '@strutvane/framework/database'
import { Searchable } from '@strutvane/search'
import { PublishedOnly } from '../policies/published-only.ts'

export class Post extends Searchable(Model('posts', { fillable: ['title', 'body'] }), {
  searchable: ['title', 'body'],              // text columns the query matches, most important first
  filterable: ['status', 'author_id', 'published_on'],
  sortable: ['published_on'],
  perPage: 20,
  shouldBeSearchable: (post) => post.status === 'published',
  policy: new PublishedOnly(),                // optional: an extra check on top of the model's own authorization
}) {}
```

Column names are checked at compile time against your generated table types, and again at runtime
against the schema snapshot. **Hidden and secret columns can't be indexed.** These are the model's
`hidden` list, `.hidden()` / `.secret()` in a migration, and secret-looking names such as
`password`, `*_token` or `api_key`. Listing one is an error, and a document only ever holds the
primary key and the columns you declared. Only text columns can be `searchable`. JSON columns
aren't supported.

Then fill the index once:

```bash
node strut search:import Post                 # in chunks, by primary key; safe to run again
node strut search:import Project --tenant <id>
node strut search:flush Post                  # empty the index (the database is untouched)
node strut search:flush Project --tenant <id> # a tenant model: one tenant's documents
node strut search:flush Project --all-tenants # a tenant model: every tenant (explicit only)
```

`Post.removeAllFromSearch()` does the same from code. On a tenant model it empties only the active
tenant's documents; with no active tenant it refuses (`all_tenants_required`) unless you pass
`{ allTenants: true }`.

## Search

```ts
const posts = await Post.search('release notes').for(ctx.actor).get()

const page = await Post.search(request.query.q)
  .where('status', 'published')
  .whereIn('author_id', [1, 2])
  .filter('published_on', 'gte', new Date('2026-01-01'))
  .orderBy('published_on', 'desc')
  .query((q) => q.with('author'))   // narrow or eager-load the database read
  .for(ctx.actor)                   // required: only what this actor may see
  .paginate(20, 2)                  // { data, total, perPage, currentPage, lastPage }
```

Every search says whose results these are, or it doesn't run (`authorization_required`):

- `.for(actor)` returns only what the actor may see (see below).
- `.unauthorized(reason)` searches without authorization. **Review every use:** it is meant only
  for trusted code that isn't answering a user (an export, a queue job, an admin tool that checks
  access itself). The reason is logged once per model and reason.

- Results are real model instances, in the engine's order.
- Every word of the query must match a searchable column, on every engine.
- Filters work on `filterable` columns: `eq`, `ne`, `gt`, `gte`, `lt`, `lte` and `in`. Ordering
  operators work on numbers and dates. `null` matches a missing value (Typesense refuses null
  filters).
- Sorting works on `sortable` columns. Without `orderBy`, results come in relevance order.
- Bad input (an unknown or non-filterable field, a wrong type, an oversized page) throws a
  `SearchError` with a stable `code` and HTTP `status` 400.

## How results stay safe

- **Results match the database.** Every hit is loaded again through the model's ORM query before
  it is returned. That query applies the tenant scope, soft deletes and global scopes, and every
  filter of the search again, so a hit whose current values no longer match (a stale or wrong
  index entry) is dropped. String equality follows the database's comparison. A stale index can
  make a result go missing, but it can never show a row that doesn't match.
- **Authorization: the same rows as the model's own API.** `.for(user)` decides what is visible
  the way the CRUD API does:
  - **The model has a policy in the app** (`app/policies/post.policy.ts`, or one registered with
    the `PolicyRegistry`): that policy decides alone, and the role map is not asked, exactly as
    for `GET /api/posts`. `viewAny(user)` must allow; `viewScope(user)` is applied in the SQL that
    loads the hits; `view(user, post)` re-checks every hit; `readableFields(user)` narrows what
    the text, filters and sorts may use; `before()` decides first. Pass the request's user
    (`ctx.user`) as it is. A `viewScope()` or `readableFields()` answer search can't apply fails
    with `invalid_policy`.
  - **No policy for the model:** the PermissionProvider (`@strutvane/auth`'s role map, or the
    manager's `permissions` option) gives the actor's row filter for `<model>.view` (`post.view`;
    set `permission` in the options to use another resource key), applied in the SQL that loads
    the hits, and its `filterableFields` narrows what the actor may filter, sort and match the
    text on. Any other field is refused with the same answer as an unknown field.
  - An extra policy object (`.for(user, policy)` or the `policy` option) is checked on top of
    either (deny by default; `before()` is honoured). With no app policy, no provider and no
    extra policy, the search fails with `policy_required` instead of skipping the check.
- **Counts never reveal hidden rows.** With `.for(actor)`, `total` and `lastPage` are exact when
  the whole result fitted in the first page, and `null` otherwise; never the index's raw count.
  Rows the database or the authorization removes shorten the page. With `.unauthorized()`,
  `total` is the index's count.
- **Tenants.** Each model has one shared index. On a tenant model (a `t.tenant()` column), every
  document stores its row's tenant, and every search is filtered on the active tenant. Search adds
  that filter itself; callers can't name or remove it. Searching without an active tenant fails
  closed, as the caller's state rather than a server fault: `.for(null)` (nobody signed in)
  answers 401 `unauthenticated`, and a signed-in actor outside any team, or trusted code without
  `runWithTenant`, answers 403 `tenant_required` (the framework's status for a team table).
- **No filter injection.** Field names come only from your allow-lists. Values are converted to
  the field's type. Strings are quoted by one tested and fuzzed function per engine. A value
  Typesense can't quote safely (one containing a backtick) is refused.

## Keeping the index in step

Saving, deleting, soft-deleting and restoring a searchable model updates the index **after the
outermost commit**. Search listens to the framework's model events (`post.created`, `.updated`,
`.deleted`, `.restored`), which are emitted only once the outermost transaction commits and are
dropped on a rollback, a rolled-back savepoint or a dry run, whatever opened the transaction:

```ts
import { transaction } from '@strutvane/framework/database'
import { withoutSyncingToSearch } from '@strutvane/search'

await transaction(async () => {
  const post = await Post.create({ title: 'Hello', body: '…' })
  await post.tags().attach([1, 2])
}) // indexed here, after COMMIT; a rollback indexes nothing

await withoutSyncingToSearch(() => seedTenThousandPosts()) // then: node strut search:import Post
```

In an app, `SearchServiceProvider` subscribes to the app's event bus. In scripts and tests,
`runWithSearch(manager, …)` syncs the writes made inside it. An event only says which key
changed: search reads that row again (inside its tenant) and indexes it as the database has it,
or removes it when it is gone, soft-deleted or rejected by `shouldBeSearchable`. Late or repeated
events therefore still leave the index equal to the database. `withoutSyncingToSearch()` is
checked when the event is delivered, after the commit, so wrap the whole transaction in it.
`searchTransaction()` is kept as a plain `transaction()`. If writing to the index fails after the database committed, the failure is logged
through the framework's logger and the request goes on (`SEARCH_SYNC_ERRORS=report`, the default).
`search:import` repairs the index. Set `SEARCH_SYNC_ERRORS=throw` to make the request fail
instead. Mass updates and raw SQL bypass models, as in Laravel, so run `search:import` after them.

Index writes go through an `IndexDispatcher` as plain-data jobs. Today they run right away; once
the framework has queues, a queue driver can take them over.

## Configuration (`config/search.ts`, `.env`)

| `.env` | Default | |
|---|---|---|
| `SEARCH_DRIVER` | `database` | `meilisearch`, `typesense`, `database`, `memory` |
| `SEARCH_PREFIX` | empty | prepended to every index name (`staging_`) |
| `SEARCH_SYNC` | `after-commit` | `off` stops model writes from touching the index |
| `SEARCH_SYNC_ERRORS` | `report` | or `throw` |
| `SEARCH_TIMEOUT_MS` | `5000` | per request to a search server |
| `MEILISEARCH_HOST` / `MEILISEARCH_KEY` | `http://127.0.0.1:7700` / empty | the key is required outside local development |
| `TYPESENSE_HOST` / `_PORT` / `_PROTOCOL` / `_API_KEY` | `127.0.0.1` / `8108` / `http` / empty | the key is always required |

A host must be a plain `http(s)` URL with no user name or password in it. A bad setting fails the
boot and names the setting.

## Engines

- **database**: no server. Each word is matched as a literal, case-insensitive substring of a
  searchable column, through the ORM. There is nothing to import.
- **meilisearch** (`@strutvane/search/meilisearch`): the official `meilisearch` client (MIT, no
  dependencies of its own). Index settings are applied once per process, `displayedAttributes` is
  `['id']`, and writes wait for their task by default.
- **typesense** (`@strutvane/search/typesense`): a small built-in client over `fetch`, rather than
  the official package, which pulls in axios, loglevel and tslib. Collections are typed from the
  model, fields added later are added to the collection, and requests never follow redirects.
- **memory**: an in-process index for tests and single-process apps.

Tested against Meilisearch v1.57.0 and Typesense 30.2 in throwaway containers.

## Testing your app

```ts
import { MemoryEngine, runWithSearch, SearchManager } from '@strutvane/search'

const manager = new SearchManager({ engine: new MemoryEngine(), onSyncError: 'throw' })
await runWithSearch(manager, async () => {
  await Post.create({ title: 'Hello' })
  expect(await Post.search('hello').unauthorized('test').get()).toHaveLength(1)
})

// .for(actor) without @strutvane/auth: give the manager a PermissionProvider.
new SearchManager({ engine: new MemoryEngine(), permissions: testPermissions })
```

## Not yet

These are planned, not built: queued indexing (the framework has had a queue since 0.3, but
today the index is updated in the same process, right after each commit), custom documents
(`toSearchableArray`), hybrid and vector search, and highlighting.

## Author

Strutvane is created and maintained by **Vishwajit Mall** — [@vishwajitvm](https://github.com/vishwajitvm) · vishwajitmall50@gmail.com

Trademarks: see [TRADEMARKS.md](TRADEMARKS.md).
