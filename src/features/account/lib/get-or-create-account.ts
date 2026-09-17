import { db } from '@/app'
import { accounts, type Account } from '@/db'
import { eq } from 'drizzle-orm'

export async function getOrCreateAccount(
  email: string,
  firstName?: string | null,
  lastName?: string | null
): Promise<Account> {
  const account = await db.query.accounts.findFirst({ where: eq(accounts.email, email) })
  if (account) return account

  const [created] = await db
    .insert(accounts)
    .values({ email, created: new Date(), firstName, lastName })
    .returning()
  return created
}
