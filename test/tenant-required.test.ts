/**
 * A search on a tenant model with no active tenant, through a real Application (search#27): the
 * caller's state, never a server fault. Nobody signed in (`.for(null)`) answers 401
 * `unauthenticated`; a signed-in actor outside any team, or trusted code without
 * `runWithTenant`, answers 403 `tenant_required`, the framework's own answer for a team table.
 * Before, both were a 500 (logged as a server error), so a client or a monitor counting 5xx could
 * not tell them from a real fault.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Application, DatabaseConnectionToken, defineConfig } from '@strutvane/framework'
import type { Actor, PermissionProvider } from '@strutvane/framework/contracts'
import { PermissionProviderToken } from '@strutvane/framework/core'
import { runWithTenant } from '@strutvane/framework/database'
import { afterEach, describe, expect, test } from 'vitest'
import { SEARCH_ERRORS, SearchError } from '../src/index.ts'
import SearchServiceProvider, { CONFIG_KEY } from '../src/provider.ts'
import { TENANT_A, useTestDatabase } from './support/database.ts'
import { Project } from './support/models.ts'

const database = useTestDatabase()
const TEST_KEY = `base64:${Buffer.alloc(32, 7).toString('base64')}`
const folders: string[] = []
const apps: Application[] = []
afterEach(async () => {
  for (const app of apps.splice(0)) await app.shutdown()
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

/** Lets every actor see every row: the tenant scope is the only thing left to decide. */
const allowAll: PermissionProvider = {
  can: async () => ({ allowed: true, reason: 'allow:test' }),
  filterFor: async () => ({ op: 'and', filters: [] }),
}

const platformUser: Actor = { id: 'u-1', type: 'user', roles: ['admin'], attrs: {} }

async function bootApp(): Promise<Application> {
  const basePath = mkdtempSync(join(tmpdir(), 'sv-search-tenant-'))
  folders.push(basePath)
  const app = Application.configure({ basePath, env: { APP_ENV: 'testing', APP_KEY: TEST_KEY } })
    .withConfig({ [CONFIG_KEY]: defineConfig(() => ({ driver: 'memory' })) })
    .withProviders([SearchServiceProvider])
    .withRouting({
      api: (router) => {
        // The route from the report: whoever the request's user is (`null` when signed out).
        router.get('/projects/search', async ({ user }) => {
          const page = await Project.search('orbit')
            .for(user ?? null)
            .paginate(20, 1)
          return Response.json({ count: page.data.length })
        })
        // Trusted code that forgot runWithTenant.
        router.get('/projects/export', async () => {
          await Project.search('orbit').unauthorized('nightly export').get()
          return Response.json({ ok: true })
        })
        // The same search inside a tenant works.
        router.get('/projects/in-tenant', async ({ user }) =>
          runWithTenant(TENANT_A, async () => {
            const page = await Project.search('orbit')
              .for(user ?? null)
              .paginate(20, 1)
            return Response.json({ count: page.data.length })
          }),
        )
      },
    })
    .create()
  app.container.value(DatabaseConnectionToken, database.connection())
  app.container.value(PermissionProviderToken, allowAll)
  await app.boot()
  apps.push(app)
  return app
}

async function get(app: Application, path: string, actor: Actor | null) {
  const response = await app.handle(
    new Request(`http://localhost/api${path}`, { headers: { accept: 'application/json' } }),
    actor === null ? {} : { testing: { actor } },
  )
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

describe('a tenant-model search without a tenant is a 4xx (search#27)', () => {
  test('nobody signed in: 401 unauthenticated', async () => {
    const app = await bootApp()
    const { status, body } = await get(app, '/projects/search', null)
    expect(status).toBe(401)
    expect(body['code']).toBe('unauthenticated')
  })

  test('signed in outside any team: 403 tenant_required, with the framework title', async () => {
    const app = await bootApp()
    const { status, body } = await get(app, '/projects/search', platformUser)
    expect(status).toBe(403)
    expect(body['code']).toBe('tenant_required')
    expect(body['title']).toBe('Workspace required')
    // Nothing internal: no model, table or command in the problem.
    expect(JSON.stringify(body)).not.toMatch(/Project|runWithTenant|node strut/)
  })

  test('trusted code without runWithTenant: 403 tenant_required too', async () => {
    const app = await bootApp()
    const { status, body } = await get(app, '/projects/export', null)
    expect(status).toBe(403)
    expect(body['code']).toBe('tenant_required')
  })

  test('inside a tenant the same search answers 200', async () => {
    const app = await bootApp()
    await runWithTenant(TENANT_A, () => Project.create({ name: 'Apollo', notes: 'orbit' }))
    const { status } = await get(app, '/projects/in-tenant', platformUser)
    expect(status).toBe(200)
  })

  test('the definition and the error agree on 403, and the developer message stays server-side', () => {
    const error = new SearchError('tenant_required', { model: 'Project' })
    expect(error.status).toBe(403)
    expect(error.params).toEqual({})
    expect(error.message).toContain('runWithTenant')
    expect(SEARCH_ERRORS.find((d) => d.code === 'tenant_required')).toMatchObject({
      status: 403,
      title: 'Workspace required',
    })
  })
})
