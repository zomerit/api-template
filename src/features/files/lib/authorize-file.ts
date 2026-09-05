import type { FileRef } from '@internal/features/files'

/**
 * Who may read a file. **This is the app's decision, not the platform's** (RFC 0073) — the
 * plugin issues URLs, this function decides who may ask for one.
 *
 * Shipped default: a `public` file is readable by anyone; anything else only by the user who
 * owns it. Widen it for your app's sharing rules — e.g. a file bound to an invoice is readable
 * by anyone who may read that invoice — but widen it *here*, on purpose. Returning `true`
 * unconditionally turns `POST /files/urls` into a read oracle for every file in the app.
 */
export async function authorizeFile(file: FileRef, userId: string): Promise<boolean> {
  if (file.visibility === 'public') return true
  return file.ownerId === userId
}
