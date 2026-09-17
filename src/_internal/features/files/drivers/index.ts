import { logger } from '@/app'
import { config } from '@/config'
import { notProvisioned } from '../errors'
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
  if (!driver) {
    // The local transport belongs to the Build sandbox. On a provisioned server it is not a
    // usable fallback — its objects live on a disk that is read-only under Lambda and unshared
    // between container tasks — so a missing bucket fails here, naming the cause, instead of
    // handing the browser upload URLs that cannot work.
    if (config.files.mode !== 's3' && config.files.provisionedEnv) {
      logger.error(
        'files: no storage is provisioned for this environment — enable the File service so `setup-files` ' +
          'creates its bucket and writes the files-* SSM params, then redeploy so the api re-reads them.'
      )
      throw notProvisioned()
    }
    driver = config.files.mode === 's3' ? new S3FilesDriver() : new LocalFilesDriver()
  }
  return driver
}

/** Test seam — drops the memoized driver so the next call re-reads `config.files.mode`. */
export function resetFilesDriver(): void {
  driver = null
}

export * from './local-driver'
export * from './s3-driver'
