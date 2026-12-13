/**
 * Results match the database's truth: every filter of a search is re-applied when the hits are
 * loaded, so a hit whose current database values don't match is dropped, whatever the engine
 * said. Checked two ways:
 * - an engine that ignores every filter and answers all its keys: for each operator and field
 *   type, the results equal what the database engine (pure SQL) answers;
 * - a real index gone stale (rows changed without syncing): the stale values never match.
 */
import { beforeEach, describe, expect, test } from 'vitest'
import {
  DatabaseEngine,
  type EngineQuery,
  type IndexDefinition,
  MemoryEngine,
  type SearchBuilder,
  type SearchEngine,
  SearchManager,
  useSearch,
  withoutSyncingToSearch,
} from '../src/index.ts'
import { useTestDatabase } from './support/database.ts'
import { Post } from './support/models.ts'
import { synced } from './support/sync.ts'

useTestDatabase()

const ROWS = [
  {
    title: 'Alpha',
    status: 'published',
    author_id: 1,
    views: 50,
    rating: '4.50',
    featured: true,
    published_on: '2026-11-01',
  },
  {
    title: 'Beta',
    status: 'draft',
    author_id: 2,
    views: 5,
    rating: null,
    featured: false,
    published_on: null,
  },
  {
    title: 'Gamma',
    status: 'published',
    author_id: 3,
    views: 500,
    rating: '3.00',
    featured: false,
    published_on: '2026-10-15',
  },
  {
    title: 'Delta',
    status: 'draft',
    author_id: 1,
    views: 20,
    rating: '2.25',
    featured: true,
    published_on: '2026-09-30',
  },
] as const

/** An engine that ignores filters: it answers every key it holds (a stale or wrong index). */
function filterBlind(memory: MemoryEngine): SearchEngine {
  return {
    name: 'filter-blind',
    keepsIndex: true,
    ensureIndex: (index) => memory.ensureIndex(index),
    upsert: (index, documents) => memory.upsert(index, documents),
    remove: (index, keys) => memory.remove(index, keys),
    flush: (index) => memory.flush(index),
    search: (index: IndexDefinition, query: EngineQuery) =>
      memory.search(index, { ...query, filters: [] }),
  }
}

type Narrow = (builder: SearchBuilder<Post>) => SearchBuilder<Post>

/** One case per operator and field type (eq, ne, in, gt, gte, lt, lte, null, not null). */
const CASES: readonly (readonly [string, Narrow])[] = [
  ['eq string', (b) => b.where('status', 'published')],
  ['ne string', (b) => b.whereNot('status', 'published')],
  ['eq int', (b) => b.where('author_id', 1)],
  ['ne int', (b) => b.whereNot('author_id', 1)],
  ['in int', (b) => b.whereIn('author_id', [2, 3])],
  ['in string', (b) => b.whereIn('status', ['draft'])],
  ['gt int', (b) => b.filter('views', 'gt', 20)],
  ['gte int', (b) => b.filter('views', 'gte', 20)],
  ['lt int', (b) => b.filter('views', 'lt', 20)],
  ['lte int', (b) => b.filter('views', 'lte', 20)],
  ['gt decimal', (b) => b.filter('rating', 'gt', 3)],
  ['lt decimal', (b) => b.filter('rating', 'lt', 3)],
  ['eq bool', (b) => b.where('featured', true)],
  ['ne bool', (b) => b.whereNot('featured', true)],
  ['gte date', (b) => b.filter('published_on', 'gte', '2026-10-15')],
  ['lt date', (b) => b.filter('published_on', 'lt', new Date('2026-10-15T00:00:00Z'))],
  ['eq null', (b) => b.where('rating', null)],
  ['ne null', (b) => b.whereNot('rating', null)],
  ['in with null', (b) => b.whereIn('rating', [null, 3])],
  ['two filters', (b) => b.where('status', 'published').filter('views', 'lt', 100)],
]

const titles = (posts: readonly Post[]): string[] => posts.map((post) => post.title).sort()

describe('an engine that ignores filters', () => {
  let blind: SearchManager
  let truth: SearchManager
  beforeEach(async () => {
    const memory = new MemoryEngine()
    blind = new SearchManager({ engine: filterBlind(memory), onSyncError: 'throw' })
    truth = new SearchManager({ engine: new DatabaseEngine() })
    useSearch(blind)
    await synced(async () => {
      for (const row of ROWS) await Post.forceCreate({ ...row })
    })
    return () => useSearch(undefined)
  })

  test.each(CASES)('%s: hits that do not match the database are dropped', async (_name, narrow) => {
    useSearch(blind)
    const fromBlind = titles(await narrow(Post.search('').unauthorized('test')).get())
    useSearch(truth)
    const fromSql = titles(await narrow(Post.search('').unauthorized('test')).get())
    expect(fromBlind).toEqual(fromSql)
    expect(fromBlind.length).toBeLessThan(ROWS.length)
  })
})

describe('a stale index', () => {
  let engine: MemoryEngine
  beforeEach(() => {
    engine = new MemoryEngine()
    useSearch(new SearchManager({ engine, onSyncError: 'throw' }))
    return () => useSearch(undefined)
  })

  /** Index a row, then change it in the database only (the index keeps the old values). */
  async function staleRow(before: Record<string, unknown>, after: Record<string, unknown>) {
    const post = await synced(() => Post.forceCreate({ title: 'Stale', author_id: 1, ...before }))
    await withoutSyncingToSearch(async () => {
      Object.assign(post, after)
      await post.save()
    })
    return post
  }

  test.each([
    [
      'eq',
      { status: 'published' },
      { status: 'draft' },
      (b: SearchBuilder<Post>) => b.where('status', 'published'),
    ],
    [
      'ne',
      { status: 'published' },
      { status: 'draft' },
      (b: SearchBuilder<Post>) => b.whereNot('status', 'draft'),
    ],
    [
      'in',
      { author_id: 1 },
      { author_id: 2 },
      (b: SearchBuilder<Post>) => b.whereIn('author_id', [1, 3]),
    ],
    ['gt', { views: 50 }, { views: 5 }, (b: SearchBuilder<Post>) => b.filter('views', 'gt', 10)],
    ['lt', { views: 5 }, { views: 50 }, (b: SearchBuilder<Post>) => b.filter('views', 'lt', 10)],
    [
      'null',
      { rating: null },
      { rating: '4.50' },
      (b: SearchBuilder<Post>) => b.where('rating', null),
    ],
    [
      'not null',
      { rating: '4.50' },
      { rating: null },
      (b: SearchBuilder<Post>) => b.whereNot('rating', null),
    ],
  ] as const)('%s: the stale value never matches', async (_name, before, after, narrow) => {
    const post = await staleRow(before, after)
    // The index still holds the old value…
    expect(engine.size({ name: 'posts' })).toBe(1)
    expect(engine.document({ name: 'posts' }, String(post.id))).toBeDefined()
    // …but the search answers from the database's truth.
    expect(await narrow(Post.search('').unauthorized('test')).get()).toEqual([])
    expect(await narrow(Post.search('').unauthorized('test')).keys()).toEqual([])
  })
})
