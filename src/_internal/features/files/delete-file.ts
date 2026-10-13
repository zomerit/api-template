import { db } from '@/app'
import { eq } from 'drizzle-orm'
import { filesDriver } from './drivers'
import { fileNotFound } from './errors'
import { files } from './schema'
import { requireService } from '@internal/features/services'

/**
 * Removes the object and its row together (RFC 0073 §5.1) — delete-with-record, so a deleted
 * entity never leaves orphaned bytes billing against the project's quota.
 *
 * The object is removed first: a failure there leaves the row, which is recoverable, where the
 * reverse would leave bytes nothing points at. As with reads, the app's own authorization
 * check comes before this call.
 */
export async function deleteFile(fileId: string): Promise<void> {
  requireService('files', 'deleteFile')
  const [row] = await db.select().from(files).where(eq(files.id, fileId)).limit(1)
  if (!row) throw fileNotFound()

  await filesDriver().delete(row.key)
  await db.delete(files).where(eq(files.id, fileId))
}
