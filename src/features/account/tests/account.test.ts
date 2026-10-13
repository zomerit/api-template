import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

// Contract tests for the Account feature — `GET/PATCH /account`, and the profile photo it keeps
// through the File service. They drive a *live* api (`npm run test:api`); a session comes from
// the dev-only `POST /auth/test`, which also creates the account row. Every test signs in as
// fresh accounts of its own, so none depends on another's data or on the order they run in.

// Set by scripts/test-api.sh to its own throwaway api. Never fall back to a guessed port: that
// api may belong to another app, and `/auth/test` would create accounts in its database.
const BASE_URL = process.env.TEST_BASE_URL
if (!BASE_URL) throw new Error('TEST_BASE_URL is not set — run these suites with `npm run test:api`')
const API = `${BASE_URL}/api`

// The smallest valid PNG: one transparent pixel.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
)

// The photo goes through the Files service (RFC 0127): with it off there is no photo to test, and
// a photo update is refused. `src/services.json` is the file the api itself reads; no file = legacy = on.
function filesOn(): boolean {
  try {
    const { services } = JSON.parse(readFileSync('src/services.json', 'utf8')) as { services?: string[] }
    return !!services?.includes('files')
  } catch {
    return true
  }
}
const FILES_ON = filesOn()

type Client = (method: string, path: string, body?: unknown) => Promise<{ status: number; data: any }>

