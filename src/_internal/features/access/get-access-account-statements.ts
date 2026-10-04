import { db } from '@/app'
import { GetAccessAccountStatementsRequest, GetAccessAccountStatementsResponse } from '@/generated'
import { and, eq } from 'drizzle-orm'
import { accessFor } from './lib/access-for'
import { gate, toStatement } from './lib/admin'
import { accessStatements } from './schema'

/** GET /access/accounts/{id}/statements */
export default async (req: GetAccessAccountStatementsRequest): Promise<GetAccessAccountStatementsResponse> => {
  const denied = await gate(req, 'view')
  if (denied) return denied
  const rows = await db
    .select()
    .from(accessStatements)
    .where(and(eq(accessStatements.subjectType, 'account'), eq(accessStatements.subjectId, req.params.id)))
  return { statements: rows.map(toStatement), roles: (await accessFor(db, req.params.id)).roles }
}
