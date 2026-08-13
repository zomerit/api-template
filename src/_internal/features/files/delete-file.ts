import { db } from "@/app";
import { files } from "@/db/schema";
import { eq } from "drizzle-orm";
import { resolveFilesDriver } from "./lib";

/**
 * Delete a file: row + object (RFC 0073 §5.1). On the s3 transport the object
 * gets a delete marker — noncurrent-version retention keeps it recoverable until
 * lifecycle expiry (RFC 0073 §7.3). Idempotent: deleting a missing file is a no-op.
 */
export async function deleteFile(fileId: string): Promise<void> {
  const row = await db.query.files.findFirst({ where: eq(files.id, fileId) });
  if (!row) return;

  await resolveFilesDriver().deleteObject({ fileId: row.id, key: row.key });
  await db.delete(files).where(eq(files.id, fileId));
}
