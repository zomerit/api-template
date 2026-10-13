import { db } from '@/app'
import { DeleteAccessPersonRequest, DeleteAccessPersonResponse, HttpResponse, HttpStatus } from '@/generated'
import { sql } from 'drizzle-orm'
import { invalidateAccess } from './lib/access-for'
import { adminAccountIds, conflict, gate, notFound } from './lib/admin'
import { actorOf, audit } from './lib/audit'
import { countActiveAdmins, findPerson } from './lib/people'
import { userPool } from './lib/user-pool'

/** Postgres reports a row still referenced by a foreign key as 23503. */
const stillReferenced = (error: unknown) =>
  ((error as { code?: string })?.code ?? (error as { cause?: { code?: string } })?.cause?.code) === '23503'

class SignInUnreachable extends Error {}

/**
 * DELETE /access/people/{id} — the account, its roles, exceptions and sign-in go; the audit trail
 * stays. The app's own rows that point at the account keep it alive: then nothing changes and the
 * answer says to suspend instead. The pool user is removed inside the transaction, so a failure
 * there rolls the rest back.
 */
export default async (req: DeleteAccessPersonRequest): Promise<DeleteAccessPersonResponse> => {
  const denied = await gate(req, 'edit')
  if (denied) return denied
  const person = await findPerson(req.params.id)
  if (!person || person.kind !== 'account') return notFound('account')

  const actor = actorOf(req)
  if (actor.type === 'account' && actor.id === person.id) return conflict('You can’t delete yourself.')
  if (person.status !== 'suspended' && (await adminAccountIds()).has(person.id) && (await countActiveAdmins()) <= 1) {
    return conflict('Make someone else an admin first — the app must always have an admin who can sign in.')
  }

  try {
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`delete from access_role_members where member_type = 'account' and member_id = ${person.id}::uuid`
      )
      await tx.execute(
        sql`delete from access_statements where subject_type = 'account' and subject_id = ${person.id}::uuid`
      )
      await tx.execute(sql`delete from access_people where account_id = ${person.id}::uuid`)
      await tx.execute(sql`delete from accounts where id = ${person.id}::uuid`)
      await audit(tx, actor, 'delete', person.id, { email: person.email })
      try {
        await userPool.deleteUser(person.email)
      } catch {
        throw new SignInUnreachable()
      }
    })
  } catch (error) {
    if (error instanceof SignInUnreachable) {
      return new HttpResponse(HttpStatus.BAD_GATEWAY, 'Could not reach the sign-in service — nothing was changed.')
    }
    if (stillReferenced(error)) {
      return conflict(
        'They still have records in the app, so their account can’t be deleted. Suspend them instead — they can’t sign in, and their records are kept.'
      )
    }
    throw error
  }
  invalidateAccess(person.id)
  return new HttpResponse(HttpStatus.NO_CONTENT, '')
}
