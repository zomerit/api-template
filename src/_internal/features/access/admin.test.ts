import { randomUUID } from 'node:crypto'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createScratchDatabase, databaseReachable } from './test-support'

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/app', () => ({
  get db() {
    return holder.db
  },
  logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
// The generated barrel pulls in every feature's handler; the handlers only need these two.
vi.mock('@/generated', async () => ({
  HttpResponse: (await import('../../http-core')).HttpResponse,
  HttpStatus: (await import('../../http-status-codes')).HttpStatus,
}))

import { invalidateAccess } from './lib/access-for'
import { parseAccess } from './lib/load-catalog'
import { reconcileDeclared } from './lib/reconcile'
import { setDeclaration } from './lib/state'
import { accessRoleMembers, accessRoles } from './schema'
import { eq } from 'drizzle-orm'
import { resolveSessionRoles } from './index'
import checkAccess from './check-access'
import createAccessRole from './create-access-role'
import deleteAccessRole from './delete-access-role'
import getAccessCatalog from './get-access-catalog'
import getAccessRoleMembers from './get-access-role-members'
import getMyAccess from './get-my-access'
import listAccessRoles from './list-access-roles'
import putAccessAccountStatements from './put-access-account-statements'
import putAccessRoleMembers from './put-access-role-members'
import putAccessRoleStatements from './put-access-role-statements'
import updateAccessRole from './update-access-role'

const declaration = parseAccess({
  resources: {
    report: { actions: ['view', 'edit'], records: true },
    invoice: { actions: ['view', 'edit', 'approve'] },
  },
  actions: { approve: { implies: ['view'] } },
  permissions: {
    'approve-invoices': { label: 'Approve invoices', grants: [{ action: 'approve', resource: 'invoice' }] },
  },
  roles: {
    user: { name: 'User', allow: [{ action: 'view', resource: 'report' }] },
    finance: { name: 'Finance', includes: ['user'], allow: [{ permission: 'approve-invoices' }] },
  },
})

// Handlers are called with the request shape the router builds; the generated request types are compile-time only.
const call = async (
  handler: (req: any) => Promise<any>,
  acc: string,
  init: { params?: object; body?: object } = {}
) => {
  const result = await handler({ user: { acc }, params: {}, body: {}, ...init })
  return result?.__httpResponse ? { status: result.status as number, body: result.body } : { status: 200, body: result }
}

