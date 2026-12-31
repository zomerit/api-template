import { randomUUID } from 'node:crypto'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createScratchDatabase, databaseReachable } from './test-support'

const holder = vi.hoisted(() => ({
  db: null as unknown,
  pool: { invite: vi.fn(), remove: vi.fn(), disable: vi.fn(), enable: vi.fn(), deleteUser: vi.fn() },
}))
vi.mock('@/app', () => ({
  get db() {
    return holder.db
  },
  logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
}))
vi.mock('@/generated', async () => ({
  HttpResponse: (await import('../../http-core')).HttpResponse,
  HttpStatus: (await import('../../http-status-codes')).HttpStatus,
}))
vi.mock('./lib/user-pool', () => ({ userPool: holder.pool }))

import { invalidateAccess } from './lib/access-for'
import { parseAccess } from './lib/load-catalog'
import { reconcileDeclared } from './lib/reconcile'
import { setDeclaration } from './lib/state'
import { canAccount, resolveSessionRoles } from './index'
import { AccountSuspendedError } from './errors'
import createAccessInvitation from './create-access-invitation'
import deleteAccessPerson from './delete-access-person'
import getAccessPerson from './get-access-person'
import getAccessStudio from './get-access-studio'
import listAccessPeople from './list-access-people'
import putAccessPersonRoles from './put-access-person-roles'
import putAccessAccountStatements from './put-access-account-statements'
import resendAccessInvitation from './resend-access-invitation'
import restoreAccessPerson from './restore-access-person'
import revokeAccessInvitation from './revoke-access-invitation'
import suspendAccessPerson from './suspend-access-person'
import createAccessRole from './create-access-role'

const declaration = parseAccess({
  resources: { report: { actions: ['view', 'edit'], records: true }, invoice: { actions: ['view', 'approve'] } },
  actions: { approve: { implies: ['view'] } },
  permissions: {
    'approve-invoices': { label: 'Approve invoices', grants: [{ action: 'approve', resource: 'invoice' }] },
  },
  roles: {
    user: { name: 'User', allow: [{ action: 'view', resource: 'report' }] },
    finance: { name: 'Finance', includes: ['user'], allow: [{ permission: 'approve-invoices' }] },
  },
})

const STUDIO = { email: 'farhad@sapilon.test', name: 'Farhad', sub: 'sapilon-account' }

// Handlers are called with the request shape the router builds.
const call = async (
  handler: (req: any) => Promise<any>,
  who: string | 'studio' | null,
  init: { params?: object; body?: object } = {}
) => {
  const result = await handler({
    ...(who === 'studio' ? { studio: STUDIO } : who ? { user: { acc: who } } : {}),
    params: {},
    body: {},
    ...init,
  })
  return result?.__httpResponse ? { status: result.status as number, body: result.body } : { status: 200, body: result }
}

