import { beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/config', () => ({
  config: {
    region: 'eu-west-1',
    files: {
      mode: 's3',
      appKey: 'app',
      bucket: 'proj-stage-files-123456789012',
      publicBaseUrl: 'https://app.example.com/files',
      urlTtlSeconds: 900,
    },
  },
}))

import { S3FilesDriver } from './s3-driver'

const key = 'app/private/file-id/receipt.pdf'
let driver: InstanceType<typeof S3FilesDriver>

beforeAll(() => {
  // Signing is local arithmetic — any non-empty values make it deterministic without touching AWS.
  // Deliberately not key-shaped, so secret scanners have nothing to flag.
  process.env.AWS_ACCESS_KEY_ID = 'fake-access-key-id-for-tests'
  process.env.AWS_SECRET_ACCESS_KEY = 'fake-secret-access-key-for-tests'
  driver = new S3FilesDriver()
})

describe('S3FilesDriver.presignPut', () => {
  it('signs a URL for the configured bucket and key', async () => {
    const { url, headers } = await driver.presignPut(key, 'application/pdf', 1234)
    const parsed = new URL(url)

    expect(parsed.hostname).toContain('proj-stage-files-123456789012')
    expect(decodeURIComponent(parsed.pathname)).toBe(`/${key}`)
    expect(parsed.searchParams.get('X-Amz-Signature')).toBeTruthy()
    expect(headers).toEqual({ 'Content-Type': 'application/pdf' })
  })

  it('pins content type and length into the policy, so a client cannot lie past the cap', async () => {
    const { url } = await driver.presignPut(key, 'application/pdf', 1234)
    const signed = new URL(url).searchParams.get('X-Amz-SignedHeaders') ?? ''

    expect(signed).toContain('content-type')
    expect(signed).toContain('content-length')
  })

  it('expires the upload URL on the configured window', async () => {
    const { url } = await driver.presignPut(key, 'application/pdf', 1234)
    expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('900')
  })
})

describe('S3FilesDriver reads', () => {
  it('signs a short-lived read that lands under the original filename', async () => {
    const url = await driver.presignGet(key, 'Q4 report.pdf')
    const parsed = new URL(url)

    expect(parsed.searchParams.get('X-Amz-Expires')).toBe('900')
    expect(parsed.searchParams.get('response-content-disposition')).toBe('inline; filename="Q4 report.pdf"')
  })

  it('serves public objects from the delivery base rather than a signed URL', () => {
    expect(driver.publicUrl(key)).toBe(`https://app.example.com/files/${key}`)
  })
})
