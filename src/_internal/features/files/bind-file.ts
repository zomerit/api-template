import { db } from '@/app'
import { eq } from 'drizzle-orm'
import { fileNotFound } from './errors'
import { files } from './schema'
import { toFileRef, type FileEntity, type FileRef } from './types'
import { requireService } from '@internal/features/services'

/**
 * Attaches a finished upload to an app record (RFC 0086 §4.4). Needed because a file pasted
 * into a *create* dialog exists before the record it belongs to does — `entity`/`ownerId` are
 * soft-linked here once that record is created.
 *
 * Only the keys present in `args` are written: `undefined` leaves the column alone, `null`
 * clears it. Deliberately does **not** accept `visibility` — the object key encodes visibility
 * (`<appKey>/<visibility>/<id>/<filename>`, RFC 0073 §4), so changing it after upload would mean
 * moving the object, which this plugin does not do. Upload at the final visibility instead.
 */
export async function bindFile(
  fileId: string,
  args: { entity?: FileEntity | null; ownerId?: string | null }
): Promise<FileRef> {
  requireService('files', 'bindFile')
  const patch: Record<string, unknown> = { updatedAt: new Date() }
  if ('entity' in args) {
    patch.entityTable = args.entity?.table ?? null
    patch.entityId = args.entity?.id ?? null
  }
  if ('ownerId' in args) patch.ownerId = args.ownerId ?? null

  const [updated] = await db.update(files).set(patch).where(eq(files.id, fileId)).returning()
  if (!updated) throw fileNotFound()

  return toFileRef(updated)
}
