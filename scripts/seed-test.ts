/**
 * Deterministic seed for the per-run test database (RFC 0039 §7). `scripts/test-api.sh`
 * runs this against the freshly migrated `test_*` database before the api tests start —
 * tests must never depend on data a user accumulated in a working database.
 *
 * Extend this file alongside new tests: add the rows a feature's tests need inside
 * `seedFeatures()`, keyed by feature so the file stays readable.
 */
import * as schema from '../src/db/schema'
import { drizzle } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'

// A direct connection — the app's `db` proxy needs the full initConfig() boot, which a
// seed script must not depend on.
const pool = new Pool({ connectionString: process.env.DATABASE_URL })
const db = drizzle(pool, { schema })

/** The one account every api test authenticates as. */
export const TEST_USER = {
  email: 'test-user@example.test',
  firstName: 'Test',
  lastName: 'User',
}

async function seedFeatures(): Promise<void> {
  // Per-feature seed rows go here, e.g.:
  // await db.insert(schema.invoices).values([{ … }])
}

async function main() {
  // Feature seeds assume the base rows (test user) exist first.
  await db.insert(schema.accounts).values(TEST_USER as any)
  await seedFeatures()
  // eslint-disable-next-line no-console
  console.log('seed-test: done')
  await pool.end()
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('seed-test: failed', err)
  process.exit(1)
})
