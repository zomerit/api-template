import { db } from '@/app'
import { accounts } from '@/db'
import { DeleteAccountRequest, DeleteAccountResponse, HttpStatus } from '@/generated'
import { eq } from 'drizzle-orm'

export default async (req: DeleteAccountRequest): Promise<DeleteAccountResponse> => {
  if (req.user.acc !== req.params.accountId) {
    return { status: HttpStatus.FORBIDDEN, message: 'Invalid parameters!' }
  }

  await db.update(accounts).set({ email: null, mobile: null }).where(eq(accounts.id, req.user.acc))

  return { message: 'Account deleted successfully' }
}
