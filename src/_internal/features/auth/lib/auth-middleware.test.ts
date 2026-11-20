import { beforeEach, describe, expect, it, vi } from 'vitest'

import { generateKeyPairSync, sign } from 'node:crypto'

const state = vi.hoisted(() => ({
  enabled: true,
  allowed: true,
  throws: false,
  calls: [] as unknown[][],
  servicesOn: true,
  reported: [] as unknown[][],
  studio: { publicKeys: {} as Record<string, string>, audience: 'shop:prod' },
}))
vi.mock('@/app', () => ({ logger: { debug: vi.fn(), warn: vi.fn() } }))
vi.mock('@/config', () => ({
  config: {
    auth: { staffAccountIds: [] },
    get studio() {
      return state.studio
    },
  },
}))
vi.mock('@internal/features/services', () => ({
  isServiceOn: () => state.servicesOn,
  serviceName: () => 'Notifications',
}))
vi.mock('@internal/app/monitor-reporter', () => ({
  reportServiceOff: (...args: unknown[]) => state.reported.push(args),
}))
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

import { config } from '@/config'
import { authMiddleware, sessionRoles } from './auth-middleware'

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
    '/ping': { get: { operationId: 'ping', security: [{ bearerAuth: [] }], 'x-service': 'notifications' } },
    '/open': { get: { operationId: 'open', security: [{ bearerAuth: [] }] } },
    '/people': { get: { operationId: 'people', security: [{ bearerAuth: [] }], 'x-studio': true } },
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

describe('authMiddleware x-service (RFC 0127)', () => {
  beforeEach(() => Object.assign(state, { servicesOn: true, reported: [] }))

  it('answers 409 service_off, and reports it, while the service is off', async () => {
    state.servicesOn = false
    const { res, next } = await run('GET', '/ping')
    expect(res.status).toHaveBeenCalledWith(409)
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'service_off', service: 'notifications' }))
    expect(state.reported).toHaveLength(1)
    expect(next).not.toHaveBeenCalled()
  })
  it('lets the request through while the service is on', async () => {
    const { next } = await run('GET', '/ping')
    expect(next).toHaveBeenCalledWith()
  })
})

describe('authMiddleware Studio tokens (RFC 0124 §6.2)', () => {
  const pair = generateKeyPairSync('ed25519')
  const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const studioToken = (over: Record<string, unknown> = {}, alg = 'EdDSA') => {
    const head = b64({ alg, typ: 'JWT', kid: 'k1' })
    const body = b64({
      iss: 'sapilon',
      aud: 'shop:prod',
      sub: 'acc-9',
      name: 'Farhad',
      email: 'farhad@sapilon.test',
      scope: 'people',
      exp: Date.now() / 1000 + 60,
      ...over,
    })
    return `${head}.${body}.${sign(null, Buffer.from(`${head}.${body}`), pair.privateKey).toString('base64url')}`
  }
  const runWith = async (token: string, method: string, path: string) => {
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() }
    const next = vi.fn()
    const req = { method, path, url: path, headers: { authorization: `Bearer ${token}` } } as Record<string, unknown>
    await authMiddleware(openapi, 'secret')(req as never, res as never, next)
    return { res, next, req }
  }

  beforeEach(() => {
    Object.assign(state, { enabled: true, allowed: true, throws: false, calls: [] })
    state.studio.publicKeys = { k1: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString() }
  })

  it('opens an x-studio operation and sets the principal, skipping the session', async () => {
    const { next, req } = await runWith(studioToken(), 'GET', '/people')
    expect(next).toHaveBeenCalledWith()
    expect(req.studio).toEqual({ email: 'farhad@sapilon.test', name: 'Farhad', sub: 'acc-9' })
    expect(req.user).toBeUndefined()
  })
  it.each([
    ['/open', 'an operation that is not x-studio'],
    ['/reports/42', 'an app operation guarded by x-access'],
  ])('is a 401 on %s — %s', async (path) => {
    const { res, next } = await runWith(studioToken(), path === '/reports/42' ? 'PATCH' : 'GET', path)
    expect(res.status).toHaveBeenCalledWith(401)
    expect(next).not.toHaveBeenCalled()
  })
  it.each([
    ['another audience', { aud: 'shop:stage' }],
    ['an expired token', { exp: Date.now() / 1000 - 120 }],
    ['another scope', { scope: 'admin' }],
  ])('is a 401 for %s', async (_name, over) => {
    const { res, next } = await runWith(studioToken(over), 'GET', '/people')
    expect(res.status).toHaveBeenCalledWith(401)
    expect(next).not.toHaveBeenCalled()
  })
  it('is a 401 when the server has no Studio keys', async () => {
    state.studio.publicKeys = {}
    const { res } = await runWith(studioToken(), 'GET', '/people')
    expect(res.status).toHaveBeenCalledWith(401)
  })
  it('does not fall back to the session path for a bad EdDSA token', async () => {
    const { res, next, req } = await runWith(studioToken({ aud: 'x' }), 'GET', '/open')
    expect(res.status).toHaveBeenCalledWith(401)
    expect(next).not.toHaveBeenCalled()
    expect(req.user).toBeUndefined()
  })
  it('leaves an ordinary session token on an x-studio operation to the session path', async () => {
    const { next, req } = await runWith(studioToken({}, 'HS256'), 'GET', '/people')
    expect(next).toHaveBeenCalledWith()
    expect((req.user as { acc: string }).acc).toBe('acc-1')
  })
})

describe('sessionRoles staff guard (RFC 0149 §7)', () => {
  type Auth = { staffAccountIds: string[]; staffGuard?: (s: { acc: string; email: string }) => Promise<boolean> }
  const auth = () => (config as unknown as { auth: Auth }).auth
  beforeEach(() => Object.assign(auth(), { staffAccountIds: ['acc-1'], staffGuard: undefined }))

  it('gives staff to an account on the list when there is no guard, as before', async () => {
    expect(await sessionRoles(['member'], 'acc-1', 'a@x.com')).toEqual(['member', 'staff'])
    expect(await sessionRoles([], 'acc-2', 'b@x.com')).toEqual([])
  })
  it('asks the guard with the account and email, and gives staff only when it agrees', async () => {
    const guard = vi.fn(async () => true)
    auth().staffGuard = guard
    expect(await sessionRoles([], 'acc-1', 'a@x.com')).toEqual(['staff'])
    expect(guard).toHaveBeenCalledWith({ acc: 'acc-1', email: 'a@x.com' })
    auth().staffGuard = async () => false
    expect(await sessionRoles([], 'acc-1', 'a@x.com')).toEqual([])
  })
  it('withholds staff when the guard fails, and never asks it for an account off the list', async () => {
    auth().staffGuard = async () => {
      throw new Error('cognito down')
    }
    expect(await sessionRoles(['member'], 'acc-1', 'a@x.com')).toEqual(['member'])
    const guard = vi.fn(async () => true)
    auth().staffGuard = guard
    await sessionRoles([], 'acc-2', 'b@x.com')
    expect(guard).not.toHaveBeenCalled()
  })
})
