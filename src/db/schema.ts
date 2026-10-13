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

// ─── Platform tables ─────────────────────────────────────────────────────────
// The platform's tables — the access model's (RFC 0112), tours', and each service's (Files,
// Notifications; RFC 0127) — are not re-exported here: they are created by the platform's own
// migrations in `src/_internal/db/`, which run before yours. Never write a migration for them or
// re-export them here — `db:generate` would copy them into `db/`. To read one, import it from its
// plugin (`@internal/features/files/schema`); `db.query.files` still works.
