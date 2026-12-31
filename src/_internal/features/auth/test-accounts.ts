import { db } from '@/app'
import { config } from '@/config'
import { ENVIRONMENT_DEVELOPMENT } from '@/constants'
import { accounts } from '@/db'
import { HttpResponse, HttpStatus, TestAccountsResponse } from '@/generated'
import { devAccessInfo } from '@internal/features/access'
import { desc, isNotNull } from 'drizzle-orm'
import { splitFullName } from './lib/person-name'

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

  // Each account's roles and the roles a new test user can join (RFC 0112 §11); empty without the access model.
  const { roleChoices, rolesByAccount, suspendedIds = [], invited = [] } = await devAccessInfo(rows.map((row) => row.id))
  const suspended = new Set(suspendedIds)

  return {
    accounts: [
      ...rows.map((row) => ({
        ...row,
        email: row.email ?? '',
        roles: rolesByAccount[row.id] ?? [],
        ...(suspended.has(row.id) && { status: 'suspended' as const }),
      })),
      // RFC 0124 — an open invitation can be tried here before anyone has signed in with it.
      ...invited
        .filter((row) => !rows.some((account) => account.email?.toLowerCase() === row.email.toLowerCase()))
        .map((row) => {
          const { firstName = null, lastName = null } = splitFullName(row.name)
          return {
            id: row.id,
            email: row.email,
            firstName,
            lastName,
            roles: row.roleName ? [row.roleName] : [],
            status: 'invited' as const,
          }
        }),
    ],
    roleChoices,
  }
}
