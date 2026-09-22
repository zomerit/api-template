import { db } from '@/app'
import { accounts } from '@/db'
import { DeleteAccountRequest, DeleteAccountResponse, HttpResponse, HttpStatus } from '@/generated'
import { eq } from 'drizzle-orm'
import { setAccountPhoto } from './lib'

export default async (req: DeleteAccountRequest): Promise<DeleteAccountResponse> => {
  if (req.user.acc !== req.params.accountId) {
    return new HttpResponse(HttpStatus.FORBIDDEN, 'Invalid parameters!')
  }

  await db.update(accounts).set({ email: null, mobile: null }).where(eq(accounts.id, req.user.acc))
  // The photo is personal data too — the row stays, the picture goes.
  await setAccountPhoto(req.user.acc, null)

  return { message: 'Account deleted successfully' }
}
