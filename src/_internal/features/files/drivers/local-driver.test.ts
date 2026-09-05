import fs from 'fs/promises'
import path from 'path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// `vi.hoisted` runs before the mock factories, which is the only way they can share a value
// with the test body — a plain `const` up here is still in its temporal dead zone by then.
const { localDir } = vi.hoisted(() => ({
  localDir: `${process.env.TMPDIR ?? '/tmp'}/sapilon-files-test-${process.pid}`,
}))

vi.mock('@/config', () => ({
  config: {
    region: 'eu-west-1',
    authTokenSecret: 'test-secret',
    files: { mode: 'local', appKey: 'app', localDir, urlTtlSeconds: 900, maxSizeMb: 25 },
  },
}))

import { LOCAL_FILES_ROUTE, LocalFilesDriver, signLocalToken, verifyLocalToken } from './local-driver'

const driver = new LocalFilesDriver()
const key = 'app/private/file-id/receipt.pdf'

beforeAll(async () => {
  await fs.mkdir(localDir, { recursive: true })
})
afterAll(async () => {
  await fs.rm(localDir, { recursive: true, force: true })
})

describe('LocalFilesDriver', () => {
  it('round-trips an object: put → exists → delete', async () => {
    expect(await driver.exists(key)).toBe(false)

    await driver.put(key, Buffer.from('hello'), 'application/pdf')
    expect(await driver.exists(key)).toBe(true)
    expect(await fs.readFile(path.join(localDir, key), 'utf-8')).toBe('hello')

    await driver.delete(key)
    expect(await driver.exists(key)).toBe(false)
  })

  it('issues a relative, signed upload URL that pins the content type', async () => {
    const { url, headers } = await driver.presignPut(key, 'application/pdf', 5)

    expect(url.startsWith(`${LOCAL_FILES_ROUTE}/${encodeURIComponent(key)}?`)).toBe(true)
    expect(headers).toEqual({ 'Content-Type': 'application/pdf' })

    // Never a placeholder: the URL must actually carry a verifiable signature.
    const query = new URLSearchParams(url.split('?')[1])
    expect(verifyLocalToken('put', key, Number(query.get('expires')), query.get('token') ?? '')).toBe(true)
  })

  it('serves public objects from a stable URL with no signature', () => {
    expect(driver.publicUrl(key)).toBe(`${LOCAL_FILES_ROUTE}/${encodeURIComponent(key)}`)
  })

  it('refuses a key that would climb out of the data directory', () => {
    expect(() => driver.pathFor('../../etc/passwd')).toThrow(/outside the data directory/)
  })
})

describe('local URL signatures', () => {
  const expires = Math.floor(Date.now() / 1000) + 900

  it('accepts only the operation and key it was signed for', () => {
    const token = signLocalToken('get', key, expires)
    expect(verifyLocalToken('get', key, expires, token)).toBe(true)
    expect(verifyLocalToken('put', key, expires, token)).toBe(false)
    expect(verifyLocalToken('get', 'app/private/other/x.pdf', expires, token)).toBe(false)
  })

  it('rejects an expired or malformed token', () => {
    const past = Math.floor(Date.now() / 1000) - 1
    expect(verifyLocalToken('get', key, past, signLocalToken('get', key, past))).toBe(false)
    expect(verifyLocalToken('get', key, expires, '')).toBe(false)
    expect(verifyLocalToken('get', key, Number.NaN, signLocalToken('get', key, expires))).toBe(false)
  })
})
