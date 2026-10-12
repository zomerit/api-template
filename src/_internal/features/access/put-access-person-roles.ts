import { db } from '@/app'
import { HttpResponse, HttpStatus, PutAccessPersonRolesRequest, PutAccessPersonRolesResponse } from '@/generated'
import { and, eq, inArray } from 'drizzle-orm'
import { invalidateAccess } from './lib/access-for'
import { adminAccountIds, conflict, gate, notFound, roleCarriesDeny } from './lib/admin'
import { actorOf, audit } from './lib/audit'
import { findPerson } from './lib/people'
import { accessInvitations, accessRoleMembers, accessRoles } from './schema'

/**
 * PUT /access/people/{id}/roles — a person's whole membership, with the guardrails the role-members
 * editor already has (RFC 0124 §8.1). `user` is implied for everyone and never stored.
 */
export default async (req: PutAccessPersonRolesRequest): Promise<PutAccessPersonRolesResponse> => {
  const denied = await gate(req, 'edit')
  if (denied) return denied
  const person = await findPerson(req.params.id)
  if (!person) return notFound('person')

  const wanted = [...new Set(req.body.roleKeys)].filter((key) => key !== 'user').sort()
  const roles = wanted.length
    ? await db
        .select({ id: accessRoles.id, key: accessRoles.key })
        .from(accessRoles)
        .where(inArray(accessRoles.key, wanted))
    : []
  if (roles.length !== wanted.length) return new HttpResponse(HttpStatus.BAD_REQUEST, 'A role does not exist.')

  if (person.kind === 'invitation') {
    if (wanted.length > 1) return conflict('An invitation carries one role — pick one, or add more once they are in.')
    await db.transaction(async (tx) => {
      await tx
        .update(accessInvitations)
        .set({ roleKey: wanted[0] ?? null })
        .where(eq(accessInvitations.id, person.id))
      await audit(tx, actorOf(req), 'roles', person.id, { before: person.roles, after: wanted })
    })
    return { ...person, roles: wanted }
  }

  const accountId = person.id
  const becomesAdmin = wanted.includes('admin')
  const admins = await adminAccountIds()
  const wasAdmin = admins.has(accountId)

  // Guardrail: the last admin stays.
  if (wasAdmin && !becomesAdmin && admins.size === 1) {
    return conflict('There must always be at least one admin — add someone else before removing the last one.')
  }
  // Guardrail: a deny never reaches an admin (RFC 0112 §8).
  if (becomesAdmin) {
    for (const role of roles.filter((candidate) => candidate.key !== 'admin')) {
      if (await roleCarriesDeny(role.id)) {
        return conflict("This role denies something, and an admin can't be denied — remove the admin from it.")
      }
    }
  }

  await db.transaction(async (tx) => {
    await tx
      .delete(accessRoleMembers)
      .where(and(eq(accessRoleMembers.memberType, 'account'), eq(accessRoleMembers.memberId, accountId)))
    if (roles.length > 0) {
      await tx
        .insert(accessRoleMembers)
        .values(roles.map((role) => ({ roleId: role.id, memberType: 'account', memberId: accountId })))
    }
    await audit(tx, actorOf(req), 'roles', accountId, { before: person.roles, after: wanted })
  })
  invalidateAccess(accountId)
  return { ...person, roles: wanted }
}
