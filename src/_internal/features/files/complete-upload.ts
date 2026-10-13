import { db } from '@/app'
import { eq } from 'drizzle-orm'
import { filesDriver } from './drivers'
import { fileNotFound, notUploaded } from './errors'
import { files } from './schema'
import { toFileRef, type FileRef } from './types'
import { requireService } from '@internal/features/services'

/**
 * Step two of a direct browser upload (RFC 0073 §5.1). The object is confirmed present before
 * the row flips `pending → ready`, so a client that abandons the PUT — or never made it —
 * leaves a row nothing will ever serve rather than a broken reference the app trusts.
 *
 * Idempotent: completing an already-ready file returns it unchanged.
 */
export async function completeUpload(fileId: string): Promise<FileRef> {
  requireService('files', 'completeUpload')
  const [row] = await db.select().from(files).where(eq(files.id, fileId)).limit(1)
  if (!row) throw fileNotFound()
  if (row.status === 'ready') return toFileRef(row)

  if (!(await filesDriver().exists(row.key))) throw notUploaded()

  const [updated] = await db
    .update(files)
    .set({ status: 'ready', updatedAt: new Date() })
    .where(eq(files.id, fileId))
    .returning()

  return toFileRef(updated ?? { ...row, status: 'ready' })
}