let run = 0
async function signIn(): Promise<Client> {
  const email = `account-${Date.now()}-${run++}-${Math.floor(Math.random() * 1e6)}@example.test`
  const res = await fetch(`${API}/auth/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email }),
  })
  if (res.status !== 200) throw new Error(`Could not mint a test token (status ${res.status}) — is NODE_ENV=dev?`)
  const { token } = await res.json()

  return async (method, path, body) => {
    const r = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await r.text()
    let data: unknown = text
    try {
      data = JSON.parse(text)
    } catch {
      // Not JSON — keep the text.
    }
    return { status: r.status, data }
  }
}

/** Uploads `bytes` through the files feature, the way the browser does, and returns its id. */
async function upload(as: Client, bytes: Buffer, filename: string, contentType: string): Promise<string> {
  const created = await as('POST', '/files/uploads', { filename, contentType, sizeBytes: bytes.length })
  expect(created.status).toBe(200)
  const { fileId, uploadUrl, headers } = created.data
  const put = await fetch(new URL(uploadUrl, BASE_URL), { method: 'PUT', headers, body: new Uint8Array(bytes) })
  expect(put.status).toBeLessThan(300)
  const done = await as('POST', `/files/uploads/${fileId}/complete`, {})
  expect(done.status).toBe(200)
  return fileId
}

describe('Account API', () => {
  it('refuses a caller with no session', async () => {
    expect((await fetch(`${API}/account`)).status).toBe(401)
    const patch = await fetch(`${API}/account`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ firstName: 'Nope' }),
    })
    expect(patch.status).toBe(401)
  })

  describe('profile fields', () => {
    let a: Client
    beforeAll(async () => {
      a = await signIn()
    })

    it('reads a new account with no phone and no photo', async () => {
      const res = await a('GET', '/account')
      expect(res.status).toBe(200)
      expect(res.data).toMatchObject({ id: expect.any(String), email: expect.stringContaining('@') })
      expect(res.data.mobile ?? null).toBeNull()
      expect(res.data.photoUrl).toBeNull()
    })

    it('saves the name and phone, and reads them back', async () => {
      const res = await a('PATCH', '/account', { firstName: 'Ada', lastName: 'Lovelace', mobile: '+31 6 1234 5678' })
      expect(res.status).toBe(200)
      const read = await a('GET', '/account')
      expect(read.data).toMatchObject({ firstName: 'Ada', lastName: 'Lovelace', mobile: '+31 6 1234 5678' })
    })

    it('changes only the fields sent, and clears one sent as null', async () => {
      expect((await a('PATCH', '/account', { mobile: null })).status).toBe(200)
      const read = await a('GET', '/account')
      expect(read.data).toMatchObject({ firstName: 'Ada', lastName: 'Lovelace', mobile: null })
    })

    it('rejects a field of the wrong type', async () => {
      expect((await a('PATCH', '/account', { firstName: 42 })).status).toBe(400)
    })
  })

  describe.skipIf(FILES_ON)('profile photo with Files off', () => {
    it('refuses a photo and still reads and removes none', async () => {
      const a = await signIn()
      expect((await a('PATCH', '/account', { photoFileId: '00000000-0000-7000-8000-000000000000' })).status).toBe(400)
      expect((await a('PATCH', '/account', { photoFileId: null })).status).toBe(200)
      expect((await a('GET', '/account')).data.photoUrl).toBeNull()
    })
  })

  describe.skipIf(!FILES_ON)('profile photo', () => {
    it('sets a photo, serves it, and deletes it when replaced', async () => {
      const a = await signIn()
      const first = await upload(a, PNG, 'me.png', 'image/png')
      expect((await a('PATCH', '/account', { photoFileId: first })).status).toBe(200)

      const read = await a('GET', '/account')
      expect(read.data.photoUrl).toEqual(expect.any(String))
      const img = await fetch(new URL(read.data.photoUrl, BASE_URL))
      expect(img.status).toBe(200)
      expect(Buffer.from(await img.arrayBuffer()).equals(PNG)).toBe(true)

      const second = await upload(a, PNG, 'me-2.png', 'image/png')
      expect((await a('PATCH', '/account', { photoFileId: second })).status).toBe(200)
      // The replaced photo is gone, not just unlinked.
      const urls = await a('POST', '/files/urls', { fileIds: [first, second] })
      expect(Object.keys(urls.data.urls)).toEqual([second])
    })

    it('removes the photo when sent null', async () => {
      const a = await signIn()
      const photo = await upload(a, PNG, 'me.png', 'image/png')
      await a('PATCH', '/account', { photoFileId: photo })

      expect((await a('PATCH', '/account', { photoFileId: null })).status).toBe(200)
      expect((await a('GET', '/account')).data.photoUrl).toBeNull()
      const urls = await a('POST', '/files/urls', { fileIds: [photo] })
      expect(urls.data.urls).toEqual({})
    })

    it("refuses another account's file, and leaves both accounts as they were", async () => {
      const [a, b] = await Promise.all([signIn(), signIn()])
      const bPhoto = await upload(b, PNG, 'b.png', 'image/png')
      await b('PATCH', '/account', { photoFileId: bPhoto })

      const res = await a('PATCH', '/account', { photoFileId: bPhoto })
      expect(res.status).toBe(400)
      expect((await a('GET', '/account')).data.photoUrl).toBeNull()
      expect((await b('GET', '/account')).data.photoUrl).toEqual(expect.any(String))
    })

    it('answers an unknown file the same as a foreign one', async () => {
      const a = await signIn()
      const res = await a('PATCH', '/account', { photoFileId: '00000000-0000-7000-8000-000000000000' })
      expect(res.status).toBe(400)
    })

    it('never shows a file planted on the photo slot by another account', async () => {
      const [a, b] = await Promise.all([signIn(), signIn()])
      const aId = (await a('GET', '/account')).data.id
      // The upload endpoint lets a client name any entity — B binds its own file to A's photo.
      const created = await b('POST', '/files/uploads', {
        filename: 'planted.png',
        contentType: 'image/png',
        sizeBytes: PNG.length,
        entity: { table: 'accounts.photo', id: aId },
      })
      const { fileId, uploadUrl, headers } = created.data
      await fetch(new URL(uploadUrl, BASE_URL), { method: 'PUT', headers, body: PNG })
      await b('POST', `/files/uploads/${fileId}/complete`, {})

      expect((await a('GET', '/account')).data.photoUrl).toBeNull()
    })

    it('refuses a file that is not a raster image', async () => {
      const a = await signIn()
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
      const file = await upload(a, svg, 'me.svg', 'image/svg+xml')
      const res = await a('PATCH', '/account', { photoFileId: file })
      expect(res.status).toBe(400)
      expect((await a('GET', '/account')).data.photoUrl).toBeNull()
    })

    it('rejects a photo id that is not a uuid', async () => {
      const a = await signIn()
      expect((await a('PATCH', '/account', { photoFileId: 'not-a-uuid' })).status).toBe(400)
    })
  })
})
