import { db, logger } from '@/app'
import { CreateAccessInvitationRequest, CreateAccessInvitationResponse, HttpResponse, HttpStatus } from '@/generated'
import { fullName } from '@internal/features/auth/lib/person-name'
import { eq, sql } from 'drizzle-orm'
import { conflict, gate } from './lib/admin'
import { actorLabel, actorOf, audit } from './lib/audit'
import { findPerson } from './lib/people'
import { userPool } from './lib/user-pool'
import { accessInvitations, accessRoles } from './schema'

// One '@', no whitespace, and every label free of dots, so matching is linear even on a hostile body.
const EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/
export const isEmail = (value: string) => value.length <= 254 && EMAIL.test(value)

/** POST /access/invitations — invite one person, in a role (RFC 0124 §5.4, absorbing RFC 0121 §8.1). */
export default async (req: CreateAccessInvitationRequest): Promise<CreateAccessInvitationResponse> => {
  const denied = await gate(req, 'edit')
  if (denied) return denied

  const email = req.body.email.trim()
  const names = { firstName: req.body.firstName?.trim(), lastName: req.body.lastName?.trim() }
  const name = fullName(names) || req.body.name?.trim() || null
  const roleKey = req.body.roleKey?.trim() || null
  if (!isEmail(email)) return new HttpResponse(HttpStatus.BAD_REQUEST, 'That does not look like an email address.')
  if (roleKey) {
    const [role] = await db.select({ id: accessRoles.id }).from(accessRoles).where(eq(accessRoles.key, roleKey))
    if (!role) return new HttpResponse(HttpStatus.BAD_REQUEST, 'No such role.')
  }

  const existing = await db.execute<{ id: string; first_name: string | null }>(
    sql`select id, first_name from accounts where lower(email) = lower(${email}) limit 1`
  )
  if (existing.rows[0]) {
    const who = existing.rows[0].first_name ? `${existing.rows[0].first_name} is` : 'They are'
    return conflict(`${who} already in the app — change their roles instead.`)
  }
  const [open] = await db
    .select({ id: accessInvitations.id })
    .from(accessInvitations)
    .where(
      sql`lower(${accessInvitations.email}) = lower(${email}) and ${accessInvitations.acceptedAt} is null and ${accessInvitations.revokedAt} is null`
    )
  if (open) return conflict('They already have an open invitation — send it again instead.')

  const actor = actorOf(req)
  const invitation = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(accessInvitations)
      .values({ email, name, roleKey, invitedBy: actorLabel(actor) })
      .returning()
    await audit(tx, actor, 'invite', row.id, { role: roleKey })
    return row
  })

  try {
    await userPool.invite({ email, name, ...names })
  } catch (error) {
    // The email never left: take the invitation back so the address can be tried again.
    logger.warn(`access: invitation email failed for a user at ${email.split('@')[1]}: ${(error as Error)?.message}`)
    await db.update(accessInvitations).set({ revokedAt: new Date() }).where(eq(accessInvitations.id, invitation.id))
    return new HttpResponse(HttpStatus.BAD_GATEWAY, 'Could not send the invitation email. Nothing was saved.')
  }

  const person = await findPerson(invitation.id)
  return new HttpResponse(HttpStatus.CREATED, { body: person })
}
