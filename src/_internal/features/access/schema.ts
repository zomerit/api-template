import { sql } from 'drizzle-orm'
import { check, index, pgEnum, pgTable, primaryKey, timestamp, uuid, varchar } from 'drizzle-orm/pg-core'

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
