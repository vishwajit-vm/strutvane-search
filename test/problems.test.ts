/**
 * A SearchError that reaches a response, in a real Application: the framework answers with the
 * search code and its status (400 for the client's mistake, 403 for a missing tenant, 503 for an
 * engine outage, 500 for a server mistake) instead of a generic 500, and a 5xx problem never shows the developer message
 * (model names, options, commands).
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Application, DatabaseConnectionToken, defineConfig } from '@strutvane/framework'
import { StrutvaneError } from '@strutvane/framework/core'
import { afterEach, describe, expect, test } from 'vitest'
import { SEARCH_ERRORS, SearchError, type SearchErrorCode } from '../src/index.ts'
import SearchServiceProvider, { CONFIG_KEY } from '../src/provider.ts'
import { useTestDatabase } from './support/database.ts'
import { Post } from './support/models.ts'

const database = useTestDatabase()

/** A fixed 32-byte test key (never a real one). */
const TEST_KEY = `base64:${Buffer.alloc(32, 7).toString('base64')}`
const folders: string[] = []
const apps: Application[] = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.shutdown()
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

/** An app with search installed and API routes that fail the way a real controller would. */
async function bootApp(): Promise<Application> {
  const basePath = mkdtempSync(join(tmpdir(), 'sv-search-problems-'))
  folders.push(basePath)
  const app = Application.configure({ basePath, env: { APP_ENV: 'testing', APP_KEY: TEST_KEY } })
    .withConfig({ [CONFIG_KEY]: defineConfig(() => ({ driver: 'memory' })) })
    .withProviders([SearchServiceProvider])
    .withRouting({
      api: (router) => {
        // A real search with a filter on a column that is not filterable.
        router.get('/posts/search', async () => {
          await Post.search('hello').unauthorized('test').where('body', 'x').get()
          return Response.json({ ok: true })
        })
        // A real search with an invalid page.
        router.get('/posts/page', async () => {
          await Post.search('hello').unauthorized('test').paginate(20, 0)
          return Response.json({ ok: true })
        })
        router.get('/thrown/{code}', ({ params }) => {
          throw new SearchError(params['code'] as SearchErrorCode, {
            model: 'SecretModel',
            field: 'internal_column',
            detail: 'engine said: password=hunter2',
            engine: 'meilisearch',
            action: 'search',
          })
        })
      },
    })
    .create()
  app.container.value(DatabaseConnectionToken, database.connection())
  await app.boot()
  apps.push(app)
  return app
}

async function problem(
  app: Application,
  path: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await app.handle(
    new Request(`http://localhost/api${path}`, { headers: { accept: 'application/json' } }),
  )
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

describe('SearchError is a framework error', () => {
  test('keeps its code, status and developer message', () => {
    const error = new SearchError('not_filterable', { field: 'body', model: 'Post' })
    expect(error).toBeInstanceOf(StrutvaneError)
    expect(error).toBeInstanceOf(SearchError)
    expect(error.name).toBe('SearchError')
    expect(error.code).toBe('not_filterable')
    expect(error.status).toBe(400)
    expect(error.message).toContain('Add it to `filterable`')
    expect(error.message).toContain('Post')
    // Only the client's own field reaches the problem's parameters.
    expect(error.params).toEqual({ field: 'body' })
  })

  test('a 5xx code gives the client no parameters at all', () => {
    const error = new SearchError('engine_failed', {
      engine: 'meilisearch',
      action: 'search',
      detail: 'reply text',
    })
    expect(error.status).toBe(503)
    expect(error.params).toEqual({})
    expect(error.message).toContain('reply text')
  })

  test('the cause is kept', () => {
    const cause = new Error('socket closed')
    expect(new SearchError('engine_failed', {}, { cause }).cause).toBe(cause)
  })

  test('every code has one definition with its status', () => {
    const codes = SEARCH_ERRORS.map((definition) => definition.code)
    expect(new Set(codes).size).toBe(codes.length)
    for (const definition of SEARCH_ERRORS) {
      expect(new SearchError(definition.code as SearchErrorCode).status).toBe(definition.status)
      expect(definition.owner).toBe('@strutvane/search')
    }
  })
})

describe('a SearchError in a route answers with its own problem', () => {
  test('a filter on a column that is not filterable is a 400 naming the field', async () => {
    const app = await bootApp()
    const { status, body } = await problem(app, '/posts/search')
    expect(status).toBe(400)
    expect(body['code']).toBe('not_filterable')
    expect(body['title']).toBe('Field can not be filtered')
    expect(body['detail']).toBe('"body" can not be used as a search filter.')
    // The developer's hint stays server-side.
    expect(JSON.stringify(body)).not.toContain('filterable`')
  })

  test('an invalid page is a 400', async () => {
    const app = await bootApp()
    const { status, body } = await problem(app, '/posts/page')
    expect(status).toBe(400)
    expect(body['code']).toBe('invalid_page')
    expect(String(body['detail'])).toContain('Invalid pagination')
  })

  test('an engine outage is a 503, with nothing from the engine in it', async () => {
    const app = await bootApp()
    const { status, body } = await problem(app, '/thrown/engine_failed')
    expect(status).toBe(503)
    expect(body['code']).toBe('engine_failed')
    expect(body['title']).toBe('Search is temporarily unavailable')
    expect(body['detail']).toBeUndefined()
    expect(JSON.stringify(body)).not.toMatch(/meilisearch|hunter2|SecretModel/)
  })

  test("a missing tenant is the caller's state: 403 with the framework title (search#27)", async () => {
    const app = await bootApp()
    const { status, body } = await problem(app, '/thrown/tenant_required')
    expect(status).toBe(403)
    expect(body['code']).toBe('tenant_required')
    // The framework already defines tenant_required; an existing definition wins.
    expect(body['title']).toBe('Workspace required')
    expect(JSON.stringify(body)).not.toMatch(/SecretModel|internal_column|hunter2|node strut/)
  })

  test.each([
    'authorization_required',
    'policy_required',
    'invalid_policy',
    'secret_in_document',
    'not_configured',
  ] as const)('a server mistake (%s) is a 500 that names nothing internal', async (code) => {
    const app = await bootApp()
    const { status, body } = await problem(app, `/thrown/${code}`)
    expect(status).toBe(500)
    expect(body['code']).toBe(code)
    // Every server-side code gets the search title, no detail.
    expect(body['title']).toBe('Search is not available')
    expect(body['detail']).toBeUndefined()
    expect(JSON.stringify(body)).not.toMatch(/SecretModel|internal_column|hunter2|node strut/)
  })

  test('a client-side code never echoes a parameter it was not meant to', async () => {
    const app = await bootApp()
    const { status, body } = await problem(app, '/thrown/not_sortable')
    expect(status).toBe(400)
    expect(body['detail']).toBe('"internal_column" can not be used to sort search results.')
    expect(JSON.stringify(body)).not.toMatch(/SecretModel|hunter2/)
  })
})
