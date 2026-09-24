/**
 * Keep the Drizzle migration journal and snapshots describing `src/db/schema.ts` — without the
 * interactive prompts `drizzle-kit generate` needs for a rename.
 *
 *   npm run db:snapshot             → adopt new hand-written migrations into the journal and
 *                                     rewrite the newest snapshot from schema.ts
 *   npm run db:snapshot -- --check  → change nothing; exit 1 if the journal or snapshot is stale
 *
 * A hand-written migration (a rename, a data fix) leaves the snapshot behind schema.ts: the next
 * `db:generate` would re-emit its changes, and anything that reads the snapshot shows the old
 * schema. This script regenerates the snapshot from schema.ts, but only where a migration
 * accounts for the difference — a schema change with no migration at all is reported, never
 * papered over, because the database would never receive it.
 */
import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import { generateDrizzleJson } from 'drizzle-kit/api'
import config from '../src/db/drizzle.config'
import * as schema from '../src/db/schema'

type JournalEntry = { idx: number; version: string; when: number; tag: string; breakpoints: boolean }
type Journal = { version: string; dialect: string; entries: JournalEntry[] }
type Snapshot = Record<string, unknown> & { id: string; prevId: string }

const API_ROOT = path.resolve(__dirname, '..')
const OUT_DIR = path.resolve(API_ROOT, config.out ?? 'db')
const META_DIR = path.join(OUT_DIR, 'meta')
const JOURNAL_PATH = path.join(META_DIR, '_journal.json')
const MIGRATION_FILE = /^(\d{4})_(.+)\.sql$/

const check = process.argv.includes('--check')

const snapshotPath = (idx: number) => path.join(META_DIR, `${String(idx).padStart(4, '0')}_snapshot.json`)
const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf-8')) as T
const writeJson = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n')

/** A snapshot's content, ignoring its place in the chain — for "do these describe the same schema?". */
function shape(snapshot: Record<string, unknown>): string {
  const { id: _id, prevId: _prevId, ...rest } = snapshot
  const sorted = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(sorted)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value as object)
              .sort()
              .map((key) => [key, sorted((value as Record<string, unknown>)[key])])
          )
        : value
  return JSON.stringify(sorted(rest))
}

async function main() {
  if (!fs.existsSync(JOURNAL_PATH)) {
    console.error(
      `No migration journal at ${path.relative(API_ROOT, JOURNAL_PATH)} — run \`npm run db:generate\` first.`
    )
    process.exit(1)
  }
  const journal = readJson<Journal>(JOURNAL_PATH)
  const lastIdx = journal.entries.reduce((max, entry) => Math.max(max, entry.idx), -1)
  const journaled = new Set(journal.entries.map((entry) => entry.tag))

  // Migrations written by hand after the newest journaled one. Older unjournaled files are left
  // alone: they are applied from the files themselves and were never part of this chain.
  const adoptable = fs
    .readdirSync(OUT_DIR)
    .map((file) => MIGRATION_FILE.exec(file))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({ idx: Number(match[1]), tag: match[0].slice(0, -'.sql'.length) }))
    .filter((migration) => migration.idx > lastIdx && !journaled.has(migration.tag))
    .sort((a, b) => a.idx - b.idx)

  const problems: string[] = []
  adoptable.forEach((migration, i) => {
    if (migration.idx !== lastIdx + 1 + i) {
      problems.push(
        `${migration.tag}.sql is numbered ${migration.idx}, but the next migration number is ${lastIdx + 1 + i} — rename the file.`
      )
    }
  })
  if (problems.length > 0) fail(problems)

  const fromSchema = (prevId: string) =>
    generateDrizzleJson(schema, prevId, undefined, config.casing) as unknown as Snapshot

  const entries = [...journal.entries.map((entry) => entry.idx), ...adoptable.map((migration) => migration.idx)]
  const newestIdx = Math.max(...entries)
  const existing = entries
    .filter((idx) => fs.existsSync(snapshotPath(idx)))
    .sort((a, b) => b - a)
    .map((idx) => ({ idx, snapshot: readJson<Snapshot>(snapshotPath(idx)) }))
  const newest = existing[0]?.idx === newestIdx ? existing[0].snapshot : undefined
  const previous = newest ? existing[1]?.snapshot : existing[0]?.snapshot

  const expected = fromSchema(previous?.id ?? '00000000-0000-0000-0000-000000000000')
  const upToDate = newest !== undefined && shape(newest) === shape(expected)

  if (adoptable.length === 0 && upToDate) {
    console.log('Migration journal and snapshot match src/db/schema.ts.')
    return
  }

  // The newest snapshot may be rewritten only when a migration accounts for the difference: one
  // this run adopts, one with no snapshot yet, or one `db:generate --custom` wrote (its snapshot
  // is a copy of the previous one). Otherwise schema.ts changed with no migration at all.
  const customCopy = newest !== undefined && previous !== undefined && shape(newest) === shape(previous)
  const covered = adoptable.length > 0 || newest === undefined || customCopy
  if (!covered) {
    fail([
      'src/db/schema.ts has changes no migration covers — run `npm run db:generate`, or write the migration by hand ' +
        '(`npm run db:generate -- --custom --name <what_it_does>`) and then run `npm run db:snapshot`.',
    ])
  }

  if (check) {
    fail([
      ...adoptable.map((migration) => `db/${migration.tag}.sql is not in the migration journal.`),
      `db/meta/${path.basename(snapshotPath(newestIdx))} does not describe src/db/schema.ts.`,
      'Run `npm run db:snapshot` to fix it.',
    ])
  }

  for (const migration of adoptable) {
    journal.entries.push({ idx: migration.idx, version: '7', when: Date.now(), tag: migration.tag, breakpoints: true })
    console.log(`Adopted db/${migration.tag}.sql into the migration journal.`)
  }
  writeJson(JOURNAL_PATH, journal)

  writeJson(snapshotPath(newestIdx), { ...expected, id: newest?.id ?? randomUUID() })
  console.log(`Wrote db/meta/${path.basename(snapshotPath(newestIdx))} from src/db/schema.ts.`)
}

function fail(lines: string[]): never {
  for (const line of lines) console.error(line)
  process.exit(1)
}

main().catch((error: unknown) => {
  console.error(error)
  process.exit(1)
})
