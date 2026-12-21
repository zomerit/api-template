import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PLATFORM_TABLES } from './platform-tables'

// Every table the platform SQL creates and keeps (core track and service tracks).
function tablesFromSql(): string[] {
  const tables = new Set<string>()
  const dirs = [
    '.',
    ...readdirSync(__dirname, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name),
  ]
  for (const dir of dirs) {
    for (const file of readdirSync(join(__dirname, dir))
      .filter((f) => /^\d{4}_.+\.sql$/.test(f))
      .sort()) {
      const sql = readFileSync(join(__dirname, dir, file), 'utf8')
      for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?(?:"?\w+"?\.)?"?(\w+)"?/g)) tables.add(m[1])
      for (const m of sql.matchAll(/DROP TABLE (?:IF EXISTS )?(?:"?\w+"?\.)?"?(\w+)"?/g)) tables.delete(m[1])
    }
  }
  return [...tables]
}

describe('PLATFORM_TABLES', () => {
  it('lists exactly the tables the platform SQL creates, plus the migration journal', () => {
    expect([...PLATFORM_TABLES].sort()).toEqual([...tablesFromSql(), 'sapilon_migrations'].sort())
  })
})
