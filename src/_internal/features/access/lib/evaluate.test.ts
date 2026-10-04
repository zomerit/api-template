import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { allowedIds, compile, decide, explain, matchResource, type Catalog, type RawStatement } from './evaluate'

const catalog: Catalog = {
  actions: {
    view: {},
    edit: { implies: ['view'] },
    run: { implies: ['view'] },
    delete: { implies: ['edit'] },
    approve: { implies: ['view'] },
  },
  permissions: {
    'admin-panel': { grants: [{ action: '*', resource: 'admin-panel/*' }] },
    'approve-invoices': { grants: [{ action: 'approve', resource: 'invoice' }] },
  },
}
const allow = (action: string, resource: string): RawStatement => ({ effect: 'allow', action, resource })
const deny = (action: string, resource: string): RawStatement => ({ effect: 'deny', action, resource })
const can = (statements: RawStatement[], action: string, resource: string) =>
  decide(compile(statements, catalog), action, resource)

describe('matchResource', () => {
  it.each([
    ['*', 'report', true],
    ['*', 'report/42', true],
    ['report', 'report', true],
    ['report', 'report/42', true],
    ['report', 'report/42/comments', true],
    ['report', 'reports', false],
    ['report', 'invoice', false],
    ['report/*', 'report/42', true],
    ['report/*', 'report/42/comments', true],
    ['report/*', 'report', false],
    ['report/42', 'report/42', true],
    ['report/42', 'report/420', false],
    ['report/42', 'report', false],
  ])('%s vs %s → %s', (pattern, resource, expected) => {
    expect(matchResource(pattern, resource)).toBe(expected)
  })
})

describe('decide', () => {
  it('denies with no statements', () => expect(can([], 'view', 'report')).toBe(false))
  it('allows an exact allow', () => expect(can([allow('view', 'report')], 'view', 'report')).toBe(true))
  it('allows a record under an allowed type', () =>
    expect(can([allow('view', 'report')], 'view', 'report/42')).toBe(true))
  it('does not allow another type', () => expect(can([allow('view', 'report')], 'view', 'invoice')).toBe(false))
  it('does not allow another action', () => expect(can([allow('view', 'report')], 'edit', 'report')).toBe(false))
  it('allows everything with * on *', () => {
    expect(can([allow('*', '*')], 'approve', 'invoice/9')).toBe(true)
    expect(can([allow('*', '*')], 'anything', 'whatever')).toBe(true)
  })
  it('lets deny beat allow regardless of order', () => {
    expect(can([allow('view', 'report'), deny('view', 'report')], 'view', 'report')).toBe(false)
    expect(can([deny('view', 'report'), allow('view', 'report')], 'view', 'report')).toBe(false)
  })
  it('lets a deny on a record beat an allow on the type', () => {
    const statements = [allow('view', 'report'), deny('view', 'report/42')]
    expect(can(statements, 'view', 'report/42')).toBe(false)
    expect(can(statements, 'view', 'report/43')).toBe(true)
  })
  it('lets an allow on a record coexist with nothing on the type', () => {
    const statements = [allow('view', 'report/42')]
    expect(can(statements, 'view', 'report/42')).toBe(true)
    expect(can(statements, 'view', 'report/43')).toBe(false)
    expect(can(statements, 'view', 'report')).toBe(false)
  })
  it('implies view from edit and run', () => {
    expect(can([allow('edit', 'report')], 'view', 'report')).toBe(true)
    expect(can([allow('run', 'report')], 'view', 'report')).toBe(true)
    expect(can([allow('run', 'report')], 'edit', 'report')).toBe(false)
  })
  it('implies transitively: delete → edit → view', () => {
    expect(can([allow('delete', 'report')], 'edit', 'report')).toBe(true)
    expect(can([allow('delete', 'report')], 'view', 'report')).toBe(true)
  })
  it('does not imply upwards for allow', () => expect(can([allow('view', 'report')], 'edit', 'report')).toBe(false))
  it('flows a deny on view up to edit, run and delete', () => {
    const statements = [allow('*', 'report'), deny('view', 'report')]
    for (const action of ['view', 'edit', 'run', 'delete']) expect(can(statements, action, 'report')).toBe(false)
    expect(can(statements, 'approve', 'report')).toBe(false) // approve implies view
  })
  it('a deny on edit leaves view alone', () => {
    const statements = [allow('edit', 'report'), deny('edit', 'report')]
    expect(can(statements, 'view', 'report')).toBe(true)
    expect(can(statements, 'edit', 'report')).toBe(false)
    expect(can(statements, 'delete', 'report')).toBe(false)
  })
  it('expands a permission', () => {
    const statements: RawStatement[] = [{ effect: 'allow', permission: 'admin-panel' }]
    expect(can(statements, 'view', 'admin-panel/users')).toBe(true)
    expect(can(statements, 'edit', 'admin-panel/users')).toBe(true)
    expect(can(statements, 'view', 'admin-panel')).toBe(false)
    expect(can(statements, 'view', 'report')).toBe(false)
  })
  it('expands a permission with implication', () => {
    const statements: RawStatement[] = [{ effect: 'allow', permission: 'approve-invoices' }]
    expect(can(statements, 'approve', 'invoice/7')).toBe(true)
    expect(can(statements, 'view', 'invoice/7')).toBe(true)
    expect(can(statements, 'edit', 'invoice/7')).toBe(false)
  })
  it('lets a denied permission block its grants', () => {
    const statements: RawStatement[] = [allow('*', '*'), { effect: 'deny', permission: 'admin-panel' }]
    expect(can(statements, 'view', 'admin-panel/users')).toBe(false)
    expect(can(statements, 'view', 'report')).toBe(true)
  })
  it('contributes nothing for an unknown permission', () => {
    expect(can([{ effect: 'allow', permission: 'ghost' }], 'view', 'report')).toBe(false)
    expect(can([allow('view', 'report'), { effect: 'deny', permission: 'ghost' }], 'view', 'report')).toBe(true)
  })
  it('treats an unknown action as plain, with no implication', () => {
    expect(can([allow('export', 'invoice')], 'export', 'invoice')).toBe(true)
    expect(can([allow('export', 'invoice')], 'view', 'invoice')).toBe(false)
  })
  it('denies a deny on * for every action', () => {
    expect(can([allow('*', '*'), deny('*', 'invoice')], 'approve', 'invoice/1')).toBe(false)
  })
})

