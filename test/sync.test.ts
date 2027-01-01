/**
 * Index sync through the framework's model events: saving, updating, soft-deleting, restoring and
 * force-deleting a searchable model keeps the index in step, only after the outermost commit; a
 * rolled-back write (transaction, savepoint, dry run) never changes the index, and the index
 * always ends up equal to the database.
 */
import {
  type ModelEventDispatcher,
  runWithModelEvents,
  transaction,
} from '@strutvane/framework/database'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import {
  MemoryEngine,
  runWithSearch,
  SearchManager,
  searchModelEvents,
  searchTransaction,
  TENANT_FIELD,
  useSearch,
  withoutSyncingToSearch,
} from '../src/index.ts'
import { useTestDatabase } from './support/database.ts'
import { Post } from './support/models.ts'
import { synced } from './support/sync.ts'

useTestDatabase()

let engine: MemoryEngine
let manager: SearchManager
const posts = { name: 'posts' }

beforeEach(() => {
  engine = new MemoryEngine()
  manager = new SearchManager({ engine, onSyncError: 'throw' })
  useSearch(manager)
  return () => useSearch(undefined)
})

const create = (title: string, extra: Record<string, unknown> = {}) =>
  Post.forceCreate({ title, body: `${title} body`, author_id: 1, ...extra })

/** The titles a filtered search returns (what a reader of the index would see). */
const found = async (status: string): Promise<string[]> =>
  (await Post.search('').unauthorized('test').where('status', status).get()).map((p) => p.title)

describe('saving a model', () => {
  test('create indexes exactly the declared fields, never a hidden one', async () => {
    const post = await synced(() =>
      create('Hello world', {
        api_token: 'tok_live_secret', // trufflehog:ignore
        reset_code: 'reset-123', // trufflehog:ignore
        internal_note: 'only staff',
        rating: '4.50',
        published_on: '2026-11-18',
      }),
    )
    const document = engine.document(posts, String(post.id))
    expect(document).toEqual({
      id: String(post.id),
      title: 'Hello world',
      body: 'Hello world body',
      status: 'draft',
      author_id: 1,
      views: 0,
      rating: 4.5,
      featured: false,
      published_on: Date.UTC(2026, 10, 18),
      created_at: expect.any(Number),
    })
    expect(JSON.stringify(document)).not.toMatch(/tok_live|reset-123|only staff/) // trufflehog:ignore
    expect(document).not.toHaveProperty(TENANT_FIELD)
  })

  test('update re-indexes, soft delete removes, restore brings back, forceDelete removes', async () => {
    await synced(async () => {
      const post = await create('First title')
      post.title = 'Second title'
      await post.save()
      expect(engine.document(posts, String(post.id))?.['title']).toBe('Second title')
      await post.delete()
      expect(engine.document(posts, String(post.id))).toBeUndefined()
      await post.restore()
      expect(engine.document(posts, String(post.id))?.['title']).toBe('Second title')
      await post.forceDelete()
      expect(engine.size(posts)).toBe(0)
    })
  })

  test('shouldBeSearchable keeps rows out, and removes a row that stops passing', async () => {
    await synced(async () => {
      const hidden = await create('never index me')
      expect(engine.size(posts)).toBe(0)
      hidden.title = 'now visible'
      await hidden.save()
      expect(engine.size(posts)).toBe(1)
      hidden.title = 'never index me'
      await hidden.save()
      expect(engine.size(posts)).toBe(0)
    })
  })

  test('withoutSyncingToSearch leaves the index alone', async () => {
    await synced(() => withoutSyncingToSearch(() => create('Quiet')))
    expect(engine.size(posts)).toBe(0)
  })

  test('sync "off" leaves the index alone', async () => {
    useSearch(new SearchManager({ engine, sync: 'off' }))
    await synced(() => create('Off'))
    expect(engine.size(posts)).toBe(0)
  })

  test('without a search manager, saving still works and indexes nothing', async () => {
    useSearch(undefined)
    const post = await synced(() => create('No search here'))
    expect(post.id).toBeGreaterThan(0)
    expect(engine.size(posts)).toBe(0)
  })

  test('without model events in scope, a write emits nothing and indexes nothing', async () => {
    await create('No events')
    expect(engine.size(posts)).toBe(0)
  })

  test('runWithSearch syncs writes with its own manager', async () => {
    const own = new MemoryEngine()
    useSearch(undefined)
    await runWithSearch(new SearchManager({ engine: own, onSyncError: 'throw' }), () =>
      create('Scoped'),
    )
    expect(own.size(posts)).toBe(1)
    expect(engine.size(posts)).toBe(0)
  })
})

