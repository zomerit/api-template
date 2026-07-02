import { db } from '@/app'
import { accounts } from '@/db'
import { UpdateAccountRequest, UpdateAccountResponse } from '@/generated'
import { eq } from 'drizzle-orm'

export default async (req: UpdateAccountRequest): Promise<UpdateAccountResponse> => {
  const { firstName, lastName, mobile } = req.body
  // Drizzle omits `undefined` keys from the SET clause, so only provided fields update.
  await db.update(accounts).set({ firstName, lastName, mobile }).where(eq(accounts.id, req.user.acc))
  return { message: 'Account updated successfully' }
}
