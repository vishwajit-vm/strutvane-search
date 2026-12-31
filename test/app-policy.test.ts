/**
 * `.for(user)` in a real Application follows the model's policy the way the CRUD API does
 * (acceptance A-09, search#13): when the app has a policy for the model (`app/policies/<model>
 * .policy.ts`, or one registered with the PolicyRegistry), that policy decides alone, and the
 * PermissionProvider's role map is not asked. Before the fix, `.for(user)` asked only the
 * provider, so a team owner the policy allows got no results, while the CRUD list showed rows.
 *
 * Checked here, on the database engine (SQL) inside a booted app:
 * - a discovered policy file lets its users search, although the provider grants nothing;
 * - `viewAny` must allow (as for a list), `viewScope` runs in the SQL that loads the hits, and
 *   `view` re-checks every hit; `before()` decides first; `readableFields()` limits matching;
 * - an extra policy (`.for(user, policy)`, the `policy` option) is checked on top;
 * - a model without an app policy still follows the provider (unchanged);
 * - a `viewScope()` that answers something else fails closed with `invalid_policy`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  Application,
  DatabaseConnectionToken,
  defineConfig,
  type Policy,
  PolicyRegistryToken,
} from '@strutvane/framework'
import type { Actor, PermissionProvider, QueryFilter } from '@strutvane/framework/contracts'
import { PermissionProviderToken } from '@strutvane/framework/core'
import { runWithTenant } from '@strutvane/framework/database'
import { afterEach, describe, expect, test } from 'vitest'
import { isSearchError } from '../src/index.ts'
import SearchServiceProvider, { CONFIG_KEY } from '../src/provider.ts'
import { TENANT_A, TENANT_B, useTestDatabase } from './support/database.ts'
import { Note, Project } from './support/models.ts'

const database = useTestDatabase()

/** A fixed 32-byte test key (never a real one). */
const TEST_KEY = `base64:${Buffer.alloc(32, 7).toString('base64')}`
const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

/** A user as the auth package resolves it: authors 1–3 write the notes below. */
const user = (authorId: number): Actor => ({
  id: `user-${authorId}`,
  type: 'user',
  roles: ['owner'],
  attrs: { authorId },
})

/** Authors 1–3 own these rows: author 1 has 3, author 2 has 2, author 3 has 1. */
const AUTHORS = [1, 1, 1, 2, 2, 3] as const

/** A provider whose role map grants nothing (auth without a grant for `note.view`). */
const grantsNothing = (calls: unknown[][] = []): PermissionProvider => ({
  can: async () => ({ allowed: false, reason: 'default-deny:no-policy' }),
  filterFor: async (...args): Promise<QueryFilter> => {
    calls.push(args)
    return { op: 'false' }
  },
})

/** The policy file `make:policy` would write, as plain JavaScript (discovered from disk). */
const NOTE_POLICY = `
const authorOf = (user) => (user === null ? undefined : user.attrs?.authorId)
export default class NotePolicy {
  viewAny(user) { return authorOf(user) !== undefined }
  view(user, note) { return authorOf(user) !== undefined && note.author_id === authorOf(user) }
  viewScope(user) {
    const author = authorOf(user)
    return author === undefined ? false : [{ column: 'author_id', equals: author }]
  }
}
`

/**
 * A booted app on this file's SQLite database, the database engine, a provider that grants
 * nothing, and (optionally) `app/policies/note.policy.mjs`.
 */
async function bootApp(
  options: { readonly policyFile?: string; readonly provider?: PermissionProvider | null } = {},
): Promise<Application> {
  const basePath = mkdtempSync(join(tmpdir(), 'sv-search-policy-'))
  folders.push(basePath)
  if (options.policyFile !== undefined) {
    mkdirSync(join(basePath, 'app', 'policies'), { recursive: true })
    writeFileSync(join(basePath, 'app', 'policies', 'note.policy.mjs'), options.policyFile)
  }
  const app = Application.configure({ basePath, env: { APP_ENV: 'testing', APP_KEY: TEST_KEY } })
    .withConfig({ [CONFIG_KEY]: defineConfig(() => ({ driver: 'database' })) })
    .withProviders([SearchServiceProvider])
    .create()
  app.container.value(DatabaseConnectionToken, database.connection())
  const provider = options.provider === undefined ? grantsNothing() : options.provider
  if (provider !== null) app.container.value(PermissionProviderToken, provider)
  await app.boot()
  await app.run(async () => {
    for (const [index, author] of AUTHORS.entries())
      await Note.forceCreate({
        title: `Note ${index}`,
        body: index === 0 ? 'secret launch plan' : 'plain words',
        author_id: author,
        views: index * 10,
      })
  })
  return app
}

