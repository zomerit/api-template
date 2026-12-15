import { config } from '@/config'
import * as appSchema from '@/db/schema'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { Pool } from 'pg'
import * as platformSchema from '../db/schema'
import * as filesSchema from '../features/files/schema'
import * as notificationsSchema from '../features/notifications/schema'
import * as emailSchema from '../features/email/schema'
import * as jobsSchema from '../features/jobs/schema'
import * as searchSchema from '../features/search/schema'
import * as mcpSchema from '../features/mcp/schema'
import { logger } from './logger'

// The app's tables plus the platform track's (`_internal/db/schema.ts`), which the app's schema
// does not re-export, plus every service's (RFC 0127) — on or off, so `db.query.files` type-checks in
// every project. A query against a table of a service that is off fails at runtime; the plugin's
// own `requireService` has already thrown by then.
const schema = {
  ...appSchema,
  ...platformSchema,
  ...filesSchema,
  ...notificationsSchema,
  ...emailSchema,
  ...jobsSchema,
  ...searchSchema,
  ...mcpSchema,
}

export type Db = NodePgDatabase<typeof schema>

let client: Db | null = null

function getClient(): Db {
  if (!config.databaseUrl) {
    // This means code is trying to use DB before `initConfig()` or without any DB configured.
    logger.error('Database URL is empty. Did you forget to call initConfig() before using `db`?')
    throw new Error('DATABASE_URL is empty (config.databaseUrl). initConfig() must run before using `db`.')
  }

  if (!client) {
    // A Lambda execution environment handles one request at a time — a bigger pool
    // just multiplies idle connections per concurrent container and can exhaust
    // Postgres max_connections at scale (use RDS Proxy beyond that).
    const pool = new Pool({ connectionString: config.databaseUrl, max: config.runningOnLambda ? 1 : 10 })
    // node-postgres emits 'error' on the pool when an idle client's connection is
    // terminated server-side (pg_terminate_backend, RDS failover/maintenance, the
    // backup restore's database swap). With no listener, Node treats this as an
    // unhandled 'error' event and crashes the process. Logging it lets the pool
    // simply discard the dead client and reconnect on the next query.
    pool.on('error', (err) => {
      logger.warn(`Postgres pool idle client error: ${err.message}`)
    })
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
