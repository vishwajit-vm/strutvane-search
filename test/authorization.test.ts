/**
 * Authorization is part of every search, checked from the caller's side:
 * - a search that doesn't say whose results these are never runs;
 * - `.for(actor)` applies the PermissionProvider's row filter for `<model>.view` in the SQL that
 *   loads the hits (proved with an engine that answers every key), never only in memory;
 * - fields the actor may not read can't be filtered, sorted or matched on, and the refusal is the
 *   same as for an unknown field (no way to learn that the field exists);
 * - counts never reveal rows the actor can't see: `total` never exceeds the visible rows.
 * Each runs on the memory engine (a real index) and the database engine (SQL).
 */
import type { Actor, PermissionProvider, QueryFilter } from '@strutvane/framework/contracts'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import {
  DatabaseEngine,
  type EngineQuery,
  type IndexDefinition,
  isSearchError,
  MAX_UNAUTHORIZED_REASON,
  MemoryEngine,
  type SearchEngine,
  SearchManager,
  useSearch,
} from '../src/index.ts'
import { useTestDatabase } from './support/database.ts'
import { Post as PolicyPost, Note as Post } from './support/models.ts'
import { synced } from './support/sync.ts'

useTestDatabase()

/** An actor whose `attrs.authorId` the provider's filter refers to. */
const actor = (authorId: number, id = `user-${authorId}`): Actor => ({
  id,
  type: 'user',
  roles: [],
  attrs: { authorId },
})

/** Authors 1–3 own these rows: author 1 has 3, author 2 has 2, author 3 has 1. */
const AUTHORS = [1, 1, 1, 2, 2, 3] as const

/** Rows whose author is the actor: `author_id = $actor.attrs.authorId`, in SQL. */
const OWN_ROWS: QueryFilter = { op: 'eq', field: 'author_id', value: { $actor: 'attrs.authorId' } }

interface ProviderCalls {
  readonly filterFor: unknown[][]
  readonly filterableFields: unknown[][]
}

function provider(
  options: { readonly filter?: QueryFilter; readonly readable?: readonly string[] } = {},
): { readonly provider: PermissionProvider; readonly calls: ProviderCalls } {
  const calls: ProviderCalls = { filterFor: [], filterableFields: [] }
  const readable = options.readable
  return {
    calls,
    provider: {
      can: async () => ({ allowed: false, reason: 'default-deny' }),
      filterFor: async (...args) => {
        calls.filterFor.push(args)
        return options.filter ?? OWN_ROWS
      },
      ...(readable === undefined
        ? {}
        : {
            filterableFields: async (...args) => {
              calls.filterableFields.push(args)
              return new Set(readable)
            },
          }),
    },
  }
}

/** The error a call fails with ('no error' when it succeeds). */
async function failure(run: () => unknown): Promise<{ code: string; message: string }> {
  try {
    await run()
  } catch (error) {
    return isSearchError(error)
      ? { code: error.code, message: error.message }
      : { code: String(error), message: '' }
  }
  return { code: 'no error', message: '' }
}

async function seed(): Promise<void> {
  await synced(async () => {
    for (const [index, author] of AUTHORS.entries())
      await Post.forceCreate({
        title: `Note ${index}`,
        body: index === 0 ? 'secret launch plan' : 'plain words',
        author_id: author,
        views: index * 10,
      })
  })
}

/** An engine that answers every key it holds, whatever the query says. */
function answersEverything(memory: MemoryEngine): SearchEngine {
  return {
    name: 'answers-everything',
    keepsIndex: true,
    ensureIndex: (index) => memory.ensureIndex(index),
    upsert: (index, documents) => memory.upsert(index, documents),
    remove: (index, keys) => memory.remove(index, keys),
    flush: (index) => memory.flush(index),
    search: (index: IndexDefinition, query: EngineQuery) =>
      memory.search(index, { ...query, text: '', filters: [] }),
  }
}

