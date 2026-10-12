import { db } from '@/app'
import { HttpResponse, HttpStatus, PutAccessRoleMembersRequest, PutAccessRoleMembersResponse } from '@/generated'
import { and, eq, inArray } from 'drizzle-orm'
import { invalidateAccess } from './lib/access-for'
import { actorOf, audit } from './lib/audit'
import {
  adminAccountIds,
  conflict,
  describeAccounts,
  findRole,
  gate,
  includesOf,
  inheritedRoleIds,
  notFound,
  roleCarriesDeny,
} from './lib/admin'
import { accessRoleMembers, accessRoles } from './schema'

/** PUT /access/roles/{id}/members — replaces the role's accounts and, for an app role, what it includes. */
export default async (req: PutAccessRoleMembersRequest): Promise<PutAccessRoleMembersResponse> => {
  const denied = await gate(req, 'edit')
  if (denied) return denied
  const role = await findRole(req.params.id)
  if (!role) return notFound()

  const accountIds = [...new Set(req.body.accountIds)]
  const currentIncludes = await includesOf(role.id)
  const wantedIncludes = req.body.includes === undefined ? currentIncludes : [...new Set(req.body.includes)].sort()
  const includesChanged = wantedIncludes.join() !== currentIncludes.join()

  if (role.source === 'declared' && includesChanged) {
    return conflict("What this role includes is set by the app's builder.")
  }
  if (role.key === 'admin' && wantedIncludes.length > 0)
    return conflict('Admin includes nothing — it already covers everything.')

  // Guardrail: the last admin stays.
  if (role.key === 'admin' && accountIds.length === 0) {
    return conflict('There must always be at least one admin — add someone else before removing the last one.')
  }

  // Guardrail: a deny never reaches an admin (RFC 0112 §8).
  if (role.key !== 'admin' && accountIds.length > 0 && (await roleCarriesDeny(role.id))) {
    const admins = await adminAccountIds()
    if (accountIds.some((id) => admins.has(id))) {
      return conflict("This role denies something, and an admin can't be denied — remove the admin from it.")
    }
  }

  let includeIds: string[] = []
  if (includesChanged) {
    const found = wantedIncludes.length
      ? await db
          .select({ id: accessRoles.id, key: accessRoles.key })
          .from(accessRoles)
          .where(inArray(accessRoles.key, wantedIncludes))
      : []
    if (found.length !== wantedIncludes.length)
      return new HttpResponse(HttpStatus.BAD_REQUEST, 'An included role does not exist.')
    includeIds = found.map((row) => row.id)
    // Guardrail: no cycles — this role must not be among what it would include, transitively.
    if ((await inheritedRoleIds(includeIds)).has(role.id)) {
      return conflict('A role cannot include itself, directly or through other roles.')
    }
  }

  await db.transaction(async (tx) => {
    await tx
      .delete(accessRoleMembers)
      .where(and(eq(accessRoleMembers.roleId, role.id), eq(accessRoleMembers.memberType, 'account')))
    if (accountIds.length > 0) {
      await tx
        .insert(accessRoleMembers)
        .values(accountIds.map((memberId) => ({ roleId: role.id, memberType: 'account', memberId })))
    }
    if (includesChanged) {
      await tx
        .delete(accessRoleMembers)
        .where(and(eq(accessRoleMembers.memberType, 'role'), eq(accessRoleMembers.memberId, role.id)))
      if (includeIds.length > 0) {
        await tx
          .insert(accessRoleMembers)
          .values(includeIds.map((roleId) => ({ roleId, memberType: 'role', memberId: role.id })))
      }
    }
    await audit(tx, actorOf(req), 'role.members', role.id, {
      members: accountIds.length,
      ...(includesChanged && { includes: wantedIncludes }),
    })
  })
  invalidateAccess()
  return { accounts: await describeAccounts(accountIds), includes: wantedIncludes }
}
