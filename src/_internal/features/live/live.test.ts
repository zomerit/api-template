import { generateKeyPairSync } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'

const svc = vi.hoisted(() => ({ on: true }))
vi.mock('@/app', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/config', () => ({ config: { ssmParams: {}, region: 'eu-central-1', env: 'test', projectName: 'acme' } }))
vi.mock('../services', () => ({
  requireService: (key: string, where: string) => {
    if (!svc.on) throw Object.assign(new Error(`${key} off: ${where}`), { code: 'service_off' })
  },
}))

import { authorizeChannel, defineChannel, matchChannel, setChannelsForTests } from './channels'
import { liveConfig, setLiveConfigForTests } from './config'
import { attachLiveSocket } from './local-server'
import { live, setLiveFetchForTests } from './publish'
import { signTicket, verifyTicket } from './ticket'

const req = (acc: string) => ({ user: { acc } }) as Parameters<typeof authorizeChannel>[0]

describe('channels (RFC 0134 §5)', () => {
  beforeEach(() =>
    setChannelsForTests([
      defineChannel('board/:id', (_r, { id }) => id === '42'),
      defineChannel('broken/:id', () => {
        throw new Error('db down')
      }),
    ])
  )

  it('matches segment by segment', () => {
    expect(matchChannel('board/:id', 'board/42')).toEqual({ id: '42' })
    expect(matchChannel('board/:id', 'board/42/x')).toBeNull()
    expect(matchChannel('board/:id', 'list/42')).toBeNull()
  })

  it('allows what a rule allows, `me` always, and nothing else', async () => {
    expect(await authorizeChannel(req('a1'), 'board/42')).toBe('board/42')
    expect(await authorizeChannel(req('a1'), 'board/7')).toBeNull()
    expect(await authorizeChannel(req('a1'), 'me')).toBe('user/a1')
    expect(await authorizeChannel(req('a1'), 'user/a2')).toBeNull()
    expect(await authorizeChannel(req('a1'), 'unknown/1')).toBeNull()
    expect(await authorizeChannel(req('a1'), 'broken/1')).toBeNull()
    expect(await authorizeChannel(req('a1'), 'board/<script>')).toBeNull()
  })

  it('refuses bad patterns', () => {
    expect(() => defineChannel('a/b/c/d/e', () => true)).toThrow()
    expect(() => defineChannel('board/:id!', () => true)).toThrow()
  })
})

describe('tickets', () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')

  it('verifies its own, and refuses tampered, expired or foreign ones', () => {
    const { ticket } = signTicket(privateKey, 'a1', ['board/42'])
    expect(verifyTicket(publicKey, ticket)).toMatchObject({ sub: 'a1', ch: ['board/42'] })
    const [h, , sig] = ticket.split('.')
    const forged = Buffer.from(JSON.stringify({ sub: 'a1', ch: ['board/7'], exp: 9e9 })).toString('base64url')
    expect(verifyTicket(publicKey, `${h}.${forged}.${sig}`)).toBeNull()
    expect(verifyTicket(publicKey, signTicket(privateKey, 'a1', [], Date.now() - 3_600_000).ticket)).toBeNull()
    expect(verifyTicket(generateKeyPairSync('ed25519').publicKey, ticket)).toBeNull()
  })
})

describe('publish', () => {
  beforeEach(() => {
    svc.on = true
    setLiveConfigForTests(undefined)
  })

  it('signs a POST to the Event API, and never throws when it fails', async () => {
    process.env.AWS_ACCESS_KEY_ID = 'AKIATEST'
    process.env.AWS_SECRET_ACCESS_KEY = 'secret'
    const calls: { url: string; init: RequestInit }[] = []
    setLiveFetchForTests(async (url, init) => {
      calls.push({ url: String(url), init: init! })
      return new Response('', { status: 500 })
    })
    setLiveConfigForTests({ transport: 'appsync', httpUrl: 'https://abc.appsync-api.eu-central-1.amazonaws.com' })
    await live.publish('board/42', { type: 'changed' })
    expect(calls[0].url).toBe('https://abc.appsync-api.eu-central-1.amazonaws.com/event')
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      channel: '/live/board/42',
      events: ['{"type":"changed"}'],
    })
    expect(String((calls[0].init.headers as Record<string, string>).authorization)).toMatch(/^AWS4-HMAC-SHA256 /)
    setLiveFetchForTests(undefined)
  })

  it('throws for code mistakes, and while the service is off', async () => {
    await expect(live.publish('bad channel!', {})).rejects.toThrow(/can't be a channel/)
    await expect(live.publish('board/1', { blob: 'x'.repeat(9000) })).rejects.toThrow(/8 KB/)
    svc.on = false
    await expect(live.publish('board/1', {})).rejects.toMatchObject({ code: 'service_off' })
  })
})

describe('the local socket (AppSync protocol subset)', () => {
  let server: http.Server
  let url: string

  beforeAll(async () => {
    setLiveConfigForTests(undefined)
    server = http.createServer()
    attachLiveSocket(server)
    await new Promise<void>((resolve) => server.listen(0, resolve))
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/_live/socket`
  })
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

  function connect(ticket: string): Promise<{ ws: WebSocket; next: () => Promise<Record<string, unknown>> }> {
    const header = Buffer.from(JSON.stringify({ Authorization: ticket })).toString('base64url')
    const ws = new WebSocket(url, ['aws-appsync-event-ws', `header-${header}`])
    const queue: Record<string, unknown>[] = []
    const waiters: ((m: Record<string, unknown>) => void)[] = []
    ws.on('message', (raw) => {
      const message = JSON.parse(String(raw))
      const waiter = waiters.shift()
      if (waiter) waiter(message)
      else queue.push(message)
    })
    const next = () =>
      new Promise<Record<string, unknown>>((resolve) =>
        queue.length ? resolve(queue.shift()!) : waiters.push(resolve)
      )
    return new Promise((resolve) => ws.on('open', () => resolve({ ws, next })))
  }

  it('delivers to an allowed subscription, and refuses a channel the ticket does not name', async () => {
    svc.on = true
    const { ticket } = signTicket(liveConfig().privateKey, 'a1', ['board/42'])
    const { ws, next } = await connect(ticket)
    ws.send(JSON.stringify({ type: 'connection_init' }))
    expect(await next()).toMatchObject({ type: 'connection_ack' })
    ws.send(JSON.stringify({ type: 'subscribe', id: 's1', channel: '/live/board/42' }))
    expect(await next()).toEqual({ type: 'subscribe_success', id: 's1' })
    ws.send(JSON.stringify({ type: 'subscribe', id: 's2', channel: '/live/board/7' }))
    expect(await next()).toMatchObject({ type: 'subscribe_error', id: 's2' })
    await live.publish('board/42', { type: 'card-moved' })
    expect(await next()).toEqual({ type: 'data', id: 's1', event: '{"type":"card-moved"}' })
    ws.send(JSON.stringify({ type: 'unsubscribe', id: 's1' }))
    expect(await next()).toEqual({ type: 'unsubscribe_success', id: 's1' })
    ws.close()
  })
})
