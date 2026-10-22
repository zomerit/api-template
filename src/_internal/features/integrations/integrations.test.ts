import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/config', () => ({
  config: {
    sapilon: {
      isConfigured: true,
      key: 'sap_key_live_TESTVECTOR0123456789abcdefghij',
      apiUrl: 'https://api.sapilon.test',
    },
  },
}))

import { config } from '@/config'
import {
  adminConsentUrl,
  connectUrl,
  disconnect,
  disconnectAll,
  grantedScopes,
  isConnected,
  request,
  setFetchForTests,
} from './client'
import { clearEventHandlersForTests, handleEvent, on, signEvent, verifyEventSignature } from './events'
import { IntegrationError } from './errors'

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' }, ...init })
const KEY = config.sapilon.key

let fetchMock: ReturnType<typeof vi.fn>
beforeEach(() => {
  fetchMock = vi.fn()
  setFetchForTests(fetchMock as unknown as typeof fetch)
  ;(config.sapilon as { isConfigured: boolean }).isConfigured = true
})
afterEach(() => {
  setFetchForTests(undefined)
  clearEventHandlersForTests()
})

describe('request', () => {
  it('posts the envelope to the gateway with the Sapilon key and returns the provider’s answer', async () => {
    fetchMock.mockResolvedValue(
      json({ ok: true, ts: '1' }, { headers: { 'content-type': 'application/json', 'set-cookie': 'x=1' } })
    )
    const res = await request('slack', {
      method: 'POST',
      path: '/chat.postMessage',
      body: { channel: '#a', text: 'hi' },
    })
    expect(res).toEqual({ status: 200, headers: { 'content-type': 'application/json' }, body: { ok: true, ts: '1' } })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.sapilon.test/api/integrations/v1/slack/request')
    expect(init.headers.Authorization).toBe(`Bearer ${KEY}`)
    expect(JSON.parse(init.body)).toEqual({
      method: 'POST',
      path: '/chat.postMessage',
      body: { channel: '#a', text: 'hi' },
    })
  })

  it('returns a provider error as a normal answer', async () => {
    fetchMock.mockResolvedValue(json({ error: 'nope' }, { status: 404 }))
    expect((await request('stripe', { method: 'GET', path: '/customers/x' })).status).toBe(404)
  })

  it('throws IntegrationError with the gateway’s code when x-sapilon-error is set', async () => {
    fetchMock.mockResolvedValue(
      json(
        { error: { code: 'integration_not_connected', message: 'Slack is not connected' } },
        { status: 404, headers: { 'x-sapilon-error': '1', 'content-type': 'application/json' } }
      )
    )
    await expect(request('slack', { method: 'GET', path: '/users.list' })).rejects.toMatchObject({
      name: 'IntegrationError',
      code: 'integration_not_connected',
      status: 404,
    })
  })

  it('carries Retry-After on a rate limit', async () => {
    fetchMock.mockResolvedValue(
      json(
        { error: { code: 'rate_limited', message: 'slow down' } },
        { status: 429, headers: { 'x-sapilon-error': '1', 'retry-after': '7', 'content-type': 'application/json' } }
      )
    )
    await expect(request('slack', { method: 'GET', path: '/users.list' })).rejects.toMatchObject({
      retryAfterSeconds: 7,
    })
  })

  it('returns text and binary bodies in kind', async () => {
    fetchMock.mockResolvedValueOnce(new Response('hello', { headers: { 'content-type': 'text/plain' } }))
    expect((await request('dropbox', { method: 'POST', path: '/2/files/download' })).body).toBe('hello')
    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'application/pdf' } })
    )
    expect(Buffer.isBuffer((await request('dropbox', { method: 'POST', path: '/2/files/download' })).body)).toBe(true)
  })

  it('says so, without a network call, when the environment has no Sapilon key', async () => {
    ;(config.sapilon as { isConfigured: boolean }).isConfigured = false
    await expect(request('slack', { method: 'GET', path: '/x' })).rejects.toBeInstanceOf(IntegrationError)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('isConnected', () => {
  it('reads the gateway once a minute and caches the answer', async () => {
    fetchMock.mockResolvedValue(json({ connected: [{ key: 'slack', accountLabel: 'Acme' }] }))
    expect(await isConnected('slack')).toBe(true)
    expect(await isConnected('stripe')).toBe(false)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('is false, not an error, when the gateway is down or the environment has no key', async () => {
    fetchMock.mockRejectedValue(new Error('down'))
    expect(await isConnected('slack')).toBe(false)
    ;(config.sapilon as { isConfigured: boolean }).isConfigured = false
    expect(await isConnected('slack')).toBe(false)
  })
})

// The control plane's `event-signature.test.ts` pins this same vector, computed independently.
describe('event signature', () => {
  const BODY = '{"id":"e1","integration":"slack","type":"app_mention","payload":{"x":1}}'
  const TS = 1790942400
  const EXPECTED = 'v1=105bd8d8edf517b122e59ea78027992d55609458d81cff3a076c999781d03a2a'

  it('matches the control plane’s algorithm byte for byte', () => {
    expect(signEvent(KEY, TS, BODY)).toBe(EXPECTED)
  })
  it('rejects a tampered body, another key, and a stale timestamp', () => {
    expect(verifyEventSignature(KEY, TS, BODY, EXPECTED, TS * 1000)).toBe(true)
    expect(verifyEventSignature(KEY, TS, BODY + ' ', EXPECTED, TS * 1000)).toBe(false)
    expect(verifyEventSignature('other', TS, BODY, EXPECTED, TS * 1000)).toBe(false)
    expect(verifyEventSignature(KEY, TS, BODY, EXPECTED, TS * 1000 + 301_000)).toBe(false)
  })
})

describe('events route', () => {
  const envelope = {
    id: 'e1',
    integration: 'slack',
    type: 'app_mention',
    receivedAt: '2026-10-02T10:00:00.000Z',
    payload: { text: 'hi' },
  }

  function call(
    over: { body?: object; headers?: Record<string, string | undefined>; sign?: boolean; key?: string } = {}
  ) {
    const raw = JSON.stringify(over.body ?? envelope)
    const ts = Math.floor(Date.now() / 1000)
    const headers: Record<string, string | undefined> = {
      'x-sapilon-timestamp': String(ts),
      'x-sapilon-signature': over.sign === false ? undefined : signEvent(over.key ?? KEY, ts, raw),
      ...over.headers,
    }
    const res = {
      statusCode: 0,
      status(c: number) {
        this.statusCode = c
        return this
      },
      end() {
        return this
      },
    }
    const req = {
      rawBody: Buffer.from(raw),
      body: over.body ?? envelope,
      params: { key: 'slack' },
      header: (n: string) => headers[n.toLowerCase()],
    }
    return handleEvent(req as never, res as never).then(() => res.statusCode)
  }

  it('verifies the signature and runs the handlers for that event type', async () => {
    const seen = vi.fn()
    on('slack', 'app_mention', seen)
    expect(await call()).toBe(204)
    expect(seen).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'e1',
        type: 'app_mention',
        payload: { text: 'hi' },
        receivedAt: new Date('2026-10-02T10:00:00.000Z'),
      })
    )
  })
  it('401 for a bad or missing signature, and never runs a handler', async () => {
    const seen = vi.fn()
    on('slack', 'app_mention', seen)
    expect(await call({ key: 'wrong' })).toBe(401)
    expect(await call({ sign: false })).toBe(401)
    expect(seen).not.toHaveBeenCalled()
  })
  it('204 for an event type nobody handles', async () => {
    on('slack', 'message', vi.fn())
    expect(await call()).toBe(204)
  })
  it('500 when a handler throws, so Sapilon retries', async () => {
    on('slack', 'app_mention', () => {
      throw new Error('boom')
    })
    expect(await call()).toBe(500)
  })
  it('404 where the environment has no Sapilon key', async () => {
    ;(config.sapilon as { isConfigured: boolean }).isConfigured = false
    expect(await call()).toBe(404)
  })
  it('an unsubscribed handler is not called', async () => {
    const seen = vi.fn()
    const off = on('slack', 'app_mention', seen)
    off()
    expect(await call()).toBe(204)
    expect(seen).not.toHaveBeenCalled()
  })
})

describe('end users', () => {
  const endUser = 'user/1'

  it('sends the end user with a request, and nothing without one', async () => {
    fetchMock.mockResolvedValue(json({ id: 1 }))
    await request('zoom', { method: 'GET', path: '/users/me' }, { endUser })
    await request('zoom', { method: 'GET', path: '/users/me' })
    expect(fetchMock.mock.calls[0][1].headers['X-Sapilon-End-User']).toBe(endUser)
    expect(fetchMock.mock.calls[1][1].headers['X-Sapilon-End-User']).toBeUndefined()
  })

  it('asks for the consent URL and returns it', async () => {
    fetchMock.mockResolvedValue(json({ url: 'https://zoom.us/oauth/authorize?x=1' }))
    expect(await connectUrl('zoom', { endUser, scopes: ['meeting:write:meeting'], returnTo: '/settings' })).toBe(
      'https://zoom.us/oauth/authorize?x=1'
    )
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.sapilon.test/api/integrations/v1/zoom/connect')
    expect(JSON.parse(init.body)).toEqual({ endUser, scopes: ['meeting:write:meeting'], returnTo: '/settings' })
  })

  it('asks for the admin consent URL', async () => {
    fetchMock.mockResolvedValue(json({ url: 'https://login.microsoftonline.com/x' }))
    expect(await adminConsentUrl('microsoft-teams', { endUser })).toBe('https://login.microsoftonline.com/x')
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ endUser, adminConsent: true })
  })

  it('reads whether a person is connected and their scopes, without caching', async () => {
    fetchMock.mockResolvedValueOnce(json({ connected: false, expired: false, scopes: [], accountLabel: null }))
    expect(await isConnected('zoom', { endUser })).toBe(false)
    fetchMock.mockResolvedValueOnce(json({ connected: true, expired: false, scopes: ['a'], accountLabel: 'x' }))
    expect(await isConnected('zoom', { endUser })).toBe(true)
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.sapilon.test/api/integrations/v1/zoom/end-users/user%2F1')
    fetchMock.mockResolvedValueOnce(json({ connected: true, expired: false, scopes: ['a'], accountLabel: 'x' }))
    expect(await grantedScopes('zoom', { endUser })).toEqual(['a'])
  })

  it('disconnects one integration, or all of a person’s', async () => {
    fetchMock.mockImplementation(async () => json({ disconnected: true }))
    await disconnect('zoom', { endUser })
    await disconnectAll({ endUser })
    expect(fetchMock.mock.calls.map(([url, init]) => `${init.method} ${url}`)).toEqual([
      'DELETE https://api.sapilon.test/api/integrations/v1/zoom/end-users/user%2F1',
      'DELETE https://api.sapilon.test/api/integrations/v1/end-users/user%2F1',
    ])
  })

  it('throws IntegrationError with the admin consent link when consent is required', async () => {
    fetchMock.mockResolvedValue(
      json(
        {
          error: {
            code: 'integration_consent_required',
            message: 'needs admin',
            adminConsentUrl: 'https://admin.test/c',
          },
        },
        { status: 403, headers: { 'content-type': 'application/json', 'x-sapilon-error': '1' } }
      )
    )
    const err = await request('microsoft-teams', { method: 'GET', path: '/me/onlineMeetings' }, { endUser }).catch(
      (e) => e
    )
    expect(err).toBeInstanceOf(IntegrationError)
    expect(err).toMatchObject({ code: 'integration_consent_required', adminConsentUrl: 'https://admin.test/c' })
  })

  it('throws the gateway’s error when connect fails', async () => {
    fetchMock.mockResolvedValue(json({ error: { code: 'invalid_request', message: 'bad returnTo' } }, { status: 400 }))
    await expect(connectUrl('zoom', { endUser, returnTo: 'https://evil.test' })).rejects.toMatchObject({
      code: 'invalid_request',
      status: 400,
    })
  })
})
