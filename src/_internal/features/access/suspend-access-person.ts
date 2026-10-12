import { db } from '@/app'
import { HttpResponse, HttpStatus, SuspendAccessPersonRequest, SuspendAccessPersonResponse } from '@/generated'
import { sql } from 'drizzle-orm'
import { invalidateAccess } from './lib/access-for'
import { adminAccountIds, conflict, gate, notFound } from './lib/admin'
import { actorLabel, actorOf, audit } from './lib/audit'
import { countActiveAdmins, findPerson } from './lib/people'
import { userPool } from './lib/user-pool'

/** POST /access/people/{id}/suspend — they can't sign in again and lose access within 30 seconds (RFC 0124 §5.5). */
export default async (req: SuspendAccessPersonRequest): Promise<SuspendAccessPersonResponse> => {
  const denied = await gate(req, 'edit')
  if (denied) return denied
  const person = await findPerson(req.params.id)
  if (!person || person.kind !== 'account') return notFound('account')
  if (person.status === 'suspended') return person

  if ((await adminAccountIds()).has(person.id) && (await countActiveAdmins()) <= 1) {
    return conflict('Make someone else an admin first — the app must always have an admin who can sign in.')
  }

  const actor = actorOf(req)
  try {
    await userPool.disable(person.email)
  } catch {
    return new HttpResponse(HttpStatus.BAD_GATEWAY, 'Could not reach the sign-in service — nothing was changed.')
  }
  await db.transaction(async (tx) => {
    await tx.execute(sql`
      insert into access_people (account_id, suspended_at, suspended_by)
      values (${person.id}::uuid, now(), ${actorLabel(actor)})
      on conflict (account_id) do update set suspended_at = now(), suspended_by = ${actorLabel(actor)}`)
    await audit(tx, actor, 'suspend', person.id)
  })
  invalidateAccess(person.id)
  return { ...person, status: 'suspended' }
}
