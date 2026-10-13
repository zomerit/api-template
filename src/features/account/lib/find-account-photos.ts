import { db } from '@/app'
import { files } from '@internal/features/files/schema'
import { isServiceOn } from '@internal/features/services'
import { and, desc, eq } from 'drizzle-orm'

/**
 * The `files.entity_table` a profile photo is bound under. A name of its own rather than
 * `accounts`, so a file the app attaches to an account for some other reason is never taken
 * for the photo.
 */
export const ACCOUNT_PHOTO_ENTITY = 'accounts.photo'

/**
 * The account's photo file ids, newest first — normally one. The owner is checked as well as
 * the binding: `POST /files/uploads` lets a client name any entity, so a file bound to this
 * account's photo does not by itself prove the account put it there.
 */
export async function findAccountPhotos(accountId: string): Promise<string[]> {
  // Without the Files service there is no files table and no photo (RFC 0127 §10).
  if (!isServiceOn('files')) return []
  const rows = await db
    .select({ id: files.id })
    .from(files)
    .where(
      and(
        eq(files.entityTable, ACCOUNT_PHOTO_ENTITY),
        eq(files.entityId, accountId),
        eq(files.ownerId, accountId),
        eq(files.status, 'ready')
      )
    )
    .orderBy(desc(files.updatedAt))
  return rows.map((row) => row.id)
}
