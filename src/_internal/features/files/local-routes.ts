import { db, logger } from '@/app'
import { config } from '@/config'
import { eq } from 'drizzle-orm'
import type { Express, Request, Response } from 'express'
import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { LOCAL_FILES_ROUTE, LocalFilesDriver, verifyLocalToken } from './drivers/local-driver'
import { files } from './schema'

/**
 * The routes the local transport's URLs point at (RFC 0073 §5.3) — the Build server's
 * stand-in for direct-to-storage upload and signed download. Registered only when the File
 * service has no provisioned storage for this environment; in Rehearsal and Live these do not
 * exist at all and the browser talks to the bucket directly.
 *
 * Mounted on the app ahead of the body parsers so an upload streams to disk instead of being
 * buffered — and so a `.json` upload isn't eaten by the JSON parser on its way past.
 *
 * These are not app routes: they authenticate with the signature in the URL, exactly as a real
 * signed URL does, and are deliberately outside the OpenAPI contract.
 */
export function registerLocalFileRoutes(app: Express): void {
  if (config.files.mode !== 'local') return

  const driver = new LocalFilesDriver()
  const maxBytes = config.files.maxSizeMb * 1024 * 1024

  app.put(`${LOCAL_FILES_ROUTE}/:key`, async (req: Request, res: Response) => {
    const key = decodeKey(req)
    if (!key || !authorized(req, 'put', key)) return deny(res)

    let target: string
    try {
      target = driver.pathFor(key)
    } catch {
      return deny(res)
    }

    await fsp.mkdir(path.dirname(target), { recursive: true })

    let received = 0
    let rejected = false
    const sink = fs.createWriteStream(target)

    req.on('data', (chunk: Buffer) => {
      received += chunk.length
      if (received > maxBytes && !rejected) {
        // Mirrors the size the upload policy pins at the bucket: refuse mid-stream rather
        // than accept bytes the service would not have accepted.
        rejected = true
        req.unpipe(sink)
        sink.destroy()
        // Drain rather than tear down the socket: the client is owed the 413, and a destroyed
        // request reaches it as a connection error instead of the message explaining the cap.
        req.resume()
      }
    })

    req.pipe(sink)

    sink.on('finish', () => {
      if (!rejected) res.status(200).end()
    })
    // Fires after `finish` or `destroy`, so a refused upload's partial bytes are gone before
    // the caller is answered — nothing half-written is ever left behind for a later read.
    sink.on('close', async () => {
      if (!rejected) return
      await fsp.rm(target, { force: true }).catch(() => {})
      if (!res.headersSent) {
        res
          .status(413)
          .json({ message: `This file is too large — the maximum file size is ${config.files.maxSizeMb} MB.` })
      }
    })
    sink.on('error', (error) => {
      if (rejected) return
      logger.error(`files: local upload failed for ${key}: ${String(error)}`)
      if (!res.headersSent) res.status(500).json({ message: 'The upload could not be saved.' })
    })
  })

  app.get(`${LOCAL_FILES_ROUTE}/:key`, async (req: Request, res: Response) => {
    const key = decodeKey(req)
    // A `public/*` key is served without a signature — that is what public visibility means.
    if (!key || (!isPublicKey(key) && !authorized(req, 'get', key))) return deny(res)

    let target: string
    try {
      target = driver.pathFor(key)
    } catch {
      return deny(res)
    }
    if (!(await driver.exists(key))) return res.status(404).json({ message: 'That file could not be found.' })

    const [row] = await db.select().from(files).where(eq(files.key, key)).limit(1)
    // Served from the app's own origin, and ahead of the app's security headers. The content type
    // is whatever the uploader declared, so an uploaded HTML or SVG page must not run script here,
    // where it could read the signed-in user's token: no sniffing, and a sandboxed document for
    // anything a browser would execute. Passive types stay unsandboxed — a sandboxed PDF will not
    // open in Chrome's viewer.
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (!row || ACTIVE_CONTENT_TYPE.test(row.contentType)) res.setHeader('Content-Security-Policy', 'sandbox')
    if (row) {
      res.setHeader('Content-Type', row.contentType)
      res.setHeader('Content-Disposition', `inline; filename="${row.filename}"`)
    }
    fs.createReadStream(target).pipe(res)
  })

  logger.info(`Files: local transport active — objects under ${config.files.localDir}`)
}

/** Types a browser renders as a document that can run script. */
const ACTIVE_CONTENT_TYPE = /^\s*(text\/html|application\/xhtml\+xml|image\/svg\+xml|text\/xml|application\/xml)\b/i

function decodeKey(req: Request): string | null {
  try {
    return decodeURIComponent(String(req.params.key ?? '')) || null
  } catch {
    return null
  }
}

function isPublicKey(key: string): boolean {
  return key.split('/')[1] === 'public'
}

function authorized(req: Request, op: 'put' | 'get', key: string): boolean {
  return verifyLocalToken(op, key, Number(req.query.expires), String(req.query.token ?? ''))
}

/** One answer for a bad signature, an expired one, and a key that isn't there — nothing leaks. */
function deny(res: Response) {
  return res.status(403).json({ message: 'This link is no longer valid. Please try again.' })
}
