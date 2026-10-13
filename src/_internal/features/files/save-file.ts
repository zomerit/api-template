import { db } from '@/app'
import { config } from '@/config'
import { filesDriver } from './drivers'
import { buildFileKey, newFileId, sanitizeFilename, validateUpload } from './lib'
import { files } from './schema'
import { toFileRef, type FileRef, type SaveFileArgs } from './types'
import { requireService } from '@internal/features/services'

/**
 * Server-side write (RFC 0073 §5.1) — for files the app itself produces: a PDF invoice, a CSV
 * export, a generated report. No browser is involved, so there is no presign step and the row
 * is `ready` the moment the object lands.
 *
 * Never write these to local disk yourself: a Live container has no durable filesystem, so a
 * file written outside the plugin is gone by the next request.
 */
export async function saveFile(args: SaveFileArgs): Promise<FileRef> {
  requireService('files', 'saveFile')
  const visibility = args.visibility ?? 'private'
  const filename = sanitizeFilename(args.filename)
  const data = Buffer.isBuffer(args.data) ? args.data : Buffer.from(args.data as Uint8Array | string)

  await validateUpload(args.contentType, data.byteLength)

  const fileId = await newFileId()
  const key = buildFileKey(config.files.appKey, visibility, fileId, filename)
  await filesDriver().put(key, data, args.contentType)

  const [row] = await db
    .insert(files)
    .values({
      id: fileId,
      key,
      filename,
      contentType: args.contentType,
      sizeBytes: data.byteLength,
      visibility,
      ownerId: args.ownerId ?? null,
      entityTable: args.entity?.table ?? null,
      entityId: args.entity?.id ?? null,
      status: 'ready',
    })
    .returning()

  return toFileRef(row)
}
