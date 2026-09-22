import { FileServiceError, getFileUrl } from '@internal/features/files'
import { findAccountPhotos } from './find-account-photos'

/**
 * Where the browser loads the account's photo from, or null when it has none. A storage
 * failure answers null too: the account is read at every boot, and a missing avatar must not
 * keep the app from starting.
 */
export async function getAccountPhotoUrl(accountId: string): Promise<string | null> {
  const [photoId] = await findAccountPhotos(accountId)
  if (!photoId) return null
  try {
    return await getFileUrl(photoId)
  } catch (e) {
    if (e instanceof FileServiceError) return null
    throw e
  }
}
