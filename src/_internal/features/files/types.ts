import type { FileRow } from './schema'

/** Where a file may be read from. `tmp` objects expire on the service's retention rule. */
export type FileVisibility = 'public' | 'private' | 'tmp'

/** Soft link from a file to the app entity it belongs to (RFC 0073 §3 use case 2). */
export type FileEntity = {
  /** The app table the file hangs off, e.g. `'invoices'`. */
  table: string
  id: string
}

/** What every capability returns — the row, minus the storage details callers must not use. */
export type FileRef = {
  id: string
  filename: string
  contentType: string
  sizeBytes: number
  visibility: FileVisibility
  ownerId: string | null
  entity: FileEntity | null
  status: 'pending' | 'ready'
  createdAt: Date
}

export type SaveFileArgs = {
  data: Buffer | Uint8Array | string
  filename: string
  contentType: string
  /** Defaults to `'private'` — public delivery is always an explicit choice (RFC 0073 §9.2). */
  visibility?: FileVisibility
  ownerId?: string | null
  entity?: FileEntity | null
}

export type CreateUploadArgs = {
  filename: string
  contentType: string
  sizeBytes: number
  visibility?: FileVisibility
  ownerId?: string | null
  entity?: FileEntity | null
}

export type CreateUploadResult = {
  fileId: string
  /** The browser PUTs the blob straight here — the bytes never pass through the app api. */
  uploadUrl: string
  /** Headers pinned into the upload policy. The client must send them verbatim. */
  headers: Record<string, string>
}

/**
 * The storage transport (RFC 0073 §5.3). Two implementations — `local` on the Build server
 * (no AWS access by design) and `s3` on Rehearsal/Live. Feature code never branches on which.
 */
export interface FilesDriver {
  readonly mode: 'local' | 's3'
  /** Server-side write of bytes the app produced. */
  put(key: string, data: Buffer, contentType: string): Promise<void>
  /** Issue a one-shot upload URL, with the headers the policy pins. */
  presignPut(
    key: string,
    contentType: string,
    sizeBytes: number
  ): Promise<{ url: string; headers: Record<string, string> }>
  /** Short-lived read URL for a private/tmp object. */
  presignGet(key: string, filename: string): Promise<string>
  /** Stable, cacheable URL for a `public` object. */
  publicUrl(key: string): string
  /** Whether the object actually landed — `completeUpload` will not finalize a row without it. */
  exists(key: string): Promise<boolean>
  delete(key: string): Promise<void>
}

/** Maps a stored row onto the shape callers get back. */
export function toFileRef(row: FileRow): FileRef {
  return {
    id: row.id,
    filename: row.filename,
    contentType: row.contentType,
    sizeBytes: Number(row.sizeBytes),
    visibility: row.visibility as FileVisibility,
    ownerId: row.ownerId,
    entity: row.entityTable && row.entityId ? { table: row.entityTable, id: row.entityId } : null,
    status: row.status as 'pending' | 'ready',
    createdAt: row.createdAt,
  }
}
