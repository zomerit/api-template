import { db } from '@/app'
import { HttpResponse, HttpStatus, PutAccessRoleStatementsRequest, PutAccessRoleStatementsResponse } from '@/generated'
import { and, eq } from 'drizzle-orm'
import { invalidateAccess } from './lib/access-for'
import { actorOf, audit } from './lib/audit'
import { adminAccountIds, conflict, findRole, gate, notFound, roleDto, validateStatements } from './lib/admin'
import { accessRoleMembers, accessStatements } from './schema'

/** PUT /access/roles/{id}/statements — replaces an app role's statements. */
export default async (req: PutAccessRoleStatementsRequest): Promise<PutAccessRoleStatementsResponse> => {
  const denied = await gate(req, 'edit')
  if (denied) return denied
  const role = await findRole(req.params.id)
  if (!role) return notFound()
  if (role.key === 'admin') return conflict("Admin can do everything — its access can't be changed.")
  if (role.source === 'declared')
    return conflict("This role is set by the app's builder; add your own role to change access.")

  const { statements } = req.body
  const invalid = validateStatements(statements)
  if (invalid) return new HttpResponse(HttpStatus.BAD_REQUEST, invalid)

  if (statements.some((statement) => statement.effect === 'deny')) {
    const members = await db
      .select({ id: accessRoleMembers.memberId })
      .from(accessRoleMembers)
      .where(and(eq(accessRoleMembers.roleId, role.id), eq(accessRoleMembers.memberType, 'account')))
    const admins = await adminAccountIds()
    if (members.some((member) => admins.has(member.id))) {
      return conflict("An admin is in this role — admins can't be denied anything. Remove them first.")
    }
  }

  await db.transaction(async (tx) => {
    await tx
      .delete(accessStatements)
      .where(and(eq(accessStatements.subjectType, 'role'), eq(accessStatements.subjectId, role.id)))
    if (statements.length > 0) {
      await tx.insert(accessStatements).values(
        statements.map((statement) => ({
          subjectType: 'role',
          subjectId: role.id,
          effect: statement.effect,
          permission: statement.permission ?? null,
          action: statement.action ?? null,
          resource: statement.resource ?? null,
          source: 'app' as const,
        }))
      )
    }
    await audit(tx, actorOf(req), 'role.statements', role.id, { count: statements.length })
  })
  invalidateAccess()
  return roleDto(role)
}
