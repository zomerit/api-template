import { EventEmitter } from 'events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// `db.ts` reads `config` at call time (see the "do NOT decide `db` at module import
// time" note in the source), so a plain mutable mock object is enough here.
const config = { databaseUrl: 'postgresql://user:pass@localhost:5432/test', runningOnLambda: false }
vi.mock('@/config', () => ({ config }))

const warn = vi.fn()
vi.mock('./logger', () => ({ logger: { warn, error: vi.fn() } }))

// A minimal stand-in for `pg.Pool` that behaves like an EventEmitter, which is all
// this test needs to verify an 'error' listener is attached.
class FakePool extends EventEmitter {
  constructor(public options: unknown) {
    super()
  }
}
vi.mock('pg', () => ({ Pool: FakePool }))

vi.mock('drizzle-orm/node-postgres', () => ({ drizzle: (pool: unknown) => ({ __pool: pool }) }))

describe('db', () => {
  beforeEach(() => {
    vi.resetModules()
    warn.mockClear()
  })

  it('attaches an error listener to the pool so a dropped idle connection does not crash the process', async () => {
    const { db } = await import('./db')

    // Access any property to force lazy client creation via the Proxy.
    const pool = (db as unknown as { __pool: FakePool }).__pool

    expect(pool.listenerCount('error')).toBeGreaterThan(0)

    // node-postgres emits 'error' on the pool when the server terminates an idle
    // client's connection. Without a listener, this would be an unhandled 'error'
    // event and crash the process (Node's default behavior for EventEmitter).
    expect(() => pool.emit('error', new Error('terminating connection due to administrator command'))).not.toThrow()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][0]).toContain('terminating connection due to administrator command')
  })
})
