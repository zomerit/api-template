import { config } from '@/config'
import { createHmac, randomBytes, timingSafeEqual } from 'crypto'
import fs from 'fs/promises'
import path from 'path'
import type { FilesDriver } from '../types'

/** Route prefix the local transport's stand-in for presigned URLs points at. */
export const LOCAL_FILES_ROUTE = '/api/_files/local'

/**
 * The Build server's transport (RFC 0073 §5.3). The sandbox has no AWS access by design, so
 * objects live under a data directory in the container and "presigned" URLs are plain api
 * routes signed the same way a real one is: a short-lived token bound to the key and the
 * operation, so possession of a URL grants exactly one thing for a few minutes.
 *
 * Functionally complete — file features are built and demoed in Build — but ephemeral with
 * the sandbox, the same standing as the per-user dev database.
 *
 * URLs are relative on purpose: the browser resolves them against the app's own origin, so
 * this works behind the dev proxy without anything knowing the api's host.
 */
export class LocalFilesDriver implements FilesDriver {
  readonly mode = 'local' as const

  // `contentType` is part of the driver contract but has no meaning on disk — the read route
  // takes it from the file's row, which is the same place the bucket would keep it.
  async put(key: string, data: Buffer, _contentType?: string): Promise<void> {
    const target = this.pathFor(key)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, data)
  }

  // `sizeBytes` is pinned by the bucket policy on the real transport; here the upload route
  // enforces the same cap as it streams, so it is accepted and unused.
  async presignPut(
    key: string,
    contentType: string,
    _sizeBytes?: number
  ): Promise<{ url: string; headers: Record<string, string> }> {
    return { url: this.signedUrl('put', key), headers: { 'Content-Type': contentType } }
  }

  async presignGet(key: string, _filename?: string): Promise<string> {
    return this.signedUrl('get', key)
  }

  publicUrl(key: string): string {
    return `${LOCAL_FILES_ROUTE}/${encodeURIComponent(key)}`
  }

  async exists(key: string): Promise<boolean> {
    try {
      const stat = await fs.stat(this.pathFor(key))
      return stat.isFile()
    } catch {
      return false
    }
  }

  async delete(key: string): Promise<void> {
    await fs.rm(this.pathFor(key), { force: true })
  }

  /** Resolves a key under the data directory, refusing anything that would climb out of it. */
  pathFor(key: string): string {
    const root = path.resolve(config.files.localDir)
    const target = path.resolve(root, key)
    if (target !== root && !target.startsWith(root + path.sep)) {
      throw new Error(`Refusing to resolve a file key outside the data directory: ${key}`)
    }
    return target
  }

  private signedUrl(op: LocalOp, key: string): string {
    const expires = Math.floor(Date.now() / 1000) + config.files.urlTtlSeconds
    const token = signLocalToken(op, key, expires)
    return `${LOCAL_FILES_ROUTE}/${encodeURIComponent(key)}?expires=${expires}&token=${token}`
  }
}

export type LocalOp = 'put' | 'get'

// The app's own token secret when it has one. A local checkout that never set one still gets a
// real signature — just one that stops meaning anything when the process restarts, which is
// the right lifetime for a sandbox whose files die with it anyway.
const fallbackSecret = randomBytes(32).toString('hex')

export function signLocalToken(op: LocalOp, key: string, expires: number): string {
  const secret = config.authTokenSecret || fallbackSecret
  return createHmac('sha256', secret).update(`${op}:${key}:${expires}`).digest('hex')
}

/** Constant-time check of a local URL's signature and expiry. */
export function verifyLocalToken(op: LocalOp, key: string, expires: number, token: string): boolean {
  if (!Number.isFinite(expires) || expires * 1000 < Date.now()) return false
  const expected = Buffer.from(signLocalToken(op, key, expires))
  const actual = Buffer.from(token || '')
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}
