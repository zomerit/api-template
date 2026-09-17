/**
 * The File service plugin (RFC 0073) — the only supported way for a generated app to store or
 * serve files.
 *
 *   createUpload / completeUpload   direct browser upload, two steps
 *   saveFile                        files the app produces server-side
 *   getFileUrl / getFile            reads, behind the app's own authorization check
 *   bindFile                        soft-link a file to the app entity it belongs to
 *   deleteFile                      removes the object and its row together
 *   sweepAbandonedUploads           clears never-completed uploads (also runs from createUpload)
 *
 * Never store file bytes in Postgres, never write to local disk outside this plugin, and never
 * add a storage vendor's SDK or keys — there is no credential to hold. Files are private by
 * default; `visibility: 'public'` is an explicit choice for content meant for public pages.
 *
 * Size, type, and quota limits come from the service's configuration and are enforced when the
 * upload URL is issued. The errors thrown here are already written for the end user — surface
 * `error.message` rather than replacing it.
 */
export { createUpload } from './create-upload'
export { completeUpload } from './complete-upload'
export { bindFile } from './bind-file'
export { saveFile } from './save-file'
export { getFile, getFileUrl } from './get-file-url'
export { deleteFile } from './delete-file'
export { registerLocalFileRoutes } from './local-routes'
export { storageUsedBytes, sweepAbandonedUploads } from './lib'
export { FileServiceError } from './errors'
export { fileStatus, fileVisibility, files, type FileRow } from './schema'
export type {
  CreateUploadArgs,
  CreateUploadResult,
  FileEntity,
  FileRef,
  FileVisibility,
  FilesDriver,
  SaveFileArgs,
} from './types'
