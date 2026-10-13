import { PLATFORM_TABLES } from '../_internal/db/platform-tables'
import { defineConfig } from 'drizzle-kit'

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './db',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? '',
  },
  // Postgres enum types are PascalCase ("OrgSize", "TaskStatus", …); only column
  // names are snake_cased.
  casing: 'snake_case',
  // The platform's tables (RFC 0127) are not the app's: `db:pull` must never copy them into schema.ts.
  tablesFilter: [...PLATFORM_TABLES.map((table) => `!${table}`)],
})
