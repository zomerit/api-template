import { db } from '@/app'
import { UpdateAccessRoleRequest, UpdateAccessRoleResponse } from '@/generated'
import { eq } from 'drizzle-orm'
import { conflict, findRole, gate, notFound, roleDto } from './lib/admin'
import { accessRoles } from './schema'

/** PATCH /access/roles/{id} — renames an app role. A declared role's name is the builder's (it would be reset at the next boot). */
export default async (req: UpdateAccessRoleRequest): Promise<UpdateAccessRoleResponse> => {
  const denied = await gate(req, 'edit')
  if (denied) return denied
  const role = await findRole(req.params.id)
  if (!role) return notFound()
  if (role.source === 'declared') return conflict("This role is set by the app's builder and can't be renamed here.")

  const { name, description } = req.body
  const [updated] = await db
    .update(accessRoles)
    .set({
      ...(name !== undefined && { name: name.trim() }),
      ...(description !== undefined && { description: description?.trim() || null }),
    })
    .where(eq(accessRoles.id, role.id))
    .returning()
  return roleDto(updated)
}
