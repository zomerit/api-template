import { db } from '@/app'
import { CreateAccessRoleRequest, CreateAccessRoleResponse } from '@/generated'
import { randomUUID } from 'node:crypto'
import { gate, roleDto } from './lib/admin'
import { accessRoles } from './schema'

/** POST /access/roles — an app role; it never belongs to access.json, so a deploy leaves it alone. */
export default async (req: CreateAccessRoleRequest): Promise<CreateAccessRoleResponse> => {
  const denied = await gate(req, 'edit')
  if (denied) return denied
  const [role] = await db
    .insert(accessRoles)
    .values({
      key: `app-${randomUUID()}`,
      name: req.body.name.trim(),
      description: req.body.description?.trim() || null,
      source: 'app',
    })
    .returning()
  return roleDto(role)
}
