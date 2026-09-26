import { db } from '@/app'
import { config } from '@/config'
import { ENVIRONMENT_DEVELOPMENT } from '@/constants'
import { accounts } from '@/db'
import { HttpResponse, HttpStatus, TestAccountsResponse } from '@/generated'
import { desc, isNotNull } from 'drizzle-orm'

/** How many accounts the dev sign-in page lists — the newest; older ones are signed in by email. */
export const DEV_ACCOUNTS_LIMIT = 50

/**
 * The accounts a dev sign-in page can offer (RFC 0101). Dev only, like `/auth/test`, which signs
 * in as any of them. Just the four columns the page shows — never whatever else a project keeps
 * on its accounts.
 */
export default async (): Promise<TestAccountsResponse> => {
  if (config.env !== ENVIRONMENT_DEVELOPMENT) {
    return new HttpResponse(HttpStatus.UNAUTHORIZED, 'Unauthorized')
  }

  const rows = await db.query.accounts.findMany({
    columns: { id: true, email: true, firstName: true, lastName: true },
    where: isNotNull(accounts.email),
    orderBy: desc(accounts.created),
    limit: DEV_ACCOUNTS_LIMIT,
  })

  return { accounts: rows.map((row) => ({ ...row, email: row.email ?? '' })) }
}
