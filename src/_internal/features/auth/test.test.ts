import { beforeEach, describe, expect, it, vi } from 'vitest'
import { HttpResponse, TestDto, TestRequest } from '@/generated'
import signInForTest from './test'

const state = vi.hoisted(() => ({ env: 'dev' }))

vi.mock('@/config', () => ({
  get config() {
    return { env: state.env, authTokenSecret: 'test-secret', auth: { sessionTtlSeconds: 3600 } }
  },
}))
vi.mock('@/features', () => ({
  getOrCreateAccount: async () => ({ id: 'a1', firstName: 'Ada', lastName: 'L' }),
}))
vi.mock('@internal/features/access', () => ({
  addAccountToRole: vi.fn(),
  resolveSessionRoles: async () => ['admin'],
}))
vi.mock('@internal/features/services', () => ({ activeServices: () => ['notifications'] }))

const request = (body: TestRequest['body']) => ({ body }) as TestRequest

describe('POST /auth/test', () => {
  beforeEach(() => {
    state.env = 'dev'
  })

  it('returns the active services with the token, like a real sign-in', async () => {
    const res = (await signInForTest(request({ email: 'a@x.io' }))) as TestDto
    expect(res.token).toEqual(expect.any(String))
    expect(res.services).toEqual(['notifications'])
  })

  it('is refused outside dev', async () => {
    state.env = 'prod'
    const res = (await signInForTest(request({ email: 'a@x.io' }))) as HttpResponse
    expect(res.status).toBe(401)
  })
})
