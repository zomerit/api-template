/**
 * Builds the database in DATABASE_URL from this api's migration files, by the rules every Sapilon
 * server uses: the platform's own migrations (`src/_internal/db/`), then each service's (`src/_internal/db/<service>/`, listed in `src/services.json`), then the app's (`db/`),
 * each by file name, each in its own transaction, recorded in `sapilon_migrations`. A migration
 * whose every schema statement creates something already there is recorded rather than failed (its
 * backfill still runs); one that is only partly there fails. `scripts/test-api.sh` runs this on its
 * fresh database, so a migration that would stop a new server stops the tests instead.
 *
 *   npx tsx src/_internal/scripts/migrate.ts
 *
 * The rules mirror Sapilon's runners — keep them the same.
 */
import { createHash } from 'crypto'
import fs from 'fs'
import path from 'path'
import { Client } from 'pg'

const API_ROOT = path.resolve(__dirname, '../../..')
const MIGRATION_FILE = /^\d{4}_.+\.sql$/
// "Already exists": relation/index, type/constraint, column, schema, function.
const DUPLICATE_OBJECT_CODES = new Set(['42P07', '42710', '42701', '42P06', '42723'])
// Leading comment lines allowed: a commented ADD VALUE must still commit before the transaction.
const ENUM_VALUE_ADD = /^(?:[ \t]*--[^\n]*\n)*\s*ALTER\s+TYPE\s+\S+\s+ADD\s+VALUE\s+/i
const DATA_STATEMENT = /^(INSERT|UPDATE|DELETE)\b/i

type Migration = { name: string; file: string }

function list(dir: string, prefix: string): Migration[] {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => MIGRATION_FILE.test(f))
    .sort((a, b) => a.localeCompare(b))
    .map((f) => ({ name: `${prefix}${f}`, file: path.join(dir, f) }))
}

function serviceKeys(): string[] {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(API_ROOT, 'src/services.json'), 'utf8')) as { services?: unknown }
    return Array.isArray(raw.services)
      ? raw.services.filter((k): k is string => typeof k === 'string' && /^[a-z][a-z0-9-]*$/.test(k))
      : []
  } catch {
    return []
  }
}

const isDataStatement = (stmt: string) => DATA_STATEMENT.test(stmt.replace(/^(\s*--[^\n]*\n)*\s*/, ''))

const checksum = (sql: string) => createHash('sha256').update(sql.replace(/\r\n/g, '\n').trimEnd()).digest('hex')

/** Resolves true when the migration's whole schema is already there (see the header). */
async function runStatements(client: Client, statements: string[]): Promise<boolean> {
  let firstDuplicate: Error | undefined
  let ran = 0
  for (const stmt of statements) {
    await client.query('SAVEPOINT stmt')
    try {
      await client.query(stmt)
      await client.query('RELEASE SAVEPOINT stmt')
      if (!isDataStatement(stmt)) ran += 1
    } catch (err) {
      const code = (err as Error & { code?: string }).code
      if (!code || !DUPLICATE_OBJECT_CODES.has(code)) throw err
      await client.query('ROLLBACK TO SAVEPOINT stmt')
      firstDuplicate ??= err as Error
    }
  }
  if (!firstDuplicate) return false
  if (ran > 0) throw firstDuplicate
  return true
}

async function main() {
  const migrations = [
    ...list(path.join(API_ROOT, 'src/_internal/db'), 'platform/'),
    // Each service in src/services.json (RFC 0127), in file order, before the app's own.
    ...serviceKeys().flatMap((key) => list(path.join(API_ROOT, 'src/_internal/db', key), `platform/${key}/`)),
    ...list(path.join(API_ROOT, 'db'), ''),
  ]
  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  try {
    await client.query(
      `CREATE TABLE IF NOT EXISTS sapilon_migrations (
         migration_name text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now(),
         checksum text
       )`
    )
    const { rows } = await client.query<{ migration_name: string }>('SELECT migration_name FROM sapilon_migrations')
    const applied = new Set(rows.map((r) => r.migration_name))

    for (const { name, file } of migrations.filter((m) => !applied.has(m.name))) {
      const sql = fs.readFileSync(file, 'utf8')
      const all = sql
        .split('--> statement-breakpoint')
        .map((s) => s.trim())
        .filter(Boolean)
      const where = path.relative(API_ROOT, file)
      try {
        // A new enum value can't be used in the transaction that adds it, so those commit first.
        for (const stmt of all.filter((s) => ENUM_VALUE_ADD.test(s))) {
          await client.query(
            /\bADD\s+VALUE\s+IF\s+NOT\s+EXISTS\b/i.test(stmt)
              ? stmt
              : stmt.replace(/\bADD\s+VALUE\s+/i, 'ADD VALUE IF NOT EXISTS ')
          )
        }
        await client.query('BEGIN')
        const present = await runStatements(
          client,
          all.filter((s) => !ENUM_VALUE_ADD.test(s))
        )
        await client.query('INSERT INTO sapilon_migrations (migration_name, checksum) VALUES ($1, $2)', [
          name,
          checksum(sql),
        ])
        await client.query('COMMIT')
        if (present) console.log(`migrate: recorded ${where} — everything it creates is already there`)
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {})
        console.error(`migration ${where} fails on a fresh database — every new server would stop at it:`)
        console.error(`  ${(err as Error).message}`)
        process.exitCode = 1
        return
      }
    }
  } finally {
    await client.end()
  }
}

main().catch((err: unknown) => {
  console.error(err)
  process.exit(1)
})
