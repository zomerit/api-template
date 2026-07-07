import { pgTable, unique, timestamp, uuid, varchar } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'

export const accounts = pgTable(
  'accounts',
  {
    id: uuid()
      .default(sql`gen_uuid_v7()`)
      .primaryKey()
      .notNull(),
    created: timestamp({ mode: 'date' }),
    email: varchar(),
    firstName: varchar('first_name'),
    lastName: varchar('last_name'),
    mobile: varchar(),
  },
  (table) => [unique('unique_email').on(table.email)]
)

export type Account = typeof accounts.$inferSelect

// One row per sendEmail() call — powers the per-day quota check and, in the Build
// sandbox (no SES access), doubles as the log transport's delivery record (RFC 0046 §5).
export const emailSendLog = pgTable('email_send_log', {
  id: uuid()
    .default(sql`gen_uuid_v7()`)
    .primaryKey()
    .notNull(),
  to: varchar().notNull(),
  subject: varchar().notNull(),
  transport: varchar().notNull(), // 'log' | 'ses'
  messageId: varchar(),
  sentAt: timestamp({ mode: 'date' }).defaultNow().notNull(),
})

export type EmailSendLog = typeof emailSendLog.$inferSelect
