import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { guardedGetJson } from './lib/safe-fetch'

// RFC 0153 §10.3 — the client-document fetch, against a local server (loopback allowed only where the
// test says so) and a resolver that lies.

let server: http.Server
let base = ''

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/doc') return res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}')
    if (req.url === '/redirect') return res.writeHead(302, { location: '/doc' }).end()
    if (req.url === '/html') return res.writeHead(200, { 'content-type': 'text/html' }).end('<p>hi</p>')
    if (req.url === '/big')
      return res.writeHead(200, { 'content-type': 'application/json' }).end(`"${'x'.repeat(10_000)}"`)
    if (req.url === '/slow') return setTimeout(() => res.writeHead(200).end('{}'), 500)
    res.writeHead(404).end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

const options = { maxBytes: 5120, timeoutMs: 300, allowLoopback: true }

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
    await expect(guardedGetJson(`${base}/slow`, options)).rejects.toThrow('took longer')
  })
  it('refuses a name that resolves to a private address, checked at connect', async () => {
    const lying = ((_host: string, _opts: unknown, cb: (e: null, a: { address: string; family: number }[]) => void) =>
      cb(null, [{ address: '169.254.169.254', family: 4 }])) as never
    await expect(
      guardedGetJson('https://metadata.example.test/doc', { ...options, allowLoopback: false, resolve: lying })
    ).rejects.toThrow("isn't public")
  })
  it('refuses credentials and odd ports', async () => {
    await expect(guardedGetJson('https://u:p@example.test/doc', { ...options, allowLoopback: false })).rejects.toThrow(
      'credentials'
    )
    await expect(guardedGetJson('https://example.test:8443/doc', { ...options, allowLoopback: false })).rejects.toThrow(
      'default https port'
    )
  })
})
