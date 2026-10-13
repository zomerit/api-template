import { defineConfig } from 'drizzle-kit'
import { existsSync, readFileSync } from 'node:fs'
import app from '../../db/drizzle.config'

// The services the app turned on (RFC 0127): a push builds their tables too, and only theirs.
// No services.json → legacy mode, where Files and Notifications stay in the app's own schema.
function serviceSchemas(): string[] {
  if (!existsSync('./src/services.json')) return []
  const { services } = JSON.parse(readFileSync('./src/services.json', 'utf8')) as { services?: string[] }
  return (services ?? []).map((key) => `./src/_internal/features/${key}/schema.ts`).filter((file) => existsSync(file))
}

// The config for commands that compare against a live database — `push` (db:deploy, the api test
// suite's scratch database) and `studio`. They must see the platform tables too: without them a
// push would drop those tables, and stops at a prompt over their enums, which a table filter does
// not cover. `generate` keeps the app's own config, so it never writes the platform tables into
// the app's migrations. `sapilon_migrations` is the migration journal and is never touched.
export default defineConfig({
  ...app,
  schema: ['./src/db/schema.ts', './src/_internal/db/schema.ts', ...serviceSchemas()],
  tablesFilter: ['!sapilon_migrations'],
})
