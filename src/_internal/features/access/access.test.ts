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
const reachable = databaseReachable

import { accessFor, invalidateAccess } from './lib/access-for'
import { parseAccess } from './lib/load-catalog'
import { reconcileDeclared } from './lib/reconcile'
import { setDeclaration } from './lib/state'
import { accessRoleMembers, accessRoles, accessStatements } from './schema'
import { allowedIds, can, canAccount, resolveSessionRoles } from './index'
import { and, eq } from 'drizzle-orm'
import { decide } from './lib/evaluate'

const declaration = parseAccess({
  resources: {
    report: { actions: ['view', 'edit', 'delete'], records: true },
    invoice: { actions: ['view', 'edit', 'approve'] },
  },
  actions: { approve: { implies: ['view'] } },
  permissions: {
    'approve-invoices': { label: 'Approve invoices', grants: [{ action: 'approve', resource: 'invoice' }] },
  },
  roles: {
    user: { name: 'User', allow: [{ action: 'view', resource: 'report' }] },
    finance: { name: 'Finance', includes: ['user'], allow: [{ permission: 'approve-invoices' }] },
    contractor: { name: 'Contractor', deny: [{ action: 'view', resource: 'invoice' }] },
  },
  defaultRole: 'user',
})

describe.skipIf(!reachable)('access plugin (database)', () => {
  let db: NodePgDatabase<any>
  const A = randomUUID()
  const B = randomUUID()
  const C = randomUUID()

  let scratch: Awaited<ReturnType<typeof createScratchDatabase>>
  let pool: { query(sql: string): Promise<unknown> }

  beforeAll(async () => {
    scratch = await createScratchDatabase()
    pool = scratch.pool
    db = scratch.db
    holder.db = db
  })

  afterAll(async () => {
    await scratch?.drop()
  })

  beforeEach(async () => {
    await pool.query('truncate access_statements, access_role_members, access_roles cascade')
    setDeclaration(declaration)
    invalidateAccess()
    await reconcileDeclared(db, declaration)
  })

  const roleId = async (key: string) => (await db.select().from(accessRoles).where(eq(accessRoles.key, key)))[0]?.id
  const join_ = async (key: string, accountId: string) =>
    db.insert(accessRoleMembers).values({ roleId: (await roleId(key))!, memberType: 'account', memberId: accountId })

  describe('reconcile', () => {
    it('creates the declared roles and statements', async () => {
      expect((await db.select().from(accessRoles)).map((r) => r.key).sort()).toEqual([
        'admin',
        'contractor',
        'finance',
        'user',
      ])
      expect(await db.select().from(accessStatements)).toHaveLength(3)
    })
    it('is idempotent', async () => {
      const before = (await db.select().from(accessRoles)).map((r) => r.id).sort()
      await reconcileDeclared(db, declaration)
      await reconcileDeclared(db, declaration)
      expect((await db.select().from(accessRoles)).map((r) => r.id).sort()).toEqual(before)
      expect(await db.select().from(accessStatements)).toHaveLength(3)
      expect(await db.select().from(accessRoleMembers)).toHaveLength(1) // finance ⊂ user
    })
    it('keeps the id when a role is renamed', async () => {
      const id = await roleId('finance')
      await reconcileDeclared(
        db,
        parseAccess({
          ...rawOf(declaration),
          roles: { ...rawOf(declaration).roles, finance: { ...declaration.roles.finance, name: 'Money' } },
        })
      )
      expect(await roleId('finance')).toBe(id)
      expect((await db.select().from(accessRoles).where(eq(accessRoles.key, 'finance')))[0].name).toBe('Money')
    })
    it('deletes a removed role without members', async () => {
      const raw = rawOf(declaration)
      delete raw.roles.contractor
      await reconcileDeclared(db, parseAccess(raw))
      expect(await roleId('contractor')).toBeUndefined()
      expect(await db.select().from(accessStatements).where(eq(accessStatements.action, 'view'))).toHaveLength(1)
    })
    it('keeps a removed role that has members, as an app role with its statements', async () => {
      await join_('contractor', A)
      const raw = rawOf(declaration)
      delete raw.roles.contractor
      await reconcileDeclared(db, parseAccess(raw))
      const [role] = await db.select().from(accessRoles).where(eq(accessRoles.key, 'contractor'))
      expect(role.source).toBe('app')
      const kept = await db.select().from(accessStatements).where(eq(accessStatements.subjectId, role.id))
      expect(kept).toHaveLength(1)
      expect(kept[0].source).toBe('app')
      expect(await db.select().from(accessRoleMembers).where(eq(accessRoleMembers.memberId, A))).toHaveLength(1)
    })
    it('never touches app rows or account memberships', async () => {
      const [appRole] = await db
        .insert(accessRoles)
        .values({ key: `app-${randomUUID()}`, name: 'Mine', source: 'app' })
        .returning()
      await db
        .insert(accessStatements)
        .values({
          subjectType: 'role',
          subjectId: appRole.id,
          effect: 'allow',
          action: 'view',
          resource: 'invoice',
          source: 'app',
        })
      await db
        .insert(accessRoleMembers)
        .values({ roleId: appRole.id, memberType: 'role', memberId: (await roleId('user'))! })
      await join_('finance', A)
      await reconcileDeclared(db, declaration)
      expect(await db.select().from(accessRoles).where(eq(accessRoles.id, appRole.id))).toHaveLength(1)
      expect(await db.select().from(accessStatements).where(eq(accessStatements.source, 'app'))).toHaveLength(1)
      expect(await db.select().from(accessRoleMembers).where(eq(accessRoleMembers.memberType, 'account'))).toHaveLength(
        1
      )
      expect(await db.select().from(accessRoleMembers).where(eq(accessRoleMembers.roleId, appRole.id))).toHaveLength(1)
    })
  })

  describe('decisions', () => {
    it('denies an account with no memberships anything beyond user', async () => {
      expect(await canAccount(A, 'view', 'report/1')).toBe(true) // user allows view report
      expect(await canAccount(A, 'edit', 'report/1')).toBe(false)
      expect(await canAccount(A, 'approve', 'invoice/1')).toBe(false)
    })
    it('denies an unknown account and no account', async () => {
      expect(await canAccount(null, 'view', 'report')).toBe(false)
    })
    it('lets admin do everything', async () => {
      await join_('admin', A)
      invalidateAccess()
      expect(await canAccount(A, 'delete', 'report/1')).toBe(true)
      expect(await canAccount(A, 'anything', 'whatever')).toBe(true)
    })
    it('grants a permission through a role and inherits an included role', async () => {
      await join_('finance', A)
      expect(await canAccount(A, 'approve', 'invoice/1')).toBe(true)
      expect(await canAccount(A, 'view', 'report/1')).toBe(true) // via user
      expect(await canAccount(A, 'edit', 'invoice/1')).toBe(false)
    })
    it('lets a deny on the account beat its role’s allow', async () => {
      await join_('finance', A)
      await db
        .insert(accessStatements)
        .values({
          subjectType: 'account',
          subjectId: A,
          effect: 'deny',
          action: 'approve',
          resource: 'invoice/9',
          source: 'app',
        })
      invalidateAccess()
      expect(await canAccount(A, 'approve', 'invoice/9')).toBe(false)
      expect(await canAccount(A, 'approve', 'invoice/10')).toBe(true)
    })
    it('lets one role’s deny beat another role’s allow', async () => {
      await join_('finance', A)
      await join_('contractor', A)
      invalidateAccess()
      expect(await canAccount(A, 'approve', 'invoice/1')).toBe(false) // deny view invoice flows up to approve
    })
    it('serves from cache for 30 s and drops it on invalidate', async () => {
      expect(await canAccount(A, 'approve', 'invoice/1')).toBe(false)
      await join_('finance', A)
      expect(await canAccount(A, 'approve', 'invoice/1')).toBe(false) // cached
      invalidateAccess(A)
      expect(await canAccount(A, 'approve', 'invoice/1')).toBe(true)
    })
    it('reads the request’s account in can() and allowedIds()', async () => {
      const req = { user: { acc: A } }
      expect(await can(req, 'view', 'report/5')).toBe(true)
      expect(await allowedIds(req, 'view', 'report')).toBe('all')
      expect(await allowedIds({}, 'view', 'report')).toBe('none')
      await db
        .insert(accessStatements)
        .values({
          subjectType: 'account',
          subjectId: A,
          effect: 'deny',
          action: 'view',
          resource: 'report/5',
          source: 'app',
        })
      invalidateAccess(A)
      expect(await allowedIds(req, 'view', 'report')).toEqual({ allExcept: ['5'] })
    })
    it('follows includes no deeper than five levels', async () => {
      const ids: string[] = []
      for (let i = 0; i < 8; i++) {
        const [r] = await db
          .insert(accessRoles)
          .values({ key: `app-chain-${i}`, name: `c${i}`, source: 'app' })
          .returning()
        ids.push(r.id)
      }
      for (let i = 0; i < 7; i++)
        await db.insert(accessRoleMembers).values({ roleId: ids[i + 1], memberType: 'role', memberId: ids[i] })
      await db.insert(accessRoleMembers).values({ roleId: ids[0], memberType: 'account', memberId: B })
      await db
        .insert(accessStatements)
        .values({
          subjectType: 'role',
          subjectId: ids[7],
          effect: 'allow',
          action: 'edit',
          resource: 'invoice',
          source: 'app',
        })
      invalidateAccess()
      expect(await canAccount(B, 'edit', 'invoice')).toBe(false)
    })
  })

  describe('first sign-in', () => {
    it('makes the first account admin and later ones plain users', async () => {
      expect(await resolveSessionRoles(A)).toContain('admin')
      expect(await resolveSessionRoles(B)).not.toContain('admin')
      expect(await resolveSessionRoles(B)).toContain('user')
      expect(await resolveSessionRoles(A)).toContain('admin') // stable on the next sign-in
    })
    it('never makes two simultaneous first accounts both admin', async () => {
      const results = await Promise.all([A, B, C].map((id) => resolveSessionRoles(id)))
      expect(results.filter((roles) => roles.includes('admin'))).toHaveLength(1)
    })
    it('places a later account in a non-user defaultRole', async () => {
      const withDefault = parseAccess({ ...rawOf(declaration), defaultRole: 'contractor' })
      setDeclaration(withDefault)
      await resolveSessionRoles(A)
      expect(await resolveSessionRoles(B)).toEqual(expect.arrayContaining(['contractor', 'user']))
    })
    it('is inert without a declaration', async () => {
      setDeclaration(null)
      expect(await resolveSessionRoles(A)).toEqual([])
      expect(await canAccount(A, 'view', 'report')).toBe(false)
    })
  })

  it('accessFor returns role keys sorted', async () => {
    await join_('finance', A)
    expect((await accessFor(db, A)).roles).toEqual(['finance', 'user'])
    expect(decide((await accessFor(db, A)).compiled, 'approve', 'invoice')).toBe(true)
    void and
  })
})

/** A mutable raw copy of a declaration, for building variants. */
function rawOf(d: typeof declaration): any {
  return structuredClone({
    actions: d.actions,
    resources: d.resources,
    permissions: d.permissions,
    roles: d.roles,
    defaultRole: d.defaultRole,
  })
}
