/**
 * Row-level security only means something when the login a run uses is subject to it and the app
 * does not skip it as the tables' owner. This checks both on the database in DATABASE_URL, after
 * the migrations built it, and stops `scripts/test-api.sh` with a plain sentence when either is
 * false — instead of letting a tenant-isolation test pass or fail for a reason nobody can see.
 *
 *   DATABASE_URL=… npx tsx src/_internal/scripts/check-rls.ts
 *
 * A database with no policies is never stopped. Exit 0 prints nothing.
 */
import { Client } from 'pg'
import { rlsProblem, type LoginRow, type PolicyTable } from '../utils/rls-problem'

const POLICY_TABLES = `
  SELECT n.nspname AS schema, c.relname AS "table", c.relforcerowsecurity AS forced,
         pg_get_userbyid(c.relowner) = current_user AS owned
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p') AND c.relrowsecurity
     AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_%'
   ORDER BY n.nspname, c.relname`

// Amazon RDS: a member of rds_superuser skips policies though its rolbypassrls is false (seen on the Build database server, RFC 0147 §2.3).
const LOGIN =
  "SELECT current_user AS role, rolsuper, (rolbypassrls OR EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname = 'rds_superuser' AND pg_has_role(current_user, r.oid, 'MEMBER'))) AS rolbypassrls FROM pg_roles WHERE rolname = current_user"

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL
  if (!url) {
    console.error('DATABASE_URL is required')
    return 1
  }
  // node-postgres reads `sslmode=no-verify` itself; nothing to translate here.
  const client = new Client({ connectionString: url })
  await client.connect()
  try {
    const tables = (await client.query<PolicyTable>(POLICY_TABLES)).rows
    if (tables.length === 0) return 0
    const login = (await client.query<LoginRow>(LOGIN)).rows[0]
    const problem = rlsProblem(tables, login, process.env.TEST_DATABASE_GIVEN === '1')
    if (!problem) return 0
    console.error(problem)
    return 1
  } finally {
    await client.end().catch(() => undefined)
  }
}

if (require.main === module) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(`could not check row-level security: ${(e as Error).message}`)
      process.exit(1)
    }
  )
}
