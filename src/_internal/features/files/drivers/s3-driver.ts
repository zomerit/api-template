import { config } from '@/config'
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import type { FilesDriver } from '../types'
import { sanitizeFilename } from '../lib/file-key'

/**
 * The Rehearsal/Live transport (RFC 0073 §5.3) — the project's own storage, reached with the
 * runtime role that already exists. No credential is ever handed to app code: the capability
 * *is* the signed URL.
 *
 * Upload policies pin content type and length, so a client that lies about either is rejected
 * at the bucket as well as here (RFC 0073 §9.3); read URLs are short-lived.
 */
export class S3FilesDriver implements FilesDriver {
  readonly mode = 's3' as const

  private client = new S3Client({ region: config.region })

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({ Bucket: config.files.bucket, Key: key, Body: data, ContentType: contentType })
    )
  }

  async presignPut(
    key: string,
    contentType: string,
    sizeBytes: number
  ): Promise<{ url: string; headers: Record<string, string> }> {
    const command = new PutObjectCommand({
      Bucket: config.files.bucket,
      Key: key,
      ContentType: contentType,
      ContentLength: sizeBytes,
    })
    const url = await getSignedUrl(this.client, command, {
      expiresIn: config.files.urlTtlSeconds,
      // Both are hoisted into the query string unless named here, and a query-string
      // content type is not enforced — signing them is what makes the declared type and
      // size binding rather than advisory (RFC 0073 §9.3).
      signableHeaders: new Set(['content-type', 'content-length']),
    })
    return { url, headers: { 'Content-Type': contentType } }
  }

  async presignGet(key: string, filename: string): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: config.files.bucket,
      Key: key,
      // So the download lands under the name the user uploaded rather than the key's uuid.
      ResponseContentDisposition: `inline; filename="${sanitizeFilename(filename)}"`,
    })
    return getSignedUrl(this.client, command, { expiresIn: config.files.urlTtlSeconds })
  }

  /** Empty until the environment has a distribution to serve `public/*` through (RFC 0073 §4). */
  publicUrl(key: string): string {
    return config.files.publicBaseUrl ? `${config.files.publicBaseUrl}/${key}` : ''
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: config.files.bucket, Key: key }))
      return true
    } catch {
      return false
    }
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: config.files.bucket, Key: key }))
  }
}
