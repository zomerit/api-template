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
