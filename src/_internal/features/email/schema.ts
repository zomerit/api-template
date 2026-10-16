import { sql } from 'drizzle-orm'
import { index, pgEnum, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core'

// RFC 0132 §10 — the Email service's own tables, created by `_internal/db/email/` only while the
// service is on. `email_messages` is every message the app asked to send, whatever happened to it;
// bodies are kept only for `captured` and `held` messages (the Studio's preview), never for sent mail.

export const emailStatus = pgEnum('EmailStatus', [
  'captured',
  'held',
  'suppressed',
  'sent',
  'delivered',
  'bounced',
  'complained',
  'rejected',
  'failed',
])

export const emailMessages = pgTable(
  'email_messages',
  {
    id: uuid()
      .default(sql`gen_uuid_v7()`)
      .primaryKey()
      .notNull(),
    /** The provider's message id — how delivery events find their message. */
    providerId: text('provider_id').unique(),
    dedupeKey: text('dedupe_key').unique(),
    tag: text(),
    fromAddress: text('from_address').notNull(),
    toAddresses: text('to_addresses').array().notNull(),
    ccAddresses: text('cc_addresses')
      .array()
      .default(sql`'{}'`)
      .notNull(),
    bccAddresses: text('bcc_addresses')
      .array()
      .default(sql`'{}'`)
      .notNull(),
    subject: text().notNull(),
    bodyHtml: text('body_html'),
    bodyText: text('body_text'),
    status: emailStatus().notNull(),
    statusDetail: text('status_detail'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [index('email_messages_created_at_idx').on(table.createdAt)]
)

/** Addresses this server never mails again: a hard bounce or a complaint (RFC 0132 §7). */
export const emailSuppressions = pgTable('email_suppressions', {
  address: text().primaryKey().notNull(),
  reason: text().notNull(),
  messageId: uuid('message_id').references(() => emailMessages.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
})

export type EmailMessageRow = typeof emailMessages.$inferSelect
export type EmailStatus = (typeof emailStatus.enumValues)[number]
