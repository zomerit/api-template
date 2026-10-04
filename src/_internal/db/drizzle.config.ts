import { defineConfig } from 'drizzle-kit'
import app from '../../db/drizzle.config'

// The config for commands that compare against a live database — `push` (db:deploy, the api test
// suite's scratch database) and `studio`. They must see the platform tables too: without them a
// push would drop those tables, and stops at a prompt over their enums, which a table filter does
// not cover. `generate` keeps the app's own config, so it never writes the platform tables into
// the app's migrations. `sapilon_migrations` is the migration journal and is never touched.
export default defineConfig({
  ...app,
  schema: ['./src/db/schema.ts', './src/_internal/db/schema.ts'],
  tablesFilter: ['!sapilon_migrations'],
})
