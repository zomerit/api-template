import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'

// A scratch Postgres database built from the platform migration (db/0000_access.sql), for the plugin's DB-backed tests. The
// server is the one DATABASE_URL names; without one reachable the suites skip.
const adminUrl = process.env.DATABASE_URL

/** Synchronous, because `describe.skipIf` needs the answer before the suite is collected. */
export const databaseReachable =
  !!adminUrl &&
  spawnSync(
    process.execPath,
    [
      '-e',
      `const{Client}=require('pg');const c=new Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:1500});c.connect().then(()=>c.end()).then(()=>process.exit(0),()=>process.exit(1))`,
    ],
    { env: process.env, cwd: process.cwd() }
  ).status === 0

export async function createScratchDatabase(): Promise<{
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: NodePgDatabase<any>
  pool: Pool
  drop(): Promise<void>
}> {
  const name = `access_test_${randomUUID().replace(/-/g, '').slice(0, 12)}`
  const admin = new Pool({ connectionString: adminUrl, max: 1 })
  await admin.query(`create database ${name}`)
  const url = new URL(adminUrl!)
  url.pathname = `/${name}`
  const pool = new Pool({ connectionString: url.toString(), max: 4 })
  // Dropping the database `with (force)` can reach a client still closing its socket; that is expected.
  pool.on('error', () => {})
  await pool.query('create extension if not exists pgcrypto')
  await pool.query(
    `create or replace function public.gen_uuid_v7() returns uuid language sql as $$ select gen_random_uuid() $$`
  )
  // A stand-in for the app's accounts table, for the member listing's join.
  await pool.query(
    `create table accounts (id uuid primary key default gen_random_uuid(), email varchar, first_name varchar, last_name varchar, created timestamp default now())`
  )
  const migrations = join(__dirname, '../../db')
  for (const file of readdirSync(migrations)
    .filter((name) => /^\d{4}_.*\.sql$/.test(name))
    .sort()) {
    for (const statement of readFileSync(join(migrations, file), 'utf8').split('--> statement-breakpoint')) {
      await pool.query(statement)
    }
  }
  return {
    db: drizzle(pool),
    pool,
    drop: async () => {
      await pool.end()
      await admin.query(`drop database if exists ${name} with (force)`)
      await admin.end()
    },
  }
}
