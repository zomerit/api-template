import { sql } from 'drizzle-orm'
import { check, integer, pgTable, text, timestamp, uniqueIndex, uuid, varchar } from 'drizzle-orm/pg-core'

// RFC 0126 §11 — which Quick help tours each person has seen. Created by the platform migration
// `_internal/db/0002_tour_progress.sql`; this mirrors it for queries.
//
// `account_id` carries no foreign key, like the other plugins' tables: a platform table never names
// the app's user table.

export const TOUR_PROGRESS_STATUSES = ['started', 'completed', 'skipped', 'declined'] as const
export const TOUR_VARIANTS = ['desktop', 'mobile'] as const

export const tourProgress = pgTable(
  'tour_progress',
  {
    id: uuid()
      .default(sql`gen_uuid_v7()`)
      .primaryKey()
      .notNull(),
    accountId: uuid('account_id').notNull(),
    tourId: varchar('tour_id', { length: 64 }).notNull(),
    version: integer().default(1).notNull(),
    status: text().$type<(typeof TOUR_PROGRESS_STATUSES)[number]>().notNull(),
    step: varchar({ length: 64 }),
    variant: varchar({ length: 8 }).$type<(typeof TOUR_VARIANTS)[number]>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('tour_progress_account_tour').on(table.accountId, table.tourId),
    check('tour_progress_status_check', sql`status in ('started', 'completed', 'skipped', 'declined')`),
    check('tour_progress_variant_check', sql`variant in ('desktop', 'mobile')`),
  ]
)

export type TourProgressRow = typeof tourProgress.$inferSelect
