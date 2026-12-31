import http from 'node:http'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { guardedGetJson, SafeFetchError } from './lib/safe-fetch'

// RFC 0153 §10.3 — the client-document fetch, against a local server (loopback allowed only where the
// test says so) and a resolver that lies.

let server: http.Server
let base = ''

/** Answers that send a byte every 20 ms and never end. */
const ENDLESS: Record<string, [number, http.OutgoingHttpHeaders]> = {
  '/endless-html': [200, { 'content-type': 'text/html' }],
  '/endless-redirect': [302, { location: '/doc' }],
  '/endless-json': [200, { 'content-type': 'application/json' }],
}
/** How many of those are still being sent: one stops when its connection closes. */
let stillSending = 0

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/doc') return res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
    if (req.url === '/redirect') return res.writeHead(302, { location: '/doc' }).end()
    if (req.url === '/html') return res.writeHead(200, { 'content-type': 'text/html' }).end('<p>hi</p>')
    if (req.url === '/big')
      return res.writeHead(200, { 'content-type': 'application/json' }).end(`"${'x'.repeat(10_000)}"`)
    if (req.url === '/slow') return setTimeout(() => res.writeHead(200).end('{}'), 500)
    if (req.url && req.url in ENDLESS) {
      stillSending++
      res.writeHead(...ENDLESS[req.url])
      const sending = setInterval(() => res.write(' '), 20)
      return res.on('close', () => {
        clearInterval(sending)
        stillSending--
      })
    }
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(
  () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
)

const options = { maxBytes: 5120, timeoutMs: 3000, allowLoopback: true }
const hurried = { ...options, timeoutMs: 300 }
const lying = ((_host: string, _opts: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) =>
  cb(null, [{ address: '169.254.169.254', family: 4 }])) as never

describe('guardedGetJson', () => {
  it('reads a JSON document', async () => {
    expect(await guardedGetJson(`${base}/doc`, options)).toMatchObject({ status: 200, json: { ok: true } })
  })
  it('refuses http and loopback unless allowed', async () => {
    await expect(guardedGetJson(`${base}/doc`, { ...options, allowLoopback: false })).rejects.toThrow('must be https')
  })
  it('follows no redirect', async () => {
    await expect(guardedGetJson(`${base}/redirect`, options)).rejects.toThrow('redirects are not followed')
  })
  it('refuses what is not JSON, too large or too slow', async () => {
    await expect(guardedGetJson(`${base}/html`, options)).rejects.toThrow('is not JSON')
    await expect(guardedGetJson(`${base}/big`, options)).rejects.toThrow('larger than')
    await expect(guardedGetJson(`${base}/slow`, hurried)).rejects.toThrow('took longer')
  })
  it.each([
    ['/endless-html', 'is not JSON'],
    ['/endless-redirect', 'redirects are not followed'],
  ])('reads no further once it has refused %s', async (path, reason) => {
    await expect(guardedGetJson(`${base}${path}`, options)).rejects.toThrow(reason)
    await vi.waitFor(() => expect(stillSending).toBe(0))
  })
  it('has one time limit for the whole fetch, from the lookup to the last byte', async () => {
    const silent = (() => undefined) as never
    const named = `${base.replace('127.0.0.1', 'localhost')}/doc`
    await expect(guardedGetJson(named, { ...hurried, resolve: silent })).rejects.toThrow('took longer')
    await expect(guardedGetJson(`${base}/endless-json`, hurried)).rejects.toThrow('took longer')
    await vi.waitFor(() => expect(stillSending).toBe(0))
  })
  it('refuses a name that resolves to a private address, checked at connect', async () => {
    await expect(
      guardedGetJson('https://metadata.example.test/doc', { ...options, allowLoopback: false, resolve: lying })
    ).rejects.toThrow("isn't public")
  })
  it('checks the address of a name the app already has a connection to', async () => {
    const url = `${base.replace('127.0.0.1', 'localhost')}/doc`
    await new Promise<void>((resolve, reject) =>
      http.get(url, (res) => res.resume().on('end', resolve)).on('error', reject)
    )
    // Node's shared agent keeps that connection open, and hands it out again without a lookup.
    await vi.waitFor(() => {
      const idle = Object.keys(http.globalAgent.freeSockets)
      expect(idle.some((name) => name.startsWith(`${new URL(url).host}:`))).toBe(true)
    })
    await expect(guardedGetJson(url, { ...options, resolve: lying })).rejects.toThrow("isn't public")
  })
  it('refuses credentials and odd ports', async () => {
    await expect(guardedGetJson('https://u:p@example.test/doc', { ...options, allowLoopback: false })).rejects.toThrow(
      'credentials'
    )
    await expect(guardedGetJson('https://example.test:8443/doc', { ...options, allowLoopback: false })).rejects.toThrow(
      'default https port'
    )
  })

  // Node connects to an IP address in the URL without calling the socket's lookup, so it has to be
  // refused before the request. Making one throws here: no address below is ever connected to.
  describe('an IP address in the URL', () => {
    const strict = { ...options, allowLoopback: false }
    beforeEach(() => {
      vi.spyOn(https, 'request').mockImplementation(() => {
        throw new Error('a request was made')
      })
    })
    afterEach(() => vi.restoreAllMocks())

    it.each([
      ['a private IPv4 address', 'https://10.0.0.5/doc', '10.0.0.5'],
      ['a private IPv6 address', 'https://[fd00::5]/doc', 'fd00::5'],
      ['IPv4 loopback', 'https://127.0.0.1/doc', '127.0.0.1'],
      ['IPv6 loopback', 'https://[::1]/doc', '::1'],
      // `new URL()` rewrites the IPv4 part to hex.
      ['an IPv4 address inside an IPv6 one', 'https://[::ffff:10.0.0.5]/doc', '::ffff:a00:5'],
    ])('refuses %s', async (_kind, url, address) => {
      const refusal = guardedGetJson(url, strict)
      await expect(refusal).rejects.toBeInstanceOf(SafeFetchError)
      await expect(refusal).rejects.toThrow(`${address} is an address that isn't public`)
    })
    it.each(['https://8.8.8.8/doc', 'https://[2606:4700:4700::1111]/doc', 'https://example.test/doc'])(
      'goes on to request %s',
      (url) => expect(guardedGetJson(url, strict)).rejects.toThrow('a request was made')
    )
  })
})