describe.skipIf(!databaseReachable)('people, invitations and suspend', () => {
  let db: NodePgDatabase<any>
  let scratch: Awaited<ReturnType<typeof createScratchDatabase>>
  let ADMIN: string
  let SAM: string
  let LEE: string

  beforeAll(async () => {
    scratch = await createScratchDatabase()
    db = scratch.db
    holder.db = db
  })
  afterAll(async () => scratch?.drop())

  const addAccount = async (email: string, first = email.split('@')[0]) =>
    (await scratch.pool.query('insert into accounts (email, first_name) values ($1, $2) returning id', [email, first]))
      .rows[0].id as string
  const auditRows = async (subject?: string) =>
    (
      await scratch.pool.query(
        subject ? 'select * from access_audit where subject = $1 order by at' : 'select * from access_audit',
        subject ? [subject] : []
      )
    ).rows

  beforeEach(async () => {
    await scratch.pool.query(
      'truncate access_audit, access_people, access_invitations, access_statements, access_role_members, access_roles, accounts cascade'
    )
    Object.values(holder.pool).forEach((fn) => fn.mockReset())
    setDeclaration(declaration)
    invalidateAccess()
    await reconcileDeclared(db, declaration)
    ADMIN = await addAccount('admin@x.test')
    SAM = await addAccount('sam@x.test')
    LEE = await addAccount('lee@x.test')
    await resolveSessionRoles(ADMIN) // first account → admin
    await resolveSessionRoles(SAM)
    await resolveSessionRoles(LEE)
    await scratch.pool.query('truncate access_audit') // sign-in placement is not under test
  })

  describe('who may call it', () => {
    it('answers an account with `access` rights and a Studio principal, refuses a plain user', async () => {
      expect((await call(listAccessPeople, SAM)).status).toBe(403)
      expect((await call(listAccessPeople, ADMIN)).status).toBe(200)
      expect((await call(listAccessPeople, 'studio')).status).toBe(200)
    })
    it('is a 404 where the app has no access model', async () => {
      setDeclaration(null)
      expect((await call(listAccessPeople, 'studio')).status).toBe(404)
      expect((await call(getAccessStudio, 'studio')).status).toBe(404)
    })
    it('answers the handshake to a Studio principal only', async () => {
      expect(await call(getAccessStudio, 'studio')).toEqual({ status: 200, body: { version: 1 } })
      expect((await call(getAccessStudio, ADMIN)).status).toBe(403)
    })
  })

  describe('listing', () => {
    it('lists accounts and open invitations with counts, newest first', async () => {
      await call(createAccessInvitation, 'studio', { body: { email: 'new@x.test', name: 'Nia', roleKey: 'finance' } })
      const { body } = await call(listAccessPeople, 'studio')
      expect(body.people.map((p: any) => p.email).sort()).toEqual([
        'admin@x.test',
        'lee@x.test',
        'new@x.test',
        'sam@x.test',
      ])
      expect(body.counts).toMatchObject({ total: 4, active: 3, invited: 1, suspended: 0 })
      const invited = body.people.find((p: any) => p.email === 'new@x.test')
      expect(invited).toMatchObject({ kind: 'invitation', status: 'invited', roles: ['finance'], name: 'Nia' })
      expect(body.people.find((p: any) => p.email === 'admin@x.test').roles).toEqual(['admin'])
    })
    it('searches by email and by name, and filters by role and status', async () => {
      await call(putAccessPersonRoles, 'studio', { params: { id: LEE }, body: { roleKeys: ['finance'] } })
      expect((await call(listAccessPeople, 'studio', { params: { q: 'SAM@' } })).body.people).toHaveLength(1)
      expect((await call(listAccessPeople, 'studio', { params: { q: 'lee' } })).body.people[0].email).toBe('lee@x.test')
      const finance = (await call(listAccessPeople, 'studio', { params: { role: 'finance' } })).body.people
      expect(finance.map((p: any) => p.id)).toEqual([LEE])
      await call(suspendAccessPerson, 'studio', { params: { id: SAM } })
      const suspended = (await call(listAccessPeople, 'studio', { params: { status: 'suspended' } })).body.people
      expect(suspended.map((p: any) => p.id)).toEqual([SAM])
    })
    it('treats a search for % or _ as text', async () => {
      expect((await call(listAccessPeople, 'studio', { params: { q: '%' } })).body.people).toHaveLength(0)
    })
    it('pages with a cursor that never repeats or skips a row', async () => {
      for (let i = 0; i < 6; i++) await addAccount(`bulk${i}@x.test`)
      const seen: string[] = []
      let cursor: string | undefined
      for (let page = 0; page < 10; page++) {
        const { body } = await call(listAccessPeople, 'studio', { params: { limit: 3, cursor } })
        seen.push(...body.people.map((p: any) => p.id))
        cursor = body.nextCursor ?? undefined
        if (!cursor) break
      }
      expect(seen).toHaveLength(9)
      expect(new Set(seen).size).toBe(9)
    })
  })

  describe('roles', () => {
    it('replaces a person’s memberships and leaves one audit row', async () => {
      const result = await call(putAccessPersonRoles, 'studio', {
        params: { id: SAM },
        body: { roleKeys: ['finance', 'user'] },
      })
      expect(result.body.roles).toEqual(['finance'])
      expect(await canAccount(SAM, 'approve', 'invoice')).toBe(true)
      const rows = await auditRows(SAM)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ action: 'roles', actor_type: 'studio', actor: STUDIO.email })
    })
    it('refuses an unknown role', async () => {
      expect(
        (await call(putAccessPersonRoles, 'studio', { params: { id: SAM }, body: { roleKeys: ['nope'] } })).status
      ).toBe(400)
    })
    it('refuses to take the last admin out of admin', async () => {
      const result = await call(putAccessPersonRoles, 'studio', { params: { id: ADMIN }, body: { roleKeys: [] } })
      expect(result.status).toBe(409)
      expect(await auditRows(ADMIN)).toHaveLength(0)
    })
    it('lets an admin go once there is another', async () => {
      await call(putAccessPersonRoles, 'studio', { params: { id: SAM }, body: { roleKeys: ['admin'] } })
      expect(
        (await call(putAccessPersonRoles, 'studio', { params: { id: ADMIN }, body: { roleKeys: [] } })).status
      ).toBe(200)
    })
    it('refuses a role that denies something for an admin', async () => {
      const ops = (await call(createAccessRole, ADMIN, { body: { name: 'Ops' } })).body
      await scratch.pool.query(
        `insert into access_statements (subject_type, subject_id, effect, action, resource, source) values ('role', $1, 'deny', 'view', 'invoice', 'app')`,
        [ops.id]
      )
      const result = await call(putAccessPersonRoles, 'studio', {
        params: { id: ADMIN },
        body: { roleKeys: ['admin', ops.key] },
      })
      expect(result.status).toBe(409)
    })
    it('sets the role of an open invitation', async () => {
      const invited = (await call(createAccessInvitation, 'studio', { body: { email: 'new@x.test' } })).body
      const result = await call(putAccessPersonRoles, 'studio', {
        params: { id: invited.id },
        body: { roleKeys: ['finance'] },
      })
      expect(result.body.roles).toEqual(['finance'])
    })
    it('audits the existing exception writer too', async () => {
      await call(putAccessAccountStatements, ADMIN, {
        params: { id: SAM },
        body: { statements: [{ effect: 'deny', action: 'view', resource: 'invoice' }] },
      })
      const rows = await auditRows(SAM)
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ action: 'exceptions', actor_type: 'account', actor: ADMIN })
    })
  })

  describe('suspend and restore', () => {
    it('denies everything, ends sign-in, and restore brings the same roles back', async () => {
      await call(putAccessPersonRoles, 'studio', { params: { id: SAM }, body: { roleKeys: ['finance'] } })
      expect(await canAccount(SAM, 'view', 'report')).toBe(true)

      const suspended = await call(suspendAccessPerson, 'studio', { params: { id: SAM } })
      expect(suspended.body.status).toBe('suspended')
      expect(holder.pool.disable).toHaveBeenCalledWith('sam@x.test')
      expect(await canAccount(SAM, 'view', 'report')).toBe(false)
      expect(await canAccount(SAM, 'approve', 'invoice')).toBe(false)
      await expect(resolveSessionRoles(SAM)).rejects.toBeInstanceOf(AccountSuspendedError)

      const restored = await call(restoreAccessPerson, 'studio', { params: { id: SAM } })
      expect(restored.body.status).toBe('active')
      expect(holder.pool.enable).toHaveBeenCalledWith('sam@x.test')
      expect(await canAccount(SAM, 'approve', 'invoice')).toBe(true)
      expect(await resolveSessionRoles(SAM)).toContain('finance')
      expect((await auditRows(SAM)).map((row) => row.action)).toEqual(['roles', 'suspend', 'restore'])
    })
    it('refuses to suspend the last active admin', async () => {
      const result = await call(suspendAccessPerson, 'studio', { params: { id: ADMIN } })
      expect(result.status).toBe(409)
      expect(holder.pool.disable).not.toHaveBeenCalled()
    })
    it('changes nothing when the sign-in service cannot be reached', async () => {
      holder.pool.disable.mockRejectedValue(new Error('boom'))
      expect((await call(suspendAccessPerson, 'studio', { params: { id: SAM } })).status).toBe(502)
      expect(await canAccount(SAM, 'view', 'report')).toBe(true)
    })
    it('is a 404 for an unknown account', async () => {
      expect((await call(suspendAccessPerson, 'studio', { params: { id: randomUUID() } })).status).toBe(404)
    })
  })

  describe('delete', () => {
    it('removes the account, its roles, exceptions and sign-in, and keeps the audit trail', async () => {
      await call(putAccessPersonRoles, 'studio', { params: { id: SAM }, body: { roleKeys: ['finance'] } })
      await call(suspendAccessPerson, 'studio', { params: { id: SAM } })

      const result = await call(deleteAccessPerson, 'studio', { params: { id: SAM } })
      expect(result.status).toBe(204)
      expect(holder.pool.deleteUser).toHaveBeenCalledWith('sam@x.test')
      expect((await scratch.pool.query('select 1 from accounts where id = $1', [SAM])).rowCount).toBe(0)
      for (const [table, column] of [
        ['access_role_members', 'member_id'],
        ['access_statements', 'subject_id'],
        ['access_people', 'account_id'],
      ]) {
        expect((await scratch.pool.query(`select 1 from ${table} where ${column} = $1`, [SAM])).rowCount).toBe(0)
      }
      expect((await auditRows(SAM)).map((row) => row.action)).toEqual(['roles', 'suspend', 'delete'])
      expect((await call(getAccessPerson, 'studio', { params: { id: SAM } })).status).toBe(404)
    })
    it('refuses the last active admin and yourself', async () => {
      expect((await call(deleteAccessPerson, 'studio', { params: { id: ADMIN } })).status).toBe(409)
      await call(putAccessPersonRoles, 'studio', { params: { id: SAM }, body: { roleKeys: ['admin'] } })
      expect((await call(deleteAccessPerson, SAM, { params: { id: SAM } })).status).toBe(409)
      expect(holder.pool.deleteUser).not.toHaveBeenCalled()
    })
    it('changes nothing when the app’s own records still point at the account', async () => {
      await scratch.pool.query(
        'create table notes (id serial primary key, author uuid not null references accounts(id))'
      )
      try {
        await scratch.pool.query('insert into notes (author) values ($1)', [SAM])
        const result = await call(deleteAccessPerson, 'studio', { params: { id: SAM } })
        expect(result.status).toBe(409)
        expect(String(result.body)).toMatch(/Suspend them instead/)
        expect(holder.pool.deleteUser).not.toHaveBeenCalled()
        expect((await scratch.pool.query('select 1 from accounts where id = $1', [SAM])).rowCount).toBe(1)
      } finally {
        await scratch.pool.query('drop table notes')
      }
    })
    it('changes nothing when the sign-in service cannot be reached', async () => {
      holder.pool.deleteUser.mockRejectedValue(new Error('boom'))
      expect((await call(deleteAccessPerson, 'studio', { params: { id: SAM } })).status).toBe(502)
      expect((await scratch.pool.query('select 1 from accounts where id = $1', [SAM])).rowCount).toBe(1)
      expect(await auditRows(SAM)).toEqual([])
    })
    it('is a 404 for an unknown account or an invitation', async () => {
      expect((await call(deleteAccessPerson, 'studio', { params: { id: randomUUID() } })).status).toBe(404)
    })
  })

  describe('invitations', () => {
    it('invites, lands the first sign-in in the role, and reads active afterwards', async () => {
      const invited = await call(createAccessInvitation, 'studio', {
        body: { email: 'Finance@X.test', name: 'Fin', roleKey: 'finance' },
      })
      expect(invited.status).toBe(201)
      expect(holder.pool.invite).toHaveBeenCalledWith({ email: 'Finance@X.test', name: 'Fin' })

      const accountId = await addAccount('finance@x.test', 'Fin')
      expect(await resolveSessionRoles(accountId, 'finance@x.test')).toEqual(['finance', 'user'])

      const person = (await call(getAccessPerson, 'studio', { params: { id: accountId } })).body
      expect(person.person).toMatchObject({ kind: 'account', status: 'active', roles: ['finance'] })
      expect(person.history.map((entry: any) => entry.action)).toEqual(['invitation.accept'])
      const { body } = await call(listAccessPeople, 'studio')
      expect(body.people.filter((p: any) => p.email.toLowerCase() === 'finance@x.test')).toHaveLength(1)
      expect(body.counts.invited).toBe(0)
    })
    // RFC 0156 — the two names go to the sign-in service apart; the list has always shown one.
    it('takes a first and a last name, and one full name from an older client', async () => {
      const both = await call(createAccessInvitation, 'studio', {
        body: { email: 'jw@x.test', firstName: ' Jan Willem ', lastName: 'de Vries', name: 'ignored' },
      })
      expect(both.body.name).toBe('Jan Willem de Vries')
      expect(holder.pool.invite).toHaveBeenLastCalledWith({
        email: 'jw@x.test',
        name: 'Jan Willem de Vries',
        firstName: 'Jan Willem',
        lastName: 'de Vries',
      })

      const one = await call(createAccessInvitation, 'studio', { body: { email: 'ada@x.test', lastName: 'Lovelace' } })
      expect(one.body.name).toBe('Lovelace')
      const full = await call(createAccessInvitation, 'studio', { body: { email: 'sara@x.test', name: ' Sara Lind ' } })
      expect(full.body.name).toBe('Sara Lind')
      const none = await call(createAccessInvitation, 'studio', { body: { email: 'who@x.test', firstName: '  ' } })
      expect(none.body.name).toBeNull()
    })
    it('refuses an address that has an account or an open invitation, and one that is not an email', async () => {
      expect((await call(createAccessInvitation, 'studio', { body: { email: 'SAM@x.test' } })).status).toBe(409)
      expect((await call(createAccessInvitation, 'studio', { body: { email: 'not an email' } })).status).toBe(400)
      expect(
        (await call(createAccessInvitation, 'studio', { body: { email: 'a@x.test', roleKey: 'nope' } })).status
      ).toBe(400)
      expect((await call(createAccessInvitation, 'studio', { body: { email: 'a@x.test' } })).status).toBe(201)
      expect((await call(createAccessInvitation, 'studio', { body: { email: 'A@x.test' } })).status).toBe(409)
    })
    it('takes the invitation back when the email cannot be sent', async () => {
      holder.pool.invite.mockRejectedValueOnce(new Error('ses down'))
      expect((await call(createAccessInvitation, 'studio', { body: { email: 'a@x.test' } })).status).toBe(502)
      expect((await call(createAccessInvitation, 'studio', { body: { email: 'a@x.test' } })).status).toBe(201)
    })
    it('resends, then revokes, and the address can be invited again', async () => {
      const { id } = (await call(createAccessInvitation, 'studio', { body: { email: 'a@x.test' } })).body
      await scratch.pool.query(`update access_invitations set invited_at = now() - interval '9 days'`)
      expect((await call(listAccessPeople, 'studio')).body.counts.expired).toBe(1)
      expect((await call(resendAccessInvitation, 'studio', { params: { id } })).body.status).toBe('invited')
      expect(holder.pool.invite).toHaveBeenLastCalledWith({ email: 'a@x.test', name: null, resend: true })
      expect((await call(revokeAccessInvitation, 'studio', { params: { id } })).status).toBe(204)
      expect(holder.pool.remove).toHaveBeenCalledWith('a@x.test')
      expect((await call(revokeAccessInvitation, 'studio', { params: { id } })).status).toBe(404)
      expect((await call(createAccessInvitation, 'studio', { body: { email: 'a@x.test' } })).status).toBe(201)
      expect((await auditRows(id)).map((row) => row.action)).toEqual(['invite', 'resend', 'revoke'])
    })
    it('is refused to a plain user', async () => {
      expect((await call(createAccessInvitation, SAM, { body: { email: 'a@x.test' } })).status).toBe(403)
    })
  })

  describe('last sign-in', () => {
    it('is stamped at sign-in, at most once an hour', async () => {
      await resolveSessionRoles(SAM)
      const first = (await scratch.pool.query('select last_sign_in_at from access_people where account_id = $1', [SAM]))
        .rows[0].last_sign_in_at
      expect(first).toBeTruthy()
      await resolveSessionRoles(SAM)
      const second = (
        await scratch.pool.query('select last_sign_in_at from access_people where account_id = $1', [SAM])
      ).rows[0].last_sign_in_at
      expect(second).toEqual(first)
    })
  })
})
