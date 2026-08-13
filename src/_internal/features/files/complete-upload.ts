import { db } from "@/app";
import { files } from "@/db/schema";
import { AppError } from "@internal/utils/app-error";
import { eq } from "drizzle-orm";
import { resolveFilesDriver } from "./lib";
import { toFileRef, type FileRef } from "./types";

/**
 * Step 2 of direct browser upload (RFC 0073 §5.1): verify the object actually
 * exists (the client could abandon the PUT), then flip `pending → ready`.
 * Idempotent — completing an already-ready file returns it unchanged.
 */
export async function completeUpload(fileId: string): Promise<FileRef> {
  const driver = resolveFilesDriver();

  const row = await db.query.files.findFirst({ where: eq(files.id, fileId) });
  if (!row) throw new AppError("File not found.", 404);
  if (row.status === "ready") return toFileRef(row, driver);

  const exists = await driver.objectExists({ fileId: row.id, key: row.key });
  if (!exists) {
    throw new AppError(
      "The upload has not arrived — retry the upload, then complete it again.",
      409,
    );
  }

  const [updated] = await db
    .update(files)
    .set({ status: "ready", updatedAt: new Date() })
    .where(eq(files.id, fileId))
    .returning();

  return toFileRef(updated, driver);
}