/** Run `work` inside the app, then shut it down. */
async function inside<T>(app: Application, work: () => Promise<T>): Promise<T> {
  try {
    return await app.run(work)
  } finally {
    await app.shutdown()
  }
}

/**
 * The team a user acts in, as the framework's `currentTeam()` reads it (`tenantId`; repeated here
 * because the dev framework 0.5.4 predates that export).
 */
function currentTeam(who: unknown): string | undefined {
  const team: unknown =
    typeof who === 'object' && who !== null ? Reflect.get(who, 'tenantId') : undefined
  return typeof team === 'string' && team !== '' ? team : undefined
}

/** Register `policy` for Note in the app's PolicyRegistry (Laravel's `Gate::policy()`). */
function register(app: Application, policy: Policy<Note>): void {
  app.make(PolicyRegistryToken).register(Note, policy)
}

describe("the app's policy for the model decides, as in the CRUD API", () => {
  test('a discovered policy file lets its users search, although the provider grants nothing', async () => {
    const calls: unknown[][] = []
    const app = await bootApp({ policyFile: NOTE_POLICY, provider: grantsNothing(calls) })
    await inside(app, async () => {
      const mine = await Note.search('').for(user(1)).orderBy('views').get()
      expect(mine.map((note) => note.views)).toEqual([0, 10, 20])
      const page = await Note.search('plain').for(user(2)).paginate(10, 1)
      expect(page.data.map((note) => note.author_id)).toEqual([2, 2])
      expect(page.total).toBe(2)
      // The role map is not asked for a model with its own policy (the policy decides alone).
      expect(calls).toEqual([])
    })
  })

  test('a team owner finds the team rows under the policy make:policy writes for teams apps', async () => {
    const app = await bootApp()
    // The shape of make:policy's team template: list and view rows of the current team.
    const inTeam = (who: unknown, row: Project): boolean => {
      const team = currentTeam(who)
      return team !== undefined && Reflect.get(row, 'tenant_id') === team
    }
    app.make(PolicyRegistryToken).register(Project, {
      viewAny: (who) => currentTeam(who) !== undefined,
      view: inTeam,
      viewScope: (who) => {
        const team = currentTeam(who)
        return team === undefined ? false : [{ column: 'tenant_id', equals: team }]
      },
    })
    await inside(app, async () => {
      await runWithTenant(TENANT_A, () => Project.create({ name: 'Arch street order' }))
      await runWithTenant(TENANT_A, () => Project.create({ name: 'Archive order' }))
      await runWithTenant(TENANT_B, () => Project.create({ name: 'Arch of the other team' }))
      const owner = { ...user(1), roles: ['owner'], tenantId: TENANT_A }
      const page = await runWithTenant(TENANT_A, () =>
        Project.search('arch').for(owner).paginate(10, 1),
      )
      expect(page.data.map((project) => project.name).sort()).toEqual([
        'Arch street order',
        'Archive order',
      ])
      expect(page.total).toBe(2)
    })
  })

  test('viewAny must allow: a policy that refuses listing returns nothing', async () => {
    const app = await bootApp()
    register(app, { viewAny: () => false, view: () => true, viewScope: () => true })
    await inside(app, async () => {
      expect(await Note.search('').for(user(1)).get()).toEqual([])
      expect(await Note.search('').for(user(1)).paginate()).toMatchObject({ total: 0 })
    })
  })

  test('viewScope runs in the SQL that loads the hits', async () => {
    const app = await bootApp()
    register(app, {
      viewAny: () => true,
      // view allows more than viewScope: only the SQL can have removed author 2's and 3's rows.
      view: () => true,
      viewScope: () => [{ anyOf: [{ column: 'author_id', equals: 1 }] }],
    })
    await inside(app, async () => {
      const seen = await Note.search('').for(user(3)).get()
      expect(seen.map((note) => note.author_id)).toEqual([1, 1, 1])
    })
  })

  test('view re-checks every hit, even when viewScope allows every row', async () => {
    const strict = await bootApp()
    register(strict, {
      viewAny: () => true,
      view: (_user, note) => note.views >= 20,
      viewScope: () => true,
    })
    await inside(strict, async () => {
      const seen = await Note.search('').for(user(3)).orderBy('views').get()
      expect(seen.map((note) => note.views)).toEqual([20, 30, 40, 50])
    })
  })

  test('before() returning true allows every row', async () => {
    const admin = await bootApp()
    register(admin, { before: () => true })
    await inside(admin, async () => {
      expect(await Note.search('').for(user(1)).get()).toHaveLength(AUTHORS.length)
    })
  })

  test('before() returning false allows nothing, whatever the other methods say', async () => {
    const nobody = await bootApp()
    register(nobody, {
      before: () => false,
      viewAny: () => true,
      view: () => true,
      viewScope: () => true,
    })
    await inside(nobody, async () => {
      expect(await Note.search('').for(user(1)).get()).toEqual([])
    })
  })

  test('readableFields() limits what the text matches', async () => {
    const app = await bootApp()
    register(app, {
      viewAny: () => true,
      view: () => true,
      viewScope: () => true,
      readableFields: () => ['id', 'title', 'author_id'],
    })
    await inside(app, async () => {
      // "secret" appears only in body, which this user may not read.
      expect(await Note.search('secret').for(user(1)).get()).toEqual([])
      expect(await Note.search('note').for(user(1)).get()).toHaveLength(AUTHORS.length)
    })
  })

  test('an extra policy is checked on top of the app policy', async () => {
    const app = await bootApp({ policyFile: NOTE_POLICY })
    await inside(app, async () => {
      const onlyEven = { view: (_user: unknown, note: Note) => note.views % 20 === 0 }
      const seen = await Note.search('').for(user(1), onlyEven).orderBy('views').get()
      expect(seen.map((note) => note.views)).toEqual([0, 20])
    })
  })

  test('the user reaches the policy as it is (ctx.user), without an actor shape', async () => {
    const app = await bootApp({ provider: null })
    register(app, {
      viewAny: (who) => who !== null,
      view: (who, note) => who !== null && note.author_id === Reflect.get(who, 'authorId'),
      viewScope: (who) =>
        who === null ? false : [{ column: 'author_id', equals: Reflect.get(who, 'authorId') }],
    })
    await inside(app, async () => {
      const seen = await Note.search('')
        .for({ id: 3, authorId: 3 } as never)
        .get()
      expect(seen.map((note) => note.author_id)).toEqual([3])
    })
  })

  test('a model without an app policy still follows the provider', async () => {
    const app = await bootApp()
    await inside(app, async () => {
      expect(await Note.search('').for(user(1)).get()).toEqual([])
    })
  })

  test('constraints: null matches a missing value, an empty anyOf matches nothing', async () => {
    const app = await bootApp()
    register(app, {
      viewAny: () => true,
      view: () => true,
      viewScope: () => [{ column: 'published_on', equals: null }],
    })
    await inside(app, async () => {
      expect(await Note.search('').for(user(1)).get()).toHaveLength(AUTHORS.length)
      register(app, { viewAny: () => true, view: () => true, viewScope: () => [{ anyOf: [] }] })
      expect(await Note.search('').for(user(1)).get()).toEqual([])
      register(app, { viewAny: () => true, view: () => true, viewScope: () => false })
      expect(await Note.search('').for(user(1)).get()).toEqual([])
    })
  })

  test.each([
    ['viewScope() is not a list', { viewScope: () => 'yes' as never }],
    [
      'a constraint value is an object',
      { viewScope: () => [{ column: 'views', equals: {} }] as never },
    ],
    ['readableFields() is not a list of names', { readableFields: () => 'title' as never }],
  ] as const)('%s: invalid_policy', async (_case, methods) => {
    const app = await bootApp()
    register(app, { viewAny: () => true, view: () => true, ...methods })
    await inside(app, async () => {
      const error = await Note.search('')
        .for(user(1))
        .get()
        .then(
          () => undefined,
          (caught: unknown) => caught,
        )
      expect(isSearchError(error) ? error.code : error).toBe('invalid_policy')
    })
  })

  test('a user that is not an object is refused before anything runs', async () => {
    const app = await bootApp()
    register(app, { viewAny: () => true, view: () => true, viewScope: () => true })
    await inside(app, async () => {
      const error = await Note.search('')
        .for('user-1' as never)
        .get()
        .then(
          () => undefined,
          (caught: unknown) => caught,
        )
      expect(isSearchError(error) ? error.code : error).toBe('invalid_actor')
    })
  })

  test('a viewScope() that answers something else fails closed with invalid_policy', async () => {
    const app = await bootApp()
    register(app, {
      viewAny: () => true,
      view: () => true,
      viewScope: () => [{ column: 'author_id', is: 1 }] as never,
    })
    await inside(app, async () => {
      const error = await Note.search('')
        .for(user(1))
        .get()
        .then(
          () => undefined,
          (caught: unknown) => caught,
        )
      expect(isSearchError(error) ? error.code : error).toBe('invalid_policy')
    })
  })
})
