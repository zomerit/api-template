import { db } from '@/app'
import { accounts } from '@/db'
import { GetAccountRequest, GetAccountResponse, HttpResponse, HttpStatus } from '@/generated'
import { eq } from 'drizzle-orm'
import { getAccountPhotoUrl } from './lib'

export default async (req: GetAccountRequest): Promise<GetAccountResponse> => {
  const account = await db.query.accounts.findFirst({
    where: eq(accounts.id, req.user.acc),
    columns: { firstName: true, email: true, id: true, lastName: true, mobile: true },
  })
  if (!account) {
    return new HttpResponse(HttpStatus.UNAUTHORIZED, 'Account not found, Authentication is required')
  }
  const photoUrl = await getAccountPhotoUrl(account.id)
  // `email` is nullable in the table but always set for an account that can sign in.
  return { ...account, email: account.email ?? '', photoUrl }
}
