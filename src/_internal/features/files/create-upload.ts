import { db } from '@/app'
import { config } from '@/config'
import { filesDriver } from './drivers'
import { buildFileKey, newFileId, sanitizeFilename, sweepAbandonedUploadsInBackground, validateUpload } from './lib'
import { files } from './schema'
import type { CreateUploadArgs, CreateUploadResult } from './types'
import { requireService } from '@internal/features/services'

/**
 * Step one of a direct browser upload (RFC 0073 §5.1): validate, reserve the row, and hand
 * back a one-shot URL the browser PUTs the blob straight to. The bytes never pass through
 * this api — which is not an optimisation but the only design that works, since the Live
 * runtime caps request payloads well below the file sizes apps need (RFC 0073 §2).
 *
 * The row lands as `pending` and is only served once `completeUpload` has seen the object.
 *
 * Wrap this in your own route handler, with your own authorization check — the plugin issues
 * URLs, your feature code decides who may ask.
 */
export async function createUpload(args: CreateUploadArgs): Promise<CreateUploadResult> {
  requireService('files', 'createUpload')
  const visibility = args.visibility ?? 'private'
  const filename = sanitizeFilename(args.filename)

  // Reservations nobody completed would otherwise hold quota forever.
  sweepAbandonedUploadsInBackground()
  await validateUpload(args.contentType, args.sizeBytes)

  const fileId = await newFileId()
  const key = buildFileKey(config.files.appKey, visibility, fileId, filename)
  const { url, headers } = await filesDriver().presignPut(key, args.contentType, args.sizeBytes)

  await db.insert(files).values({
    id: fileId,
    key,
    filename,
    contentType: args.contentType,
    sizeBytes: args.sizeBytes,
    visibility,
    ownerId: args.ownerId ?? null,
    entityTable: args.entity?.table ?? null,
    entityId: args.entity?.id ?? null,
    status: 'pending',
  })

  return { fileId, uploadUrl: url, headers }
}
