import { db } from '@/app'
import {
  HttpResponse,
  HttpStatus,
  PutAccessAccountStatementsRequest,
  PutAccessAccountStatementsResponse,
} from '@/generated'
import { and, eq } from 'drizzle-orm'
import { accessFor, invalidateAccess } from './lib/access-for'
import { actorOf, audit } from './lib/audit'
import { adminAccountIds, conflict, gate, toStatement, validateStatements } from './lib/admin'
import { accessStatements } from './schema'

/** PUT /access/accounts/{id}/statements — one person's exceptions (level 5). */
export default async (req: PutAccessAccountStatementsRequest): Promise<PutAccessAccountStatementsResponse> => {
  const denied = await gate(req, 'edit')
  if (denied) return denied
  const accountId = req.params.id
  const { statements } = req.body

  const invalid = validateStatements(statements)
  if (invalid) return new HttpResponse(HttpStatus.BAD_REQUEST, invalid)
  if (statements.some((statement) => statement.effect === 'deny') && (await adminAccountIds()).has(accountId)) {
    return conflict("This person is an admin, and admins can't be denied anything.")
  }

  await db.transaction(async (tx) => {
    await tx
      .delete(accessStatements)
      .where(and(eq(accessStatements.subjectType, 'account'), eq(accessStatements.subjectId, accountId)))
    if (statements.length > 0) {
      await tx.insert(accessStatements).values(
        statements.map((statement) => ({
          subjectType: 'account',
          subjectId: accountId,
          effect: statement.effect,
          permission: statement.permission ?? null,
          action: statement.action ?? null,
          resource: statement.resource ?? null,
          source: 'app' as const,
        }))
      )
    }
    await audit(tx, actorOf(req), 'exceptions', accountId, { count: statements.length })
  })
  invalidateAccess(accountId)
  const rows = await db
    .select()
    .from(accessStatements)
    .where(and(eq(accessStatements.subjectType, 'account'), eq(accessStatements.subjectId, accountId)))
  return { statements: rows.map(toStatement), roles: (await accessFor(db, accountId)).roles }
}
