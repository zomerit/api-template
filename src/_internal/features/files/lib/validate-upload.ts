import { db } from '@/app'
import { config } from '@/config'
import { sql } from 'drizzle-orm'
import { fileTooLarge, quotaExceeded, typeRejected } from '../errors'
import { files } from '../schema'
import { isContentTypeAllowed, normalizeContentType } from './content-type'

const BYTES_PER_MB = 1024 * 1024
const BYTES_PER_GB = 1024 * BYTES_PER_MB

/**
 * Everything checked before an object is allowed in — size, type, and the project's storage
 * quota (RFC 0073 §6). Runs at presign time so the client is told *before* it spends an
 * upload; the presign policy pins size and content type again at the bucket, so a client that
 * lies about either is rejected there too.
 *
 * Past quota, uploads fail and reads keep working — never hold a user's data hostage.
 */
export async function validateUpload(contentType: string, sizeBytes: number): Promise<void> {
  const { maxSizeMb, allowedContentTypes, quotaGb } = config.files

  if (sizeBytes > maxSizeMb * BYTES_PER_MB) throw fileTooLarge(maxSizeMb)
  if (!isContentTypeAllowed(contentType, allowedContentTypes)) throw typeRejected(normalizeContentType(contentType))

  const quotaBytes = quotaGb * BYTES_PER_GB
  if (quotaBytes > 0 && (await storageUsedBytes()) + sizeBytes > quotaBytes) throw quotaExceeded(quotaGb)
}

/** Bytes this app currently holds. Counts pending rows too — an upload in flight is committed space. */
export async function storageUsedBytes(): Promise<number> {
  const [row] = await db.select({ total: sql<string>`coalesce(sum(${files.sizeBytes}), 0)` }).from(files)
  return Number(row?.total ?? 0)
}
