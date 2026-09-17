import express from 'express'
import fs from 'fs/promises'
import request from 'supertest'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { localDir, filesConfig, state } = vi.hoisted(() => {
  const filesConfig = {
    mode: 'local' as 'local' | 's3',
    provisionedEnv: false,
    appKey: 'my-app',
    maxSizeMb: 25,
    localDir: `${process.env.TMPDIR ?? '/tmp'}/app-files-routes-${process.pid}`,
    urlTtlSeconds: 900,
  }
  return { localDir: filesConfig.localDir, filesConfig, state: { rows: [] as Record<string, unknown>[] } }
})

vi.mock('@/config', () => ({
  config: { region: 'eu-west-1', authTokenSecret: 'test-secret', files: filesConfig },
}))

vi.mock('@/app', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: () => Promise.resolve(state.rows) }) }) }),
  },
}))

import { LocalFilesDriver } from './drivers/local-driver'
import { registerLocalFileRoutes } from './local-routes'

const driver = new LocalFilesDriver()

function server() {
  const app = express()
  // Mirrors create-app: the file routes go on ahead of the body parsers.
  registerLocalFileRoutes(app)
  app.use(express.json())
  return app
}

beforeEach(() => {
  filesConfig.mode = 'local'
  filesConfig.provisionedEnv = false
  filesConfig.maxSizeMb = 25
  state.rows = []
})
afterAll(async () => {
  await fs.rm(localDir, { recursive: true, force: true })
})

describe('local file routes', () => {
  it('accepts a PUT to the URL the driver signed, and serves it back', async () => {
    const key = 'my-app/private/id-1/receipt.pdf'
    const app = server()

    const { url, headers } = await driver.presignPut(key, 'application/pdf', 9)
    await request(app).put(url).set(headers).send(Buffer.from('pdf-bytes')).expect(200)

    expect(await driver.exists(key)).toBe(true)

    state.rows = [{ contentType: 'application/pdf', filename: 'receipt.pdf' }]
    const read = await request(app)
      .get(await driver.presignGet(key))
      .expect(200)

    expect(read.headers['content-type']).toContain('application/pdf')
    expect(read.headers['content-disposition']).toBe('inline; filename="receipt.pdf"')
    expect(read.headers['x-content-type-options']).toBe('nosniff')
    expect(read.headers['content-security-policy']).toBeUndefined()
    expect(read.body.toString()).toBe('pdf-bytes')
  })

  it('sandboxes an uploaded HTML page so it cannot run script on the app origin', async () => {
    const key = 'my-app/private/id-8/page.html'
    await driver.put(key, Buffer.from('<script>alert(1)</script>'), 'text/html')
    state.rows = [{ contentType: 'text/html', filename: 'page.html' }]

    const read = await request(server())
      .get(await driver.presignGet(key))
      .expect(200)

    expect(read.headers['content-security-policy']).toBe('sandbox')
    expect(read.headers['x-content-type-options']).toBe('nosniff')
  })

  it('refuses a PUT with no signature, so the route is not an open upload endpoint', async () => {
    const app = server()
    await request(app)
      .put(`/api/_files/local/${encodeURIComponent('my-app/private/id-2/x.pdf')}`)
      .send(Buffer.from('x'))
      .expect(403)

    expect(await driver.exists('my-app/private/id-2/x.pdf')).toBe(false)
  })

  it('refuses a read whose signature was minted for a different key', async () => {
    const key = 'my-app/private/id-3/a.pdf'
    await driver.put(key, Buffer.from('a'), 'application/pdf')

    const otherUrl = await driver.presignGet('my-app/private/id-4/b.pdf')
    const stolen = otherUrl.replace(encodeURIComponent('my-app/private/id-4/b.pdf'), encodeURIComponent(key))

    await request(server()).get(stolen).expect(403)
  })

  it('serves a public object with no signature at all', async () => {
    const key = 'my-app/public/id-5/logo.png'
    await driver.put(key, Buffer.from('png'), 'image/png')
    state.rows = [{ contentType: 'image/png', filename: 'logo.png' }]

    const res = await request(server()).get(driver.publicUrl(key)).expect(200)
    expect(res.headers['content-type']).toContain('image/png')
  })

  it('cuts off an upload that runs past the size cap instead of writing it', async () => {
    filesConfig.maxSizeMb = 0.001 // ~1 KB
    const key = 'my-app/private/id-6/big.bin'
    const { url, headers } = await driver.presignPut(key, 'application/octet-stream', 5000)

    await request(server()).put(url).set(headers).send(Buffer.alloc(5000, 1)).expect(413)
    expect(await driver.exists(key)).toBe(false)
  })

  it('registers nothing when the environment has provisioned storage', async () => {
    filesConfig.mode = 's3'
    const key = 'my-app/public/id-7/logo.png'
    await driver.put(key, Buffer.from('png'), 'image/png')

    await request(server()).get(driver.publicUrl(key)).expect(404)
  })

  // A proxy in front of the app may decode the key's `%2F` back into real slashes — API
  // Gateway's HTTP API does — which used to leave the single-segment route unmatched and
  // answer 404 for every upload on a server that fell back to the local transport.
  it('reads a key whose slashes arrived decoded by a proxy', async () => {
    const key = 'my-app/private/id-8/photo.png'
    const app = server()

    const { url, headers } = await driver.presignPut(key, 'image/png', 3)
    await request(app).put(url.replace(/%2F/g, '/')).set(headers).send(Buffer.from('png')).expect(200)

    expect(await driver.exists(key)).toBe(true)
  })

  // The segments Express hands back are already decoded, so a second decode would turn
  // `100%pure` into a malformed escape and reject a file the user legitimately uploaded.
  it('keeps a literal percent in the filename intact', async () => {
    const key = 'my-app/private/id-9/100%pure.png'
    const app = server()

    const { url, headers } = await driver.presignPut(key, 'image/png', 3)
    await request(app).put(url).set(headers).send(Buffer.from('png')).expect(200)

    expect(await driver.exists(key)).toBe(true)
  })

  it('refuses to stand in for real storage on a provisioned server', async () => {
    filesConfig.provisionedEnv = true
    const key = 'my-app/public/id-10/logo.png'
    await driver.put(key, Buffer.from('png'), 'image/png')

    await request(server()).get(driver.publicUrl(key)).expect(404)
  })
})
