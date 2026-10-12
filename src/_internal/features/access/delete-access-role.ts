import { db } from '@/app'
import { DeleteAccessRoleRequest, DeleteAccessRoleResponse, HttpResponse, HttpStatus } from '@/generated'
import { and, eq } from 'drizzle-orm'
import { actorOf, audit } from './lib/audit'
import { conflict, findRole, gate, notFound } from './lib/admin'
import { invalidateAccess } from './lib/access-for'
import { accessRoleMembers, accessRoles, accessStatements } from './schema'

/** DELETE /access/roles/{id} — an app role, with its statements and memberships. */
export default async (req: DeleteAccessRoleRequest): Promise<DeleteAccessRoleResponse> => {
  const denied = await gate(req, 'edit')
  if (denied) return denied
  const role = await findRole(req.params.id)
  if (!role) return notFound()
  if (role.source === 'declared') return conflict("This role is set by the app's builder and can't be deleted here.")

  await db.transaction(async (tx) => {
    await tx
      .delete(accessStatements)
      .where(and(eq(accessStatements.subjectType, 'role'), eq(accessStatements.subjectId, role.id)))
    // Links where this role is the member of another (it includes that one); its own members cascade.
    await tx
      .delete(accessRoleMembers)
      .where(and(eq(accessRoleMembers.memberType, 'role'), eq(accessRoleMembers.memberId, role.id)))
    await tx.delete(accessRoles).where(eq(accessRoles.id, role.id))
    await audit(tx, actorOf(req), 'role.delete', role.id, { name: role.name })
  })
  invalidateAccess()
  return new HttpResponse(HttpStatus.NO_CONTENT, '')
}
