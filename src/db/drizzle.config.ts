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
})
