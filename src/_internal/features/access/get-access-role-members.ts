import { db } from '@/app'
import { GetAccessRoleMembersRequest, GetAccessRoleMembersResponse } from '@/generated'
import { and, eq } from 'drizzle-orm'
import { describeAccounts, findRole, gate, includesOf, notFound } from './lib/admin'
import { accessRoleMembers } from './schema'

/** GET /access/roles/{id}/members */
export default async (req: GetAccessRoleMembersRequest): Promise<GetAccessRoleMembersResponse> => {
  const denied = await gate(req, 'view')
  if (denied) return denied
  const role = await findRole(req.params.id)
  if (!role) return notFound()
  const rows = await db
    .select({ id: accessRoleMembers.memberId })
    .from(accessRoleMembers)
    .where(and(eq(accessRoleMembers.roleId, role.id), eq(accessRoleMembers.memberType, 'account')))
  return { accounts: await describeAccounts(rows.map((row) => row.id)), includes: await includesOf(role.id) }
}
