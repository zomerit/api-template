import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ allowed: true, calls: [] as unknown[] }))

vi.mock('@/app', () => ({ logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() } }))
vi.mock('@/config', () => ({ config: { auth: { staffAccountIds: ['staff-1'] } } }))
vi.mock('@internal/features/access', () => ({
  isAccessEnabled: () => true,
  canAccount: vi.fn(async () => state.allowed),
}))
vi.mock('@/generated', async () => {
  const { HttpResponse } = await import('../http-core')
  return {
    HttpResponse,
    openapi: {
      paths: {
        '/api/reports/{id}': {
          get: { operationId: 'reports/get-report', 'x-access': { action: 'view', resource: 'report/{id}' } },
        },
        '/api/staff/things': { get: { operationId: 'staff/list-things', 'x-roles': ['staff'] } },
        '/api/notes/{id}': { get: { operationId: 'notes/get-note' } },
      },
    },
    handlers: {
      'reports/get-report': async (req: { params: { id: string } }) => {
        state.calls.push(req)
        return { id: req.params.id }
      },
      'staff/list-things': async () => [],
      'notes/get-note': async (req: { params: { id: string } }) =>
        req.params.id === 'mine'
          ? { id: 'mine' }
          : new HttpResponse(404, { body: { message: 'Note not found', code: 'not_found' } }),
    },
  }
})

import { canAccount } from '@internal/features/access'
import { invokeOperation } from './invoke-operation'

const session = {
  acc: 'acc-1',
  email: 'a@x.test',
  firstName: 'A',
  lastName: 'B',
  sub: 's',
  sid: 'mcp:1',
  createdAt: 0,
  expiresAt: 0,
  roles: [],
}

describe('invokeOperation', () => {
  beforeEach(() => {
    state.allowed = true
    state.calls = []
  })

  it('runs an allowed operation as the person, with its params', async () => {
    expect(await invokeOperation('reports/get-report', { method: 'GET', params: { id: '42' } }, session)).toEqual({
      ok: true,
      status: 200,
      data: { id: '42' },
    })
    expect(canAccount).toHaveBeenCalledWith('acc-1', 'view', 'report/42')
    expect(state.calls[0]).toMatchObject({ user: { acc: 'acc-1' }, params: { id: '42' } })
  })

  it('refuses what x-access refuses, before the handler runs', async () => {
    state.allowed = false
    expect(await invokeOperation('reports/get-report', { method: 'GET', params: { id: '42' } }, session)).toMatchObject(
      {
        ok: false,
        status: 403,
      }
    )
    expect(state.calls).toHaveLength(0)
  })

  it('refuses x-roles the session lacks — an MCP session is never staff by its token', async () => {
    expect(await invokeOperation('staff/list-things', { method: 'GET' }, session)).toMatchObject({
      ok: false,
      status: 403,
    })
  })

  it("passes on the handler's own refusal", async () => {
    expect(await invokeOperation('notes/get-note', { method: 'GET', params: { id: 'theirs' } }, session)).toEqual({
      ok: false,
      status: 404,
      message: 'Note not found',
      code: 'not_found',
    })
  })

  it('throws for an operation that does not exist', async () => {
    await expect(invokeOperation('nope/nothing', { method: 'GET' }, session)).rejects.toThrow('no operation')
  })
})
