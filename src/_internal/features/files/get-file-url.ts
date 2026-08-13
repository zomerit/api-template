import { db } from "@/app";
import { files } from "@/db/schema";
import { AppError } from "@internal/utils/app-error";
import { eq } from "drizzle-orm";
import { resolveFilesDriver } from "./lib";

/**
 * Resolve a servable URL for a file (RFC 0073 §5.1): `public` → stable CDN URL,
 * `private`/`tmp` → short-lived presigned GET.
 *
 * Authorization is the app's, not the plugin's (RFC 0073 §5.2): call this from a
 * route handler *after* the app's own access check. Never expose a
 * list-all-files endpoint around it.
 */
export async function getFileUrl(fileId: string): Promise<string> {
  const row = await db.query.files.findFirst({ where: eq(files.id, fileId) });
  if (!row || row.status !== "ready")
    throw new AppError("File not found.", 404);

  const driver = resolveFilesDriver();

  if (row.visibility === "public") {
    const publicUrl = driver.getPublicUrl({ fileId: row.id, key: row.key });
    if (publicUrl) return publicUrl;
    // No public path on this transport (e.g. distribution not attached yet) —
    // degrade to a presigned read rather than failing the page.
  }

  return driver.getDownloadUrl({
    fileId: row.id,
    key: row.key,
    filename: row.filename,
  });
}
