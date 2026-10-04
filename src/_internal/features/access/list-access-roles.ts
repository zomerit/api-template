import { db } from '@/app'
import { ListAccessRolesRequest, ListAccessRolesResponse } from '@/generated'
import { asc } from 'drizzle-orm'
import { gate, roleDto } from './lib/admin'
import { accessRoles } from './schema'

/** GET /access/roles */
export default async (req: ListAccessRolesRequest): Promise<ListAccessRolesResponse> => {
  const denied = await gate(req, 'view')
  if (denied) return denied
  const rows = await db.select().from(accessRoles).orderBy(asc(accessRoles.created), asc(accessRoles.key))
  return { roles: await Promise.all(rows.map(roleDto)) }
}
