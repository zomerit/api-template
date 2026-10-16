import { randomBytes } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'

/**
 * A scratch Postgres schema holding one or more services' tables (RFC 0127 service tracks), for
 * tests that need real SQL — `SKIP LOCKED`, unique keys, pgvector. Built from the service's own
 * migration files, in a schema of its own so it never touches the database's real tables, and
 * dropped afterwards. Needs `DATABASE_URL` (the api test run sets it); `gen_uuid_v7()` comes from
 * `public`, where every Sapilon database has it.
 */
export type ServiceTestDb = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the plugins' schemas vary
  db: NodePgDatabase<any>
  pool: Pool
  schema: string
  drop(): Promise<void>
}

export const hasTestDatabase = (): boolean => Boolean(process.env.DATABASE_URL)

export async function createServiceTestDb(services: string[]): Promise<ServiceTestDb> {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is required for service database tests')
  const schema = `t_${randomBytes(6).toString('hex')}`
  const admin = new Pool({ connectionString: url, max: 1 })
  await admin.query(`CREATE SCHEMA "${schema}"`)
  await admin.end()

  const pool = new Pool({ connectionString: url, max: 8, options: `-c search_path=${schema},public` })
  for (const service of services) {
    const dir = join(__dirname, '..', 'db', service)
    for (const file of readdirSync(dir)
      .filter((f) => /^\d{4}_.+\.sql$/.test(f))
      .sort()) {
      // The tracks name their own objects `"public"."x"`; here they live in the scratch schema.
      const sql = readFileSync(join(dir, file), 'utf8').replace(/"public"\./g, '')
      for (const statement of sql.split('--> statement-breakpoint')) {
        if (statement.trim()) await pool.query(statement)
      }
    }
  }
  return {
    db: drizzle(pool),
    pool,
    schema,
    async drop() {
      await pool.end()
      const cleanup = new Pool({ connectionString: url, max: 1 })
      await cleanup.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
      await cleanup.end()
    },
  }
}

/** Whether this Postgres can create the pgvector extension (AI search's tests skip without it). */
export async function hasPgvector(): Promise<boolean> {
  if (!process.env.DATABASE_URL) return false
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 })
  try {
    const { rows } = await pool.query(`SELECT 1 FROM pg_available_extensions WHERE name = 'vector'`)
    return rows.length > 0
  } finally {
    await pool.end()
  }
}
