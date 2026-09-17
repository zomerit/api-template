/**
 * Every rejection the plugin raises carries a message written for the end user — route
 * handlers surface `error.message` as-is rather than inventing their own copy. `status` is
 * the HTTP status the app should answer with when it does.
 */
export class FileServiceError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: 'not_found' | 'too_large' | 'type_rejected' | 'quota_exceeded' | 'not_uploaded' | 'not_configured'
  ) {
    super(message)
    this.name = 'FileServiceError'
  }
}

export const fileNotFound = () => new FileServiceError('That file could not be found.', 404, 'not_found')

export const fileTooLarge = (maxSizeMb: number) =>
  new FileServiceError(`This file is too large — the maximum file size is ${maxSizeMb} MB.`, 413, 'too_large')

export const typeRejected = (contentType: string) =>
  new FileServiceError(`Files of type "${contentType}" are not allowed.`, 415, 'type_rejected')

export const quotaExceeded = (quotaGb: number) =>
  new FileServiceError(
    `Your storage is full (${quotaGb} GB). Delete some files, or ask for more storage, then try again.`,
    507,
    'quota_exceeded'
  )

export const notUploaded = () =>
  new FileServiceError('The upload did not finish — please try again.', 409, 'not_uploaded')

/**
 * Raised on a provisioned server that has no storage behind it — the File service was never
 * enabled for this environment, so `setup-files` never created its bucket. Nothing the user
 * can retry their way out of, hence the plain statement rather than "try again".
 */
export const notProvisioned = () =>
  new FileServiceError('File storage is not set up on this server yet.', 503, 'not_configured')
