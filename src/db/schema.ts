import {
  pgEnum,
  pgTable,
  timestamp,
  unique,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const accounts = pgTable(
  "accounts",
  {
    id: uuid()
      .default(sql`gen_uuid_v7()`)
      .primaryKey()
      .notNull(),
    created: timestamp({ mode: "date" }),
    email: varchar(),
    firstName: varchar("first_name"),
    lastName: varchar("last_name"),
    mobile: varchar(),
  },
  (table) => [unique("unique_email").on(table.email)],
);

export type Account = typeof accounts.$inferSelect;

// One row per sendEmail() call — powers the per-day quota check and, in the Build
// sandbox (no SES access), doubles as the log transport's delivery record (RFC 0046 §5).
export const emailSendLog = pgTable("email_send_log", {
  id: uuid()
    .default(sql`gen_uuid_v7()`)
    .primaryKey()
    .notNull(),
  to: varchar().notNull(),
  subject: varchar().notNull(),
  transport: varchar().notNull(), // 'log' | 'ses'
  messageId: varchar(),
  sentAt: timestamp({ mode: "date" }).defaultNow().notNull(),
});

export type EmailSendLog = typeof emailSendLog.$inferSelect;

// ─── File service (RFC 0073 §5.2) ────────────────────────────────────────────
// Metadata for objects the `_internal/features/files` plugin stores in the
// project's file storage. Bytes never live in Postgres — only this row does.
//
// The plugin owns the definition; it is re-exported here so drizzle-kit sees it
// for migrations and `db.query.files` resolves. Add app columns by extending your
// own tables and pointing at a file id, never by editing the plugin's table.
export {
  fileStatus,
  fileVisibility,
  files,
  type FileRow,
} from "@internal/features/files/schema";

// ─── Notifications service (RFC 0107 §5) ─────────────────────────────────────
// The devices that allowed push, and what was already sent to each — owned by the
// `_internal/features/notifications` plugin, re-exported here so drizzle-kit sees them.
export {
  notificationDeliveries,
  notificationDevices,
  type PushDevice,
} from "@internal/features/notifications/schema";

// ─── Platform tables ─────────────────────────────────────────────────────────
// Newer plugin tables (the access model's, RFC 0112) are not re-exported here: they are created
// by the platform's own migrations in `src/_internal/db/`, which run before yours. Never write a
// migration for them or re-export them here — `db:generate` would copy them into `db/`.
