import { sql } from 'drizzle-orm'
import {
  check,
  index,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core'

// RFC 0112 §5.2 — the access model's three tables. The plugin owns the definitions and the app's
// `db/schema.ts` re-exports them, as with the file and notification services.
//
// `member_id` / `subject_id` carry no foreign key to the app's `accounts` table, for the same
// reason as the File service's `ownerId`: the plugin cannot name the app's user table without
// making `db/schema.ts` and this module circular. An app that deletes accounts calls
// `removeAccountAccess`.

export const accessSource = pgEnum('AccessSource', ['declared', 'app'])

export const accessRoles = pgTable('access_roles', {
  id: uuid()
    .default(sql`gen_uuid_v7()`)
    .primaryKey()
    .notNull(),
  /** 'admin', 'finance', or 'app-<uuid>' for a role created at runtime. */
  key: varchar().notNull().unique('access_roles_key_unique'),
  name: varchar().notNull(),
  description: varchar(),
  source: accessSource().notNull(),
  created: timestamp({ mode: 'date' }).defaultNow().notNull(),
})

export const accessRoleMembers = pgTable(
  'access_role_members',
  {
    roleId: uuid('role_id')
      .notNull()
      .references(() => accessRoles.id, { onDelete: 'cascade' }),
    /** 'account' | 'role' */
    memberType: varchar('member_type').notNull(),
    memberId: uuid('member_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.roleId, table.memberType, table.memberId] }),
    index('access_role_members_member_idx').on(table.memberType, table.memberId),
  ]
)

export const accessStatements = pgTable(
  'access_statements',
  {
    id: uuid()
      .default(sql`gen_uuid_v7()`)
      .primaryKey()
      .notNull(),
    /** 'role' | 'account' */
    subjectType: varchar('subject_type').notNull(),
    subjectId: uuid('subject_id').notNull(),
    /** 'allow' | 'deny' */
    effect: varchar().notNull(),
    permission: varchar(),
    action: varchar(),
    resource: varchar(),
    source: accessSource().notNull(),
    created: timestamp({ mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    index('access_statements_subject_idx').on(table.subjectType, table.subjectId),
    check('access_statements_shape', sql`(permission is not null) <> (action is not null and resource is not null)`),
    check('access_statements_effect', sql`effect in ('allow', 'deny')`),
  ]
)

export type AccessRoleRow = typeof accessRoles.$inferSelect
export type AccessStatementRow = typeof accessStatements.$inferSelect

// RFC 0124 — people, invitations and the audit log. Same rule: no foreign key to `accounts`.

export const accessInvitations = pgTable(
  'access_invitations',
  {
    id: uuid()
      .default(sql`gen_uuid_v7()`)
      .primaryKey()
      .notNull(),
    email: text().notNull(),
    name: text(),
    roleKey: text('role_key'),
    /** An account id, or `studio:<email>` for an invitation sent from Zomerit's Studio. */
    invitedBy: text('invited_by').notNull(),
    invitedAt: timestamp('invited_at', { mode: 'date', withTimezone: true }).defaultNow().notNull(),
    acceptedAt: timestamp('accepted_at', { mode: 'date', withTimezone: true }),
    acceptedAccountId: uuid('accepted_account_id'),
    revokedAt: timestamp('revoked_at', { mode: 'date', withTimezone: true }),
  },
  (table) => [
    uniqueIndex('access_invitations_open_email')
      .on(sql`lower(${table.email})`)
      .where(sql`${table.acceptedAt} is null and ${table.revokedAt} is null`),
  ]
)

export const accessPeople = pgTable('access_people', {
  accountId: uuid('account_id').primaryKey().notNull(),
  suspendedAt: timestamp('suspended_at', { mode: 'date', withTimezone: true }),
  suspendedBy: text('suspended_by'),
  lastSignInAt: timestamp('last_sign_in_at', { mode: 'date', withTimezone: true }),
})

export const accessAudit = pgTable(
  'access_audit',
  {
    id: uuid()
      .default(sql`gen_uuid_v7()`)
      .primaryKey()
      .notNull(),
    at: timestamp({ mode: 'date', withTimezone: true }).defaultNow().notNull(),
    /** 'account' | 'studio' */
    actorType: text('actor_type').notNull(),
    /** An account id, or the Zomerit account's email for a Studio actor. */
    actor: text().notNull(),
    action: text().notNull(),
    /** An account id or an invitation id. */
    subject: text().notNull(),
    detail: jsonb(),
  },
  (table) => [
    index('access_audit_subject').on(table.subject, table.at.desc().nullsFirst()),
    check('access_audit_actor_type_check', sql`actor_type in ('account', 'studio')`),
  ]
)

export type AccessInvitationRow = typeof accessInvitations.$inferSelect
