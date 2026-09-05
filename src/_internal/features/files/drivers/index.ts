import { config } from '@/config'
import type { FilesDriver } from '../types'
import { LocalFilesDriver } from './local-driver'
import { S3FilesDriver } from './s3-driver'

let driver: FilesDriver | null = null

/**
 * The transport for this environment, resolved once. Feature code never calls this — it calls
 * the capabilities (`createUpload`, `saveFile`, …) and stays unaware of which transport ran.
 *
 * Resolved lazily rather than at import time because `config` is populated by `initConfig()`.
 */
export function filesDriver(): FilesDriver {
  if (!driver) driver = config.files.mode === 's3' ? new S3FilesDriver() : new LocalFilesDriver()
  return driver
}

/** Test seam — drops the memoized driver so the next call re-reads `config.files.mode`. */
export function resetFilesDriver(): void {
  driver = null
}

export * from './local-driver'
export * from './s3-driver'
