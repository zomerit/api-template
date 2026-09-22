import { db } from '@/app'
import { accounts } from '@/db'
import { HttpResponse, HttpStatus, UpdateAccountRequest, UpdateAccountResponse } from '@/generated'
import { FileServiceError } from '@internal/features/files'
import { eq } from 'drizzle-orm'
import { setAccountPhoto } from './lib'

export default async (req: UpdateAccountRequest): Promise<UpdateAccountResponse> => {
  const { firstName, lastName, mobile, photoFileId } = req.body

  if (photoFileId !== undefined) {
    try {
      const problem = await setAccountPhoto(req.user.acc, photoFileId)
      if (problem) return new HttpResponse(HttpStatus.BAD_REQUEST, problem)
    } catch (e) {
      if (e instanceof FileServiceError) return new HttpResponse(e.status, e.message)
      throw e
    }
  }

  // Drizzle omits `undefined` keys from the SET clause, so only provided fields update — and
  // throws on an empty one, which a photo-only update would otherwise be.
  if (firstName !== undefined || lastName !== undefined || mobile !== undefined) {
    await db.update(accounts).set({ firstName, lastName, mobile }).where(eq(accounts.id, req.user.acc))
  }
  return { message: 'Account updated successfully' }
}
