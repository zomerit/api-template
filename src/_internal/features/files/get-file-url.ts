import { db } from '@/app'
import { eq } from 'drizzle-orm'
import { filesDriver } from './drivers'
import { fileNotFound, notUploaded } from './errors'
import { files } from './schema'
import { toFileRef, type FileRef } from './types'
import { requireService } from '@internal/features/services'

/**
 * A URL the browser can read the file from — short-lived and single-purpose for a private or
 * temporary file, stable and cacheable for a public one.
 *
 * **Call this only after your own authorization check.** The plugin issues URLs; deciding who
 * may ask for one is the app's job, and it is the whole of the access control on a private
 * file. Never expose an endpoint that hands out URLs for files by id without checking the
 * caller owns them, and never list every file in the app by default.
 */
export async function getFileUrl(fileId: string): Promise<string> {
  requireService('files', 'getFileUrl')
  const row = await getFileRow(fileId)
  if (!row) throw fileNotFound()
  if (row.status !== 'ready') throw notUploaded()

  const driver = filesDriver()
  if (row.visibility === 'public') {
    // No public delivery configured for this environment yet — a signed read still works.
    const url = driver.publicUrl(row.key)
    if (url) return url
  }
  return driver.presignGet(row.key, row.filename)
}

/**
 * The file's metadata, for the authorization check that precedes {@link getFileUrl} and for
 * rendering (name, type, size). Returns `null` rather than throwing so callers can answer
 * "not found" and "not yours" identically.
 */
export async function getFile(fileId: string): Promise<FileRef | null> {
  requireService('files', 'getFile')
  const row = await getFileRow(fileId)
  return row ? toFileRef(row) : null
}

async function getFileRow(fileId: string) {
  const [row] = await db.select().from(files).where(eq(files.id, fileId)).limit(1)
  return row ?? null
}
