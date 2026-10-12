import { db } from '@/app'
import { HttpResponse, HttpStatus, RestoreAccessPersonRequest, RestoreAccessPersonResponse } from '@/generated'
import { sql } from 'drizzle-orm'
import { invalidateAccess } from './lib/access-for'
import { gate, notFound } from './lib/admin'
import { actorOf, audit } from './lib/audit'
import { findPerson } from './lib/people'
import { userPool } from './lib/user-pool'

/** POST /access/people/{id}/restore — the same roles and exceptions they had (RFC 0124 §5.5). */
export default async (req: RestoreAccessPersonRequest): Promise<RestoreAccessPersonResponse> => {
  const denied = await gate(req, 'edit')
  if (denied) return denied
  const person = await findPerson(req.params.id)
  if (!person || person.kind !== 'account') return notFound('account')
  if (person.status !== 'suspended') return person

  try {
    await userPool.enable(person.email)
  } catch {
    return new HttpResponse(HttpStatus.BAD_GATEWAY, 'Could not reach the sign-in service — nothing was changed.')
  }
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`update access_people set suspended_at = null, suspended_by = null where account_id = ${person.id}::uuid`
    )
    await audit(tx, actorOf(req), 'restore', person.id)
  })
  invalidateAccess(person.id)
  return { ...person, status: 'active' }
}