describe.skipIf(!databaseReachable)('access admin API', () => {
  let db: NodePgDatabase<any>
  let scratch: Awaited<ReturnType<typeof createScratchDatabase>>
  let ADMIN: string
  let SAM: string // a plain user
  let LEE: string

  beforeAll(async () => {
    scratch = await createScratchDatabase()
    db = scratch.db
    holder.db = db
  })
  afterAll(async () => scratch?.drop())

  beforeEach(async () => {
    await scratch.pool.query('truncate access_statements, access_role_members, access_roles, accounts cascade')
    setDeclaration(declaration)
    invalidateAccess()
    await reconcileDeclared(db, declaration)
    const ids = await Promise.all(
      ['admin@x.test', 'sam@x.test', 'lee@x.test'].map(
        async (email) =>
          (
            await scratch.pool.query('insert into accounts (email, first_name) values ($1, $2) returning id', [
              email,
              email.split('@')[0],
            ])
          ).rows[0].id as string
      )
    )
    ;[ADMIN, SAM, LEE] = ids
    await resolveSessionRoles(ADMIN) // first account → admin
    await resolveSessionRoles(SAM)
    await resolveSessionRoles(LEE)
  })

  const role = async (key: string) => (await db.select().from(accessRoles).where(eq(accessRoles.key, key)))[0]
  const newRole = async (name = 'Ops') =>
    (await call(createAccessRole, ADMIN, { body: { name } })).body as { id: string; key: string }

  describe('who may call it', () => {
    it.each([
      ['list roles', () => call(listAccessRoles, SAM)],
      ['create role', () => call(createAccessRole, SAM, { body: { name: 'x' } })],
      ['check', () => call(checkAccess, SAM, { body: { accountId: SAM, action: 'view', resource: 'report' } })],
    ])('refuses a plain user: %s', async (_name, run) => {
      expect((await run()).status).toBe(403)
    })
    it('lets a user with `view` on access read but not write', async () => {
      const ops = await newRole()
      await call(putAccessRoleStatements, ADMIN, {
        params: { id: ops.id },
        body: { statements: [{ effect: 'allow', action: 'view', resource: 'access' }] },
      })
      await call(putAccessRoleMembers, ADMIN, { params: { id: ops.id }, body: { accountIds: [SAM] } })
      expect((await call(listAccessRoles, SAM)).status).toBe(200)
      expect((await call(createAccessRole, SAM, { body: { name: 'y' } })).status).toBe(403)
    })
    it('answers 404 where the app has no access model', async () => {
      setDeclaration(null)
      expect((await call(listAccessRoles, ADMIN)).status).toBe(404)
      expect((await call(getMyAccess, ADMIN)).status).toBe(404)
      expect((await call(getAccessCatalog, ADMIN)).status).toBe(404)
    })
  })

  describe('me and catalog', () => {
    it('returns the caller’s compiled access', async () => {
      const mine = (await call(getMyAccess, SAM)).body
      expect(mine.roles).toEqual(['user'])
      expect(mine.compiled.allow).toContainEqual({ action: 'view', resource: 'report' })
      expect(mine.compiled.deny).toEqual([])
      expect((await call(getMyAccess, ADMIN)).body.roles).toContain('admin')
    })
    it('returns the vocabulary', async () => {
      const catalog = (await call(getAccessCatalog, SAM)).body
      expect(catalog.resources.map((r: { key: string }) => r.key)).toEqual(
        expect.arrayContaining(['report', 'invoice', 'access'])
      )
      expect(catalog.permissions[0]).toMatchObject({ key: 'approve-invoices', label: 'Approve invoices' })
      expect(catalog.defaultRole).toBe('user')
    })
  })

  describe('roles', () => {
    it('lists declared and app roles with counts', async () => {
      await newRole('Ops')
      const { body } = await call(listAccessRoles, ADMIN)
      const keys = body.roles.map((r: { key: string }) => r.key)
      expect(keys).toEqual(expect.arrayContaining(['admin', 'user', 'finance']))
      expect(body.roles.find((r: { key: string }) => r.key === 'finance').includes).toEqual(['user'])
      expect(body.roles.find((r: { name: string }) => r.name === 'Ops').source).toBe('app')
      expect(body.roles.find((r: { key: string }) => r.key === 'admin').memberCount).toBe(1)
    })
    it('creates, renames and deletes an app role', async () => {
      const ops = await newRole()
      expect(ops.key).toMatch(/^app-/)
      const renamed = await call(updateAccessRole, ADMIN, { params: { id: ops.id }, body: { name: 'Operations' } })
      expect(renamed.body.name).toBe('Operations')
      expect((await call(deleteAccessRole, ADMIN, { params: { id: ops.id } })).status).toBe(204)
      expect(await role(ops.key)).toBeUndefined()
    })
    it('refuses to rename or delete a declared role', async () => {
      const finance = await role('finance')
      expect((await call(updateAccessRole, ADMIN, { params: { id: finance.id }, body: { name: 'x' } })).status).toBe(
        409
      )
      expect((await call(deleteAccessRole, ADMIN, { params: { id: finance.id } })).status).toBe(409)
    })
    it('404s an unknown role', async () => {
      expect((await call(updateAccessRole, ADMIN, { params: { id: randomUUID() }, body: { name: 'x' } })).status).toBe(
        404
      )
    })
  })

  describe('statements', () => {
    it('replaces an app role’s statements and takes effect at once', async () => {
      const ops = await newRole()
      await call(putAccessRoleMembers, ADMIN, { params: { id: ops.id }, body: { accountIds: [SAM] } })
      const before = await call(checkAccess, ADMIN, { body: { accountId: SAM, action: 'edit', resource: 'invoice/1' } })
      expect(before.body.decision).toBe(false)
      const put = await call(putAccessRoleStatements, ADMIN, {
        params: { id: ops.id },
        body: { statements: [{ effect: 'allow', action: 'edit', resource: 'invoice' }] },
      })
      expect(put.status).toBe(200)
      expect(put.body.statements).toEqual([{ effect: 'allow', action: 'edit', resource: 'invoice' }])
      const after = await call(checkAccess, ADMIN, { body: { accountId: SAM, action: 'edit', resource: 'invoice/1' } })
      expect(after.body).toMatchObject({ decision: true, by: { effect: 'allow', resource: 'invoice' } })
    })
    it('accepts a permission statement', async () => {
      const ops = await newRole()
      const put = await call(putAccessRoleStatements, ADMIN, {
        params: { id: ops.id },
        body: { statements: [{ effect: 'allow', permission: 'approve-invoices' }] },
      })
      expect(put.status).toBe(200)
    })
    it.each([
      ['an undeclared resource', { effect: 'allow', action: 'view', resource: 'ghost' }],
      ['an action not on the resource', { effect: 'allow', action: 'approve', resource: 'report' }],
      ['an undeclared permission', { effect: 'allow', permission: 'ghost' }],
      [
        'both a permission and a pair',
        { effect: 'allow', permission: 'approve-invoices', action: 'view', resource: 'report' },
      ],
      ['neither', { effect: 'allow' }],
    ])('rejects %s with 400', async (_name, statement) => {
      const ops = await newRole()
      expect(
        (await call(putAccessRoleStatements, ADMIN, { params: { id: ops.id }, body: { statements: [statement] } }))
          .status
      ).toBe(400)
    })
    it('refuses to change admin or a declared role', async () => {
      const body = { statements: [{ effect: 'allow', action: 'view', resource: 'report' }] }
      expect(
        (await call(putAccessRoleStatements, ADMIN, { params: { id: (await role('admin')).id }, body })).status
      ).toBe(409)
      expect(
        (await call(putAccessRoleStatements, ADMIN, { params: { id: (await role('finance')).id }, body })).status
      ).toBe(409)
    })
    it('refuses a deny on a role an admin belongs to', async () => {
      const ops = await newRole()
      await call(putAccessRoleMembers, ADMIN, { params: { id: ops.id }, body: { accountIds: [ADMIN] } })
      const put = await call(putAccessRoleStatements, ADMIN, {
        params: { id: ops.id },
        body: { statements: [{ effect: 'deny', action: 'view', resource: 'report' }] },
      })
      expect(put.status).toBe(409)
      expect(put.body).toMatch(/admin/i)
    })
  })

  describe('members', () => {
    it('adds accounts and lists them with their email', async () => {
      const finance = await role('finance')
      const put = await call(putAccessRoleMembers, ADMIN, { params: { id: finance.id }, body: { accountIds: [SAM] } })
      expect(put.body.accounts).toEqual([{ id: SAM, email: 'sam@x.test', name: 'sam' }])
      expect(put.body.includes).toEqual(['user'])
      expect((await call(getAccessRoleMembers, ADMIN, { params: { id: finance.id } })).body.accounts).toHaveLength(1)
      expect(
        (await call(checkAccess, ADMIN, { body: { accountId: SAM, action: 'approve', resource: 'invoice/3' } })).body
          .decision
      ).toBe(true)
    })
    it('removing a member takes effect at once', async () => {
      const finance = await role('finance')
      await call(putAccessRoleMembers, ADMIN, { params: { id: finance.id }, body: { accountIds: [SAM] } })
      await call(putAccessRoleMembers, ADMIN, { params: { id: finance.id }, body: { accountIds: [] } })
      expect(
        (await call(checkAccess, ADMIN, { body: { accountId: SAM, action: 'approve', resource: 'invoice/3' } })).body
          .decision
      ).toBe(false)
    })
    it('refuses to remove the last admin', async () => {
      const admin = await role('admin')
      const put = await call(putAccessRoleMembers, ADMIN, { params: { id: admin.id }, body: { accountIds: [] } })
      expect(put.status).toBe(409)
      expect(put.body).toMatch(/at least one admin/)
      // another admin makes it fine
      expect(
        (await call(putAccessRoleMembers, ADMIN, { params: { id: admin.id }, body: { accountIds: [ADMIN, SAM] } }))
          .status
      ).toBe(200)
      expect(
        (await call(putAccessRoleMembers, ADMIN, { params: { id: admin.id }, body: { accountIds: [SAM] } })).status
      ).toBe(200)
    })
    it('refuses to put an admin into a role that denies something', async () => {
      const ops = await newRole()
      await call(putAccessRoleStatements, ADMIN, {
        params: { id: ops.id },
        body: { statements: [{ effect: 'deny', action: 'edit', resource: 'invoice' }] },
      })
      expect(
        (await call(putAccessRoleMembers, ADMIN, { params: { id: ops.id }, body: { accountIds: [ADMIN] } })).status
      ).toBe(409)
      expect(
        (await call(putAccessRoleMembers, ADMIN, { params: { id: ops.id }, body: { accountIds: [SAM] } })).status
      ).toBe(200)
    })
    it('refuses to change what a declared role includes, but lets its accounts change', async () => {
      const finance = await role('finance')
      expect(
        (
          await call(putAccessRoleMembers, ADMIN, {
            params: { id: finance.id },
            body: { accountIds: [], includes: [] },
          })
        ).status
      ).toBe(409)
      expect(
        (
          await call(putAccessRoleMembers, ADMIN, {
            params: { id: finance.id },
            body: { accountIds: [SAM], includes: ['user'] },
          })
        ).status
      ).toBe(200)
    })
    it('lets an app role include another and inherit its access', async () => {
      const ops = await newRole()
      await call(putAccessRoleMembers, ADMIN, {
        params: { id: ops.id },
        body: { accountIds: [LEE], includes: ['finance'] },
      })
      expect(
        (await call(checkAccess, ADMIN, { body: { accountId: LEE, action: 'approve', resource: 'invoice/1' } })).body
          .decision
      ).toBe(true)
    })
    it('refuses an include cycle', async () => {
      const a = await newRole('A')
      const b = await newRole('B')
      expect(
        (await call(putAccessRoleMembers, ADMIN, { params: { id: a.id }, body: { accountIds: [], includes: [b.key] } }))
          .status
      ).toBe(200)
      const cycle = await call(putAccessRoleMembers, ADMIN, {
        params: { id: b.id },
        body: { accountIds: [], includes: [a.key] },
      })
      expect(cycle.status).toBe(409)
      expect(cycle.body).toMatch(/include itself/)
      const self = await call(putAccessRoleMembers, ADMIN, {
        params: { id: a.id },
        body: { accountIds: [], includes: [a.key] },
      })
      expect(self.status).toBe(409)
    })
    it('rejects an include that does not exist', async () => {
      const ops = await newRole()
      expect(
        (
          await call(putAccessRoleMembers, ADMIN, {
            params: { id: ops.id },
            body: { accountIds: [], includes: ['nope'] },
          })
        ).status
      ).toBe(400)
    })
  })

  describe('per-person statements', () => {
    it('a deny on one person beats their role and is checkable', async () => {
      const finance = await role('finance')
      await call(putAccessRoleMembers, ADMIN, { params: { id: finance.id }, body: { accountIds: [SAM] } })
      const put = await call(putAccessAccountStatements, ADMIN, {
        params: { id: SAM },
        body: { statements: [{ effect: 'deny', action: 'approve', resource: 'invoice/42' }] },
      })
      expect(put.status).toBe(200)
      expect(put.body.roles).toEqual(expect.arrayContaining(['finance', 'user']))
      const check = await call(checkAccess, ADMIN, {
        body: { accountId: SAM, action: 'approve', resource: 'invoice/42' },
      })
      expect(check.body).toMatchObject({ decision: false, by: { effect: 'deny', resource: 'invoice/42' } })
      expect(
        (await call(checkAccess, ADMIN, { body: { accountId: SAM, action: 'approve', resource: 'invoice/43' } })).body
          .decision
      ).toBe(true)
    })
    it('refuses a deny on an admin', async () => {
      const put = await call(putAccessAccountStatements, ADMIN, {
        params: { id: ADMIN },
        body: { statements: [{ effect: 'deny', action: 'view', resource: 'report' }] },
      })
      expect(put.status).toBe(409)
    })
    it('allows an allow on an admin, and 400s an undeclared resource', async () => {
      expect(
        (
          await call(putAccessAccountStatements, ADMIN, {
            params: { id: ADMIN },
            body: { statements: [{ effect: 'allow', action: 'view', resource: 'report' }] },
          })
        ).status
      ).toBe(200)
      expect(
        (
          await call(putAccessAccountStatements, ADMIN, {
            params: { id: SAM },
            body: { statements: [{ effect: 'allow', action: 'view', resource: 'ghost' }] },
          })
        ).status
      ).toBe(400)
    })
    it('refuses a plain user', async () => {
      expect(
        (
          await call(putAccessAccountStatements, SAM, {
            params: { id: SAM },
            body: { statements: [{ effect: 'allow', action: '*', resource: '*' }] },
          })
        ).status
      ).toBe(403)
    })
  })

  it('check explains an empty decision', async () => {
    expect(
      (await call(checkAccess, ADMIN, { body: { accountId: LEE, action: 'edit', resource: 'invoice' } })).body
    ).toEqual({ decision: false })
  })
  it('keeps the admin role’s members when the guardrails fire', async () => {
    const admin = await role('admin')
    await call(putAccessRoleMembers, ADMIN, { params: { id: admin.id }, body: { accountIds: [] } })
    expect(await db.select().from(accessRoleMembers).where(eq(accessRoleMembers.roleId, admin.id))).toHaveLength(1)
  })
})
