import { describe, expect, it } from 'vitest'
import { AccessConfigError, parseAccess, toCatalog } from './load-catalog'

const valid = {
  actions: { approve: { label: 'Approve', implies: ['view'] } },
  resources: {
    report: { label: 'Reports', actions: ['view', 'edit', 'delete', 'run'], records: true },
    invoice: { label: 'Invoices', actions: ['view', 'edit', 'approve'] },
    'admin-panel': { actions: ['view', 'edit'] },
  },
  permissions: {
    'admin-panel': { label: 'Admin panel', grants: [{ action: '*', resource: 'admin-panel/*' }] },
    'approve-invoices': { label: 'Approve invoices', grants: [{ action: 'approve', resource: 'invoice' }] },
  },
  roles: {
    user: { name: 'User', allow: [{ action: 'view', resource: 'report' }] },
    finance: { name: 'Finance', includes: ['user'], allow: [{ permission: 'approve-invoices' }] },
    contractor: { name: 'Contractor', deny: [{ action: 'edit', resource: 'invoice' }] },
  },
  defaultRole: 'user',
}
const clone = () => structuredClone(valid) as Record<string, any>
const failure = (raw: unknown) => {
  try {
    parseAccess(raw)
  } catch (error) {
    expect(error).toBeInstanceOf(AccessConfigError)
    return error as AccessConfigError
  }
  throw new Error('expected parseAccess to throw')
}

describe('parseAccess', () => {
  it('accepts a valid file and keeps its roles', () => {
    const decl = parseAccess(valid)
    expect(Object.keys(decl.roles)).toEqual(expect.arrayContaining(['admin', 'user', 'finance', 'contractor']))
    expect(decl.defaultRole).toBe('user')
  })
  it('adds the default actions, built-in roles and the access resource to an empty file', () => {
    const decl = parseAccess({})
    expect(decl.actions.delete.implies).toEqual(['edit'])
    expect(Object.keys(decl.roles).sort()).toEqual(['admin', 'user'])
    expect(decl.resources.access.actions).toEqual(['view', 'edit'])
    expect(decl.defaultRole).toBe('user')
  })
  it('builds a catalog for the evaluator', () => {
    const catalog = toCatalog(parseAccess(valid))
    expect(catalog.actions.approve.implies).toEqual(['view'])
    expect(catalog.permissions['approve-invoices'].grants).toHaveLength(1)
  })
  it('rejects a non-object', () => expect(failure([]).pointer).toBe(''))
  it('rejects a non-kebab resource key', () => {
    const raw = clone()
    raw.resources.Report = { actions: ['view'] }
    expect(failure(raw).pointer).toBe('/resources/Report')
  })
  it('rejects a non-kebab permission key', () => {
    const raw = clone()
    raw.permissions.approve_invoices = raw.permissions['approve-invoices']
    expect(failure(raw).pointer).toBe('/permissions/approve_invoices')
  })
  it('rejects a resource naming an undeclared action', () => {
    const raw = clone()
    raw.resources.report.actions.push('export')
    expect(failure(raw).message).toMatch(/\/resources\/report\/actions\/4.*undeclared action "export"/)
  })
  it('rejects a grant on an undeclared resource type', () => {
    const raw = clone()
    raw.permissions['admin-panel'].grants[0].resource = 'ghost/*'
    expect(failure(raw).message).toMatch(/undeclared type "ghost"/)
  })
  it('rejects an action not listed on the resource', () => {
    const raw = clone()
    raw.roles.contractor.deny[0] = { action: 'approve', resource: 'report' }
    expect(failure(raw).message).toMatch(/not listed on resource "report"/)
  })
  it('rejects a statement naming an undeclared action', () => {
    const raw = clone()
    raw.roles.contractor.deny[0] = { action: 'export', resource: 'invoice' }
    expect(failure(raw).pointer).toBe('/roles/contractor/deny/0/action')
  })
  it('rejects a statement naming an undeclared permission', () => {
    const raw = clone()
    raw.roles.finance.allow[0] = { permission: 'ghost' }
    expect(failure(raw).pointer).toBe('/roles/finance/allow/0/permission')
  })
  it('rejects a wildcard that is not the last segment', () => {
    const raw = clone()
    raw.roles.contractor.deny[0] = { action: 'edit', resource: 'invoice/*/lines' }
    expect(failure(raw).message).toMatch(/last segment/)
  })
  it('rejects an implication cycle', () => {
    const raw = clone()
    raw.actions.view = { implies: ['approve'] }
    expect(failure(raw).message).toMatch(/implication cycle/)
  })
  it('rejects implying an undeclared action', () => {
    const raw = clone()
    raw.actions.approve.implies = ['ghost']
    expect(failure(raw).message).toMatch(/undeclared action "ghost"/)
  })
  it('rejects including an undeclared role', () => {
    const raw = clone()
    raw.roles.finance.includes = ['ghost']
    expect(failure(raw).pointer).toBe('/roles/finance/includes/0')
  })
  it('rejects a role include cycle', () => {
    const raw = clone()
    raw.roles.user.includes = ['finance']
    expect(failure(raw).message).toMatch(/include cycle/)
  })
  it('rejects statements on admin', () => {
    const raw = clone()
    raw.roles.admin = { name: 'Admin', allow: [{ action: 'view', resource: 'report' }] }
    expect(failure(raw).message).toMatch(/built in/)
  })
  it('rejects an undeclared defaultRole', () => {
    const raw = clone()
    raw.defaultRole = 'ghost'
    expect(failure(raw).pointer).toBe('/defaultRole')
  })
  it('rejects admin as the defaultRole', () => {
    const raw = clone()
    raw.defaultRole = 'admin'
    expect(failure(raw).message).toMatch(/cannot join "admin"/)
  })
})
