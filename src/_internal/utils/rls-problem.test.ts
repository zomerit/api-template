import { describe, expect, it } from 'vitest'
import { rlsProblem, type LoginRow, type PolicyTable } from './rls-problem'

const plain: LoginRow = { role: 'app', rolsuper: false, rolbypassrls: false }
const forced: PolicyTable = { schema: 'public', table: 'staff', forced: true, owned: true }

describe('rlsProblem', () => {
  it('says nothing when no table has policies', () => {
    expect(rlsProblem([], { role: 'postgres', rolsuper: true, rolbypassrls: true }, false)).toBeNull()
  })

  it('says nothing for a forced table owned by a plain role', () => {
    expect(rlsProblem([forced], plain, true)).toBeNull()
  })

  it('names a BYPASSRLS login, says no test failed, and sends a hosted run to Help', () => {
    const msg = rlsProblem([forced], { ...plain, role: 'admin', rolbypassrls: true }, true)
    expect(msg).toContain('"admin"')
    expect(msg).toContain('"staff"')
    expect(msg).toContain('No test failed')
    expect(msg).toContain('nothing is wrong with the')
    expect(msg).toContain('Report a bug')
  })

  it('tells a laptop to use the project role instead', () => {
    const msg = rlsProblem([forced], { ...plain, role: 'postgres', rolsuper: true }, false)
    expect(msg).toContain('a superuser')
    expect(msg).toContain("Use the project's own role.")
    expect(msg).not.toContain('Report a bug')
  })

  it('names each owned table that is not forced, with the statement', () => {
    const msg = rlsProblem([forced, { schema: 'public', table: 'notes', forced: false, owned: true }], plain, false)
    expect(msg).toContain('ALTER TABLE "notes" FORCE ROW LEVEL SECURITY;')
    expect(msg).not.toContain('ALTER TABLE "staff"')
    expect(msg).toContain('an owner skips policies without FORCE')
  })

  it('leaves an unforced table the role does not own alone', () => {
    expect(rlsProblem([{ ...forced, forced: false, owned: false }], plain, false)).toBeNull()
  })
})
