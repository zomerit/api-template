import { config } from '@/config'
import * as schema from '@/db/schema'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import { logger } from './logger'

export type Db = NodePgDatabase<typeof schema>

let client: Db | null = null

function getClient(): Db {
  if (!config.databaseUrl) {
    // This means code is trying to use DB before `initConfig()` or without any DB configured.
    logger.error('Database URL is empty. Did you forget to call initConfig() before using `db`?')
    throw new Error('DATABASE_URL is empty (config.databaseUrl). initConfig() must run before using `db`.')
  }

  if (!client) {
    const pool = new Pool({ connectionString: config.databaseUrl })
    client = drizzle(pool, { schema })
  }
  return client
}

// IMPORTANT: Do NOT decide `db` at module import time.
// `config.databaseUrl` is populated later by `initConfig()`, especially in Lambda.
export const db = new Proxy({} as Db, {
  get(_, prop: string | symbol) {
    const c = getClient()
    const value = (c as unknown as Record<string | symbol, unknown>)[prop]
    // Drizzle query-builder methods rely on `this`, so bind functions to the real client.
    return typeof value === 'function' ? value.bind(c) : value
  },
}) as Db