describe('explain', () => {
  it('names the deciding allow', () => {
    const result = explain(compile([allow('edit', 'report')], catalog), 'view', 'report/1')
    expect(result.decision).toBe(true)
    expect(result.by).toMatchObject({ effect: 'allow', resource: 'report' })
  })
  it('names the deciding deny over an allow', () => {
    const result = explain(compile([allow('*', '*'), deny('view', 'report/1')], catalog), 'view', 'report/1')
    expect(result.decision).toBe(false)
    expect(result.by).toMatchObject({ effect: 'deny', resource: 'report/1' })
  })
  it('names the permission it came through', () => {
    const compiled = compile([{ effect: 'allow', permission: 'approve-invoices' }], catalog)
    expect(explain(compiled, 'approve', 'invoice/1').by?.via).toBe('approve-invoices')
  })
  it('has no statement when nothing matched', () => {
    expect(explain(compile([], catalog), 'view', 'report')).toEqual({ decision: false })
  })
})

describe('allowedIds', () => {
  const ids = (statements: RawStatement[], action = 'view', type = 'report') =>
    allowedIds(compile(statements, catalog), action, type)

  it('is none with no statements', () => expect(ids([])).toBe('none'))
  it('is all for a type allow', () => expect(ids([allow('view', 'report')])).toBe('all'))
  it('is all for type/*', () => expect(ids([allow('view', 'report/*')])).toBe('all'))
  it('is all for *', () => expect(ids([allow('*', '*')])).toBe('all'))
  it('is all for an implied action', () => expect(ids([allow('edit', 'report')])).toBe('all'))
  it('lists named records', () =>
    expect(ids([allow('view', 'report/42'), allow('view', 'report/57')])).toEqual(['42', '57']))
  it('removes denied records from a list', () =>
    expect(ids([allow('view', 'report/42'), allow('view', 'report/57'), deny('view', 'report/42')])).toEqual(['57']))
  it('is none when every named record is denied', () =>
    expect(ids([allow('view', 'report/42'), deny('view', 'report/42')])).toBe('none'))
  it('reports exclusions when a type allow has record denies', () =>
    expect(ids([allow('view', 'report'), deny('view', 'report/42')])).toEqual({ allExcept: ['42'] }))
  it('is none when the type is denied', () =>
    expect(ids([allow('view', 'report'), deny('view', 'report')])).toBe('none'))
  it('is none when everything is denied', () => expect(ids([allow('view', 'report'), deny('*', '*')])).toBe('none'))
  it('ignores other types', () => expect(ids([allow('view', 'invoice')])).toBe('none'))
  it('ignores other actions', () => expect(ids([allow('edit', 'report')], 'run')).toBe('none'))
  it('ignores nested resources as record ids', () => expect(ids([allow('view', 'report/42/comments')])).toBe('none'))
})

// The api and the web must run the identical evaluator (EDD 0112 Ground rules). This file is the
// source; the web copy is propagated, never edited. Skips where the web tree is absent.
const webCopy = join(__dirname, '../../../../../../web-studio/src/_internal/lib/access/evaluate.ts')

describe('web copy', () => {
  it.skipIf(!existsSync(webCopy))('is byte-identical to the api evaluator', () => {
    expect(readFileSync(webCopy, 'utf8')).toBe(readFileSync(join(__dirname, 'evaluate.ts'), 'utf8'))
  })
})
