import {
  bigint,
  index,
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

export const fileVisibility = pgEnum("FileVisibility", [
  "public",
  "private",
  "tmp",
]);
export const fileStatus = pgEnum("FileStatus", ["pending", "ready"]);

export const files = pgTable(
  "files",
  {
    id: uuid()
      .default(sql`gen_uuid_v7()`)
      .primaryKey()
      .notNull(),
    // Object key: `<appKey>/<visibility>/<uuid>/<filename>` (RFC 0073 §4).
    key: varchar().notNull(),
    filename: varchar().notNull(),
    contentType: varchar("content_type").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    visibility: fileVisibility().notNull(),
    // The app user who uploaded/owns the file (authorization stays the app's concern).
    ownerId: uuid("owner_id").references(() => accounts.id),
    // Soft link to the app entity this file is attached to (RFC 0073 §3 use case 2).
    entityTable: varchar("entity_table"),
    entityId: uuid("entity_id"),
    // `pending` between createUpload and completeUpload; only `ready` rows are served.
    status: fileStatus().default("pending").notNull(),
    createdAt: timestamp("created_at", { mode: "date" }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { mode: "date" }).defaultNow().notNull(),
  },
  (table) => [
    unique("files_key_unique").on(table.key),
    index("files_entity_idx").on(table.entityTable, table.entityId),
    index("files_owner_idx").on(table.ownerId),
  ],
);

export type FileRow = typeof files.$inferSelect;