describe('a search must say whose results these are', () => {
  beforeEach(async () => {
    useSearch(new SearchManager({ engine: new MemoryEngine(), onSyncError: 'throw' }))
    await seed()
    return () => useSearch(undefined)
  })

  test('without .for() or .unauthorized(), nothing runs', async () => {
    for (const run of [
      () => Post.search('').get(),
      () => Post.search('').paginate(),
      () => Post.search('').keys(),
      () => Post.search('note').where('status', 'draft').take(3).get(),
    ])
      expect((await failure(run)).code).toBe('authorization_required')
  })

  test('.unauthorized() needs a reason, and is not combined with .for()', async () => {
    for (const reason of ['', '   ', 'x'.repeat(MAX_UNAUTHORIZED_REASON + 1), 'a\nb', 42])
      expect((await failure(() => Post.search('').unauthorized(reason as string))).code).toBe(
        'authorization_required',
      )
    expect((await failure(() => Post.search('').for(actor(1)).unauthorized('export'))).code).toBe(
      'authorization_required',
    )
    expect((await failure(() => Post.search('').unauthorized('export').for(actor(1)))).code).toBe(
      'authorization_required',
    )
  })

  test('.unauthorized() is logged once per model and reason', async () => {
    const warn = vi.fn()
    useSearch(
      new SearchManager({ engine: new MemoryEngine(), logger: { warn, error: vi.fn() } as never }),
    )
    await Post.search('').unauthorized('sitemap export').get()
    await Post.search('').unauthorized('sitemap export').get()
    await Post.search('').unauthorized('admin report').get()
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls[0]?.[1]).toEqual({ model: 'Note', reason: 'sitemap export' })
  })
})

describe.each([
  ['memory', () => new MemoryEngine()],
  ['database', () => new DatabaseEngine()],
] as const)('.for(actor) with a PermissionProvider on the %s engine', (_name, makeEngine) => {
  let calls: ProviderCalls
  beforeEach(async () => {
    const made = provider()
    calls = made.calls
    useSearch(
      new SearchManager({ engine: makeEngine(), permissions: made.provider, onSyncError: 'throw' }),
    )
    await seed()
    return () => useSearch(undefined)
  })

  test("asks for '<model>.view' and returns only the actor's rows", async () => {
    const mine = await Post.search('').for(actor(2)).get()
    expect(mine.map((post) => post.author_id)).toEqual([2, 2])
    expect(calls.filterFor[0]).toEqual([actor(2), 'note.view', 'note'])
    expect(await Post.search('').for(actor(2)).keys()).toEqual(mine.map((p) => String(p.id)))
  })

  test('an anonymous actor sees nothing the filter does not allow', async () => {
    // A null actor's values never match (two-valued, NULL-safe policy semantics).
    expect(await Post.search('').for(null).get()).toEqual([])
    expect(await Post.search('').for(null).paginate()).toMatchObject({ data: [], total: 0 })
  })

  test('total never exceeds the visible rows, for any page size and actor', async () => {
    for (const author of [1, 2, 3, 4])
      for (const perPage of [1, 2, 3, 5, 6, 10]) {
        const visible = AUTHORS.filter((owner) => owner === author).length
        const first = await Post.search('').for(actor(author)).orderBy('views').paginate(perPage)
        expect(first.data.length).toBeLessThanOrEqual(visible)
        if (first.total !== null) {
          expect(first.total).toBe(visible)
          expect(first.lastPage).toBe(Math.max(1, Math.ceil(visible / perPage)))
        } else expect(first.lastPage).toBeNull()
        const second = await Post.search('')
          .for(actor(author))
          .orderBy('views')
          .paginate(perPage, 2)
        expect(second.total === null || second.total <= visible).toBe(true)
      }
  })

  test('a provider that allows nothing gives an empty page with total 0', async () => {
    useSearch(
      new SearchManager({
        engine: makeEngine(),
        permissions: provider({ filter: { op: 'false' } }).provider,
      }),
    )
    expect(await Post.search('').for(actor(1)).paginate()).toMatchObject({
      data: [],
      total: 0,
      lastPage: 1,
    })
  })

  test('a value that is not an Actor is refused', async () => {
    expect(
      (
        await failure(() =>
          Post.search('')
            .for({ id: 1 } as never)
            .get(),
        )
      ).code,
    ).toBe('invalid_actor')
  })

  test('a policy object is checked on top of the provider', async () => {
    const onlyEven = { view: (_user: unknown, post: Post) => post.views % 20 === 0 }
    const seen = await Post.search('').for(actor(1), onlyEven).orderBy('views').get()
    expect(seen.map((post) => post.views)).toEqual([0, 20])
  })
})

describe('the row filter runs in the SQL that loads the hits', () => {
  test('an engine answering every key still returns only the actor rows', async () => {
    const memory = new MemoryEngine()
    useSearch(
      new SearchManager({
        engine: answersEverything(memory),
        permissions: provider().provider,
        onSyncError: 'throw',
      }),
    )
    try {
      await seed()
      // No policy object anywhere: only the SQL filter can have removed the other rows.
      const seen = await Post.search('secret').for(actor(3)).get()
      expect(seen.map((post) => post.author_id)).toEqual([3])
      const page = await Post.search('').for(actor(3)).paginate(10)
      expect(page.total).toBe(1)
    } finally {
      useSearch(undefined)
    }
  })
})

