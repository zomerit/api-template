import { config } from "@/config";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { FilesDriver, FileVisibility } from "../types";

/**
 * S3 transport (RFC 0073 §5.3) — Rehearsal/Live. The only credential in play is
 * the Lambda execution role (RFC 0073 §4.1): the client uses the default
 * provider chain, no keys ever appear in code or env vars. Uploads and private
 * reads are presigned URLs; public files resolve to the CloudFront `/files` path.
 */

const UPLOAD_URL_TTL_SECONDS = 15 * 60;
// Presigned GETs are short-lived, single-purpose (RFC 0073 §9.3).
const DOWNLOAD_URL_TTL_SECONDS = 15 * 60;

let client: S3Client | null = null;
function s3(): S3Client {
  if (!client) client = new S3Client({ region: config.region });
  return client;
}

// Lifecycle expiry for tmp files keys off this object tag (the bucket's lifecycle
// rule filters on it — a prefix filter can't express `*/tmp/*`).
const TMP_TAGGING = "visibility=tmp";

export function createS3Driver(): FilesDriver {
  return {
    async putObject(args: {
      key: string;
      data: Buffer;
      contentType: string;
      visibility: FileVisibility;
    }) {
      await s3().send(
        new PutObjectCommand({
          Bucket: config.files.bucket,
          Key: args.key,
          Body: args.data,
          ContentType: args.contentType,
          Tagging: args.visibility === "tmp" ? TMP_TAGGING : undefined,
        }),
      );
    },

    async createUploadUrl(args: {
      key: string;
      contentType: string;
      sizeBytes: number;
      visibility: FileVisibility;
    }) {
      // Every header in the command is signed — the client cannot swap content-type,
      // grow the payload, or drop the tmp tag without invalidating the signature.
      const command = new PutObjectCommand({
        Bucket: config.files.bucket,
        Key: args.key,
        ContentType: args.contentType,
        ContentLength: args.sizeBytes,
        Tagging: args.visibility === "tmp" ? TMP_TAGGING : undefined,
      });
      const uploadUrl = await getSignedUrl(s3(), command, {
        expiresIn: UPLOAD_URL_TTL_SECONDS,
      });
      const headers: Record<string, string> = {
        "Content-Type": args.contentType,
      };
      if (args.visibility === "tmp") headers["x-amz-tagging"] = TMP_TAGGING;
      return { uploadUrl, headers };
    },

    async objectExists(args: { key: string }) {
      try {
        await s3().send(
          new HeadObjectCommand({ Bucket: config.files.bucket, Key: args.key }),
        );
        return true;
      } catch (error: any) {
        if (
          error?.name === "NotFound" ||
          error?.$metadata?.httpStatusCode === 404
        )
          return false;
        throw error;
      }
    },

    async getDownloadUrl(args: { key: string; filename: string }) {
      const command = new GetObjectCommand({
        Bucket: config.files.bucket,
        Key: args.key,
        ResponseContentDisposition: `inline; filename="${encodeURIComponent(args.filename)}"`,
      });
      return getSignedUrl(s3(), command, {
        expiresIn: DOWNLOAD_URL_TTL_SECONDS,
      });
    },

    getPublicUrl(args: { key: string }) {
      if (!config.files.publicBaseUrl) return null;
      return `${config.files.publicBaseUrl}/${args.key}`;
    },

    async deleteObject(args: { key: string }) {
      // Adds a delete marker; noncurrent-version retention (RFC 0073 §7.3) keeps the
      // bytes recoverable until the bucket lifecycle expires them.
      await s3().send(
        new DeleteObjectCommand({ Bucket: config.files.bucket, Key: args.key }),
      );
    },
  };
}
