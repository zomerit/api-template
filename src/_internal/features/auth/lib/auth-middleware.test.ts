import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ enabled: true, allowed: true, throws: false, calls: [] as unknown[][] }))
vi.mock('@/app', () => ({ logger: { debug: vi.fn() } }))
vi.mock('@/config', () => ({ config: { auth: { staffAccountIds: [] } } }))
vi.mock('./session-token', () => ({
  verifySessionToken: () => ({
    acc: 'acc-1',
    roles: [],
    sid: 's',
    email: 'e',
    expiresAt: 0,
    createdAt: 0,
    firstName: '',
    lastName: '',
    sub: 's',
  }),
}))
vi.mock('@internal/features/access', () => ({
  isAccessEnabled: () => state.enabled,
  canAccount: async (...args: unknown[]) => {
    state.calls.push(args)
    if (state.throws) throw new Error('db down')
    return state.allowed
  },
}))
vi.mock('@internal/features/access/lib/validate-operations', () => ({ validateAccessOperations: vi.fn() }))

import { authMiddleware } from './auth-middleware'

const openapi = {
  openapi: '3.0.0',
  info: { title: 't', version: '1' },
  paths: {
    '/reports/{id}': {
      patch: {
        operationId: 'report/patch',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        'x-access': { action: 'edit', resource: 'report/{id}' },
      },
    },
    '/open': { get: { operationId: 'open', security: [{ bearerAuth: [] }] } },
  },
} as never

const run = async (method: string, path: string) => {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() }
  const next = vi.fn()
  await authMiddleware(openapi, 'secret')(
    { method, path, url: path, headers: { authorization: 'Bearer t' } } as never,
    res as never,
    next
  )
  return { res, next }
}

describe('authMiddleware x-access', () => {
  beforeEach(() => Object.assign(state, { enabled: true, allowed: true, throws: false, calls: [] }))

  it('interpolates path params and lets an allowed account through', async () => {
    const { next } = await run('PATCH', '/reports/42')
    expect(state.calls[0]).toEqual(['acc-1', 'edit', 'report/42'])
    expect(next).toHaveBeenCalledWith()
  })
  it('answers 403 with the action and resource when denied', async () => {
    state.allowed = false
    const { res, next } = await run('PATCH', '/reports/42')
    expect(res.status).toHaveBeenCalledWith(403)
    expect(res.json).toHaveBeenCalledWith({ error: 'Forbidden', action: 'edit', resource: 'report/42' })
    expect(next).not.toHaveBeenCalled()
  })
  it('denies when the access plugin is not enabled', async () => {
    state.enabled = false
    const { res } = await run('PATCH', '/reports/42')
    expect(res.status).toHaveBeenCalledWith(403)
  })
  it('hands a failing lookup to the error handler rather than letting the request through', async () => {
    state.throws = true
    const { res, next } = await run('PATCH', '/reports/42')
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: 'db down' }))
    expect(res.status).not.toHaveBeenCalled()
  })
  it('does not consult access on a route without x-access', async () => {
    const { next } = await run('GET', '/open')
    expect(state.calls).toEqual([])
    expect(next).toHaveBeenCalledWith()
  })
})
