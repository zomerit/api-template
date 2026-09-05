import { db } from '@/app'
import { sql } from 'drizzle-orm'

/**
 * A file's id has to exist before the row does — the object key embeds it, and the key is
 * what the upload URL is signed against. Taken from the same `gen_uuid_v7()` the column
 * defaults to, so ids stay time-ordered rather than dropping to a random v4 here.
 */
export async function newFileId(): Promise<string> {
  const result = await db.execute<{ id: string }>(sql`select gen_uuid_v7() as id`)
  const id = result.rows[0]?.id
  if (!id) throw new Error('Could not generate a file id')
  return id
}