describe.each([
  ['memory', () => new MemoryEngine()],
  ['database', () => new DatabaseEngine()],
] as const)('fields the actor may not read, on the %s engine', (_name, makeEngine) => {
  let engine: SearchEngine
  beforeEach(async () => {
    const made = provider({ filter: { op: 'true' }, readable: ['title', 'status', 'author_id'] })
    engine = makeEngine()
    useSearch(new SearchManager({ engine, permissions: made.provider, onSyncError: 'throw' }))
    await seed()
    return () => useSearch(undefined)
  })

  /** A refusal's message with the field name taken out, to compare two refusals. */
  const shape = (refusal: { code: string; message: string }, field: string) => ({
    code: refusal.code,
    message: refusal.message.replaceAll(field, '<field>'),
  })

  test('a filter on an unreadable field gets the same answer as an unknown field', async () => {
    const unreadable = await failure(() => Post.search('').for(actor(1)).where('views', 1).get())
    const unknown = await failure(() => Post.search('').for(actor(1)).where('nope', 1).get())
    expect(unreadable.code).toBe('not_filterable')
    expect(shape(unreadable, 'views')).toEqual(shape(unknown, 'nope'))
    // The same field is filterable when the actor may read it (allowed by the provider here).
    expect(await Post.search('').for(actor(1)).where('author_id', 2).get()).toHaveLength(2)
  })

  test('sorting on an unreadable field gets the same answer as an unknown field', async () => {
    const unreadable = await failure(() => Post.search('').for(actor(1)).orderBy('views').get())
    const unknown = await failure(() => Post.search('').for(actor(1)).orderBy('nope').get())
    expect(unreadable.code).toBe('not_sortable')
    expect(shape(unreadable, 'views')).toEqual(shape(unknown, 'nope'))
  })

  test('the text never matches an unreadable field', async () => {
    // "secret" appears only in body, which this actor may not read.
    expect(await Post.search('secret').for(actor(1)).get()).toEqual([])
    expect(await Post.search('secret').for(actor(1)).paginate()).toMatchObject({ total: 0 })
    // Readable fields still match.
    expect((await Post.search('note').for(actor(1)).get()).length).toBe(AUTHORS.length)
  })

  test('with no readable searchable field, text matches nothing; an empty text still lists', async () => {
    useSearch(
      new SearchManager({
        engine,
        permissions: provider({ filter: { op: 'true' }, readable: ['status'] }).provider,
      }),
    )
    expect(await Post.search('note').for(actor(1)).get()).toEqual([])
    expect(await Post.search('').for(actor(1)).get()).toHaveLength(AUTHORS.length)
  })
})

describe('without a PermissionProvider', () => {
  test('.for() falls back to a policy object, and fails without one', async () => {
    useSearch(new SearchManager({ engine: new MemoryEngine(), onSyncError: 'throw' }))
    try {
      await seed()
      const mine = await PolicyPost.search('')
        .for({ id: 2 } as never)
        .get()
      expect(mine.map((post) => post.author_id)).toEqual([2, 2])
      expect((await failure(() => Post.search('').for(actor(2)).get())).code).toBe(
        'policy_required',
      )
    } finally {
      useSearch(undefined)
    }
  })
})

describe('the permission resource key', () => {
  test('the `permission` option names the resource; a bad key is refused', async () => {
    const { Model } = await import('@strutvane/framework/database')
    const { Searchable } = await import('../src/index.ts')
    const Article = Searchable(Model('posts'), {
      searchable: ['title'],
      index: 'articles',
      permission: 'blogArticle',
    })
    const made = provider({ filter: { op: 'false' } })
    useSearch(new SearchManager({ engine: new MemoryEngine(), permissions: made.provider }))
    try {
      expect(await Article.search('').for(actor(1)).get()).toEqual([])
      expect(made.calls.filterFor[0]).toEqual([actor(1), 'blogArticle.view', 'blogArticle'])
    } finally {
      useSearch(undefined)
    }
    for (const permission of ['Blog', 'blog.view', '', 7])
      expect(() =>
        Searchable(Model('posts'), { searchable: ['title'], permission: permission as string }),
      ).toThrow(expect.objectContaining({ code: 'invalid_options' }))
  })
})
