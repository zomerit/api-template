import { db } from "@/app";
import { config } from "@/config";
import { files } from "@/db/schema";
import { AppError } from "@internal/utils/app-error";
import { sql } from "drizzle-orm";

/**
 * Validation at presign time (RFC 0073 §5.1/§6): size and content-type against
 * service config, plus the storage quota. The s3 presign policy enforces size and
 * type *again* at the bucket — this check exists to fail early with a friendly,
 * user-showable message.
 */
export async function validateUpload(args: {
  contentType: string;
  sizeBytes: number;
}): Promise<void> {
  const { maxSizeMb, quotaGb } = config.files;

  if (!Number.isFinite(args.sizeBytes) || args.sizeBytes <= 0) {
    throw new AppError("File size must be a positive number of bytes.", 400);
  }

  if (args.sizeBytes > maxSizeMb * 1024 * 1024) {
    throw new AppError(
      `This file is too large — the maximum file size is ${maxSizeMb} MB.`,
      413,
    );
  }

  if (
    !isContentTypeAllowed(args.contentType, config.files.allowedContentTypes)
  ) {
    throw new AppError(
      `Files of type "${args.contentType}" are not allowed.`,
      415,
    );
  }

  // Quota = SUM(size_bytes) over the files table vs files-quota-gb (RFC 0073 §6).
  // Uploads past quota fail with a friendly error; reads keep working — never
  // hold user data hostage.
  const [row] = await db
    .select({ total: sql<string>`coalesce(sum(${files.sizeBytes}), 0)` })
    .from(files);
  const usedBytes = Number(row?.total ?? 0);
  if (usedBytes + args.sizeBytes > quotaGb * 1024 ** 3) {
    throw new AppError(
      "Storage is full — this app has reached its file storage quota. Delete unused files or increase the quota.",
      507,
    );
  }
}

/**
 * Comma-separated matcher expression: positive entries allow (`*`, `image/*`,
 * `application/pdf`), `!`-prefixed entries deny and always win.
 */
export function isContentTypeAllowed(
  contentType: string,
  expression: string,
): boolean {
  const normalized = contentType.toLowerCase().split(";")[0].trim();
  const entries = expression
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

  const denies = entries
    .filter((e) => e.startsWith("!"))
    .map((e) => e.slice(1));
  const allows = entries.filter((e) => !e.startsWith("!"));

  if (denies.some((pattern) => matches(normalized, pattern))) return false;
  return allows.some((pattern) => matches(normalized, pattern));
}

function matches(contentType: string, pattern: string): boolean {
  if (pattern === "*") return true;
  if (pattern.endsWith("/*"))
    return contentType.startsWith(pattern.slice(0, -1));
  return contentType === pattern;
}
