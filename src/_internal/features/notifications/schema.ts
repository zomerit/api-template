import { sql } from 'drizzle-orm'
import { index, pgTable, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core'

// RFC 0107 §5 — the push half of the Notifications service. The plugin owns the table definitions
// and the app's `db/schema.ts` re-exports them, so drizzle-kit picks them up for migrations.
//
// `accountId` carries no foreign key, for the same reason as the File service's `ownerId`: the
// plugin is framework-owned and cannot name the app's user table without making `db/schema.ts`
// and this module circular. The plugin drops a device the push service reports gone; an app that
// deletes accounts deletes their devices too (`removePushDevices`).

export const notificationDevices = pgTable(
  'notification_devices',
  {
    id: uuid()
      .default(sql`gen_uuid_v7()`)
      .primaryKey()
      .notNull(),
    accountId: uuid('account_id').notNull(),
    /** The push service URL for this device — unique; a device signing in as someone else moves over. */
    endpoint: text().notNull(),
    p256dh: text().notNull(),
    auth: text().notNull(),
    /** The device's IANA time zone — when a wall-clock time (a 09:30 reminder) happens there. */
    timeZone: varchar('time_zone').notNull(),
    createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    unique('notification_devices_endpoint_unique').on(table.endpoint),
    index('notification_devices_account_idx').on(table.accountId),
  ]
)

/** One row per (device, dedupe key) sent — how `notify` never pushes the same thing twice. */
export const notificationDeliveries = pgTable(
  'notification_deliveries',
  {
    id: uuid()
      .default(sql`gen_uuid_v7()`)
      .primaryKey()
      .notNull(),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => notificationDevices.id, { onDelete: 'cascade' }),
    dedupeKey: varchar('dedupe_key').notNull(),
    sentAt: timestamp('sent_at', { mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    unique('notification_deliveries_device_key_unique').on(table.deviceId, table.dedupeKey),
    index('notification_deliveries_sent_at_idx').on(table.sentAt),
  ]
)

export type PushDevice = typeof notificationDevices.$inferSelect
