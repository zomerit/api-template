import { db } from '@/app'
import { GetAccessPersonRequest, GetAccessPersonResponse } from '@/generated'
import { and, desc, eq } from 'drizzle-orm'
import { describeAccounts, gate, notFound, toStatement } from './lib/admin'
import { findPerson } from './lib/people'
import { accessAudit, accessStatements } from './schema'

const HISTORY = 20

/** GET /access/people/{id} — the person, their exceptions and the last 20 audit entries about them. */
export default async (req: GetAccessPersonRequest): Promise<GetAccessPersonResponse> => {
  const denied = await gate(req, 'view')
  if (denied) return denied
  const person = await findPerson(req.params.id)
  if (!person) return notFound('person')

  const [statements, history] = await Promise.all([
    person.kind === 'account'
      ? db
          .select()
          .from(accessStatements)
          .where(and(eq(accessStatements.subjectType, 'account'), eq(accessStatements.subjectId, person.id)))
      : [],
    db
      .select()
      .from(accessAudit)
      .where(eq(accessAudit.subject, person.id))
      .orderBy(desc(accessAudit.at))
      .limit(HISTORY),
  ])

  // An account actor is an id; show who it is.
  const accountActors = [
    ...new Set(history.filter((row) => row.actorType === 'account').map((row) => row.actor)),
  ].filter((actor) => /^[0-9a-f-]{36}$/i.test(actor))
  const named = new Map((await describeAccounts(accountActors)).map((row) => [row.id, row.name ?? row.email ?? row.id]))

  return {
    person,
    statements: statements.map(toStatement),
    history: history.map((row) => ({
      id: row.id,
      at: row.at.toISOString(),
      actorType: row.actorType === 'studio' ? ('studio' as const) : ('account' as const),
      actor: row.actorType === 'account' ? (named.get(row.actor) ?? row.actor) : row.actor,
      action: row.action,
      detail: (row.detail as Record<string, unknown> | null) ?? null,
    })),
  }
}