describe('only what was committed reaches the index', () => {
  test('inside a transaction, nothing is indexed before the outermost commit', async () => {
    let sizeInside = -1
    await synced(() =>
      transaction(async () => {
        await create('In a transaction')
        await transaction(() => create('In a savepoint'))
        sizeInside = engine.size(posts)
      }),
    )
    expect(sizeInside).toBe(0)
    expect(engine.size(posts)).toBe(2)
  })

  test('a rollback after save never changes the index: the old filter finds nothing', async () => {
    const post = await synced(() => create('Draft post', { status: 'draft' }))
    // Rolled back after the update was written: the index must still say "draft".
    await expect(
      synced(() =>
        transaction(async () => {
          post.status = 'published'
          await post.save()
          throw new Error('payment failed')
        }),
      ),
    ).rejects.toThrow('payment failed')
    expect(await found('published')).toEqual([])
    expect(await found('draft')).toEqual(['Draft post'])
    expect(engine.document(posts, String(post.id))?.['status']).toBe('draft')
  })

  test('a rolled-back create never appears; a failed savepoint drops only its own writes', async () => {
    await expect(
      synced(() =>
        transaction(async () => {
          await create('Rolled back')
          throw new Error('boom')
        }),
      ),
    ).rejects.toThrow('boom')
    expect(engine.size(posts)).toBe(0)
    await synced(() =>
      searchTransaction(async () => {
        await create('Kept')
        await transaction(async () => {
          await create('Inner, rolled back')
          throw new Error('inner')
        }).catch(() => undefined)
      }),
    )
    const titles = (await Post.search('').unauthorized('test').get()).map((post) => post.title)
    expect(titles).toEqual(['Kept'])
    expect(engine.size(posts)).toBe(1)
  })

  test('a dry run (a transaction that always rolls back) never changes the index', async () => {
    const dryRun = Symbol('dry run')
    await synced(() =>
      transaction(async () => {
        await create('Preview only', { status: 'published' })
        throw dryRun
      }),
    ).catch((error: unknown) => {
      if (error !== dryRun) throw error
    })
    expect(engine.size(posts)).toBe(0)
    expect(await found('published')).toEqual([])
  })

  test('the index follows the database, not the event: a stale event re-reads the row', async () => {
    await synced(async () => {
      const post = await create('Fresh', { status: 'draft' })
      // Changed behind the model's back (no event): the next event for the key syncs the truth.
      await withoutSyncingToSearch(async () => {
        post.status = 'published'
        await post.save()
      })
      expect(engine.document(posts, String(post.id))?.['status']).toBe('draft')
      post.views = 3
      await post.save()
      expect(engine.document(posts, String(post.id))).toMatchObject({
        status: 'published',
        views: 3,
      })
    })
  })

  test('a forged "deleted" event for a live row re-syncs it instead of dropping it', async () => {
    const post = await synced(() => create('Still here'))
    const dispatcher = searchModelEvents(undefined)
    await dispatcher.dispatch(
      'post.deleted',
      { table: 'posts', model: 'Post', key: post.id, keyText: String(post.id), record: {} },
      undefined,
    )
    expect(engine.document(posts, String(post.id))?.['title']).toBe('Still here')
  })

  test('inside withoutSyncingToSearch, a transaction still commits and indexes nothing', async () => {
    await synced(() => withoutSyncingToSearch(() => transaction(() => create('Silent'))))
    expect(await Post.query().count()).toBe(1)
    expect(engine.size(posts)).toBe(0)
  })
})

describe('the dispatcher chain', () => {
  test('events go on to the dispatcher already in scope, which runs once', async () => {
    const seen: string[] = []
    const parent: ModelEventDispatcher = {
      wants: () => true,
      dispatch: async (type) => {
        seen.push(type)
      },
    }
    await runWithModelEvents(parent, () => synced(() => create('Chained')))
    expect(seen).toEqual(['post.created'])
    expect(engine.size(posts)).toBe(1)
  })

  test('a sync failure with onSyncError "throw" still hands the event on, then throws', async () => {
    const seen: string[] = []
    const parent: ModelEventDispatcher = {
      wants: () => true,
      dispatch: async (type) => {
        seen.push(type)
      },
    }
    useSearch(
      new SearchManager({ engine: () => Promise.reject(new Error('down')), onSyncError: 'throw' }),
    )
    await expect(runWithModelEvents(parent, () => synced(() => create('Down')))).rejects.toThrow(
      'down',
    )
    expect(seen).toEqual(['post.created'])
    expect(await Post.query().count()).toBe(1)
  })

  test('events for other tables are only handed on', async () => {
    const dispatcher = searchModelEvents(undefined)
    expect(dispatcher.wants('comment.created')).toBe(false)
    expect(dispatcher.wants('post.created')).toBe(true)
    await dispatcher.dispatch(
      'comment.created',
      { table: 'comments', model: 'Comment', key: 1, keyText: '1', record: {} },
      undefined,
    )
    expect(engine.size(posts)).toBe(0)
  })
})

describe('model statics and sync failures', () => {
  test('makeAllSearchable and removeAllFromSearch', async () => {
    await create('One')
    await create('never index me')
    expect(await Post.makeAllSearchable()).toEqual({ indexed: 1, skipped: 1, applicable: true })
    expect(engine.size(posts)).toBe(1)
    await Post.removeAllFromSearch()
    expect(engine.size(posts)).toBe(0)
  })

  test('an engine that cannot be created fails the save only with onSyncError "throw"', async () => {
    const error = vi.fn()
    useSearch(
      new SearchManager({
        engine: () => Promise.reject(new Error('meilisearch is not installed')),
        logger: { warn: vi.fn(), error } as never,
      }),
    )
    const saved = await synced(() => create('Saved anyway'))
    expect(saved.isPersisted()).toBe(true)
    expect(String(JSON.stringify(error.mock.calls[0]))).toContain('meilisearch is not installed')
    useSearch(
      new SearchManager({
        engine: () => Promise.reject(new Error('down')),
        onSyncError: 'throw',
      }),
    )
    await expect(synced(() => create('Throws after the commit'))).rejects.toThrow('down')
    expect(await Post.query().count()).toBe(2)
  })

  test('a searchTransaction with no search set up just commits', async () => {
    useSearch(undefined)
    await synced(() => searchTransaction(() => create('No manager')))
    expect(await Post.query().count()).toBe(1)
  })
})
