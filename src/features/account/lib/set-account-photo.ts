import { bindFile, deleteFile, getFile } from '@internal/features/files'
import { isServiceOn } from '@internal/features/services'
import { ACCOUNT_PHOTO_ENTITY, findAccountPhotos } from './find-account-photos'

// Raster formats only: an SVG can carry script, and the local transport serves files from the
// api's own origin.
const PHOTO_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']

/**
 * Makes a finished upload the account's profile photo, or removes the photo when `fileId` is
 * null. Only the current photo is kept — the one it replaces is deleted.
 *
 * Returns a message for the user when the file cannot be used, otherwise null. An unknown file
 * and another account's file get the same answer, so the call cannot probe for file ids.
 */
export async function setAccountPhoto(accountId: string, fileId: string | null): Promise<string | null> {
  // Without the Files service there is nowhere to keep a photo (RFC 0127 §10): removing one is a
  // no-op, setting one is refused.
  if (!isServiceOn('files')) return fileId ? 'Profile photos are not turned on for this app.' : null
  if (fileId) {
    const file = await getFile(fileId)
    if (!file || file.ownerId !== accountId || file.status !== 'ready') {
      return 'That photo could not be found. Upload it again.'
    }
    if (!PHOTO_CONTENT_TYPES.includes(file.contentType)) {
      return 'A profile photo must be a JPEG, PNG, WebP or GIF image.'
    }
    await bindFile(fileId, { entity: { table: ACCOUNT_PHOTO_ENTITY, id: accountId } })
  }

  const replaced = (await findAccountPhotos(accountId)).filter((id) => id !== fileId)
  await Promise.all(replaced.map((id) => deleteFile(id)))
  return null
}
