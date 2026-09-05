import { sql } from 'drizzle-orm'
import { bigint, index, pgEnum, pgTable, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core'

// RFC 0073 §5.2 — metadata for objects the File service stores. Bytes never live in
// Postgres; only this row does.
//
// The plugin owns the table definition and the app's `db/schema.ts` re-exports it, so
// drizzle-kit picks it up for migrations and `db.query.files` resolves in app code. The
// plugin itself never uses `db.query.files` — it goes through the core query builder with
// the table object below, which works regardless of what the host app registered on `db`.
//
// `ownerId` deliberately carries no foreign key: the plugin is framework-owned and cannot
// name the app's user table, and importing the app schema here would make `db/schema.ts`
// and this module circular. It is a soft reference, exactly like `entityTable`/`entityId`.

export const fileVisibility = pgEnum('FileVisibility', ['public', 'private', 'tmp'])
export const fileStatus = pgEnum('FileStatus', ['pending', 'ready'])

export const files = pgTable(
  'files',
  {
    id: uuid()
      .default(sql`gen_uuid_v7()`)
      .primaryKey()
      .notNull(),
    // Object key: `<appKey>/<visibility>/<uuid>/<filename>` (RFC 0073 §4).
    key: varchar().notNull(),
    filename: varchar().notNull(),
    contentType: varchar('content_type').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    visibility: fileVisibility().notNull(),
    // The app user who uploaded/owns the file (authorization stays the app's concern).
    ownerId: uuid('owner_id'),
    // Soft link to the app entity this file is attached to (RFC 0073 §3 use case 2).
    entityTable: varchar('entity_table'),
    entityId: uuid('entity_id'),
    // `pending` between createUpload and completeUpload; only `ready` rows are served.
    status: fileStatus().default('pending').notNull(),
    createdAt: timestamp('created_at', { mode: 'date' }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { mode: 'date' }).defaultNow().notNull(),
  },
  (table) => [
    unique('files_key_unique').on(table.key),
    index('files_entity_idx').on(table.entityTable, table.entityId),
    index('files_owner_idx').on(table.ownerId),
  ]
)

export type FileRow = typeof files.$inferSelect
