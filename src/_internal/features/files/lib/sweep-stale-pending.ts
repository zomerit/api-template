import { db } from "@/app";
import { files } from "@/db/schema";
import { and, eq, lt } from "drizzle-orm";
import { resolveFilesDriver } from "./resolve-driver";

const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

/**
 * Remove `pending` rows whose upload never completed (abandoned browser PUTs),
 * plus any object bytes that did arrive. Safe to run repeatedly.
 *
 * TODO(files): wire this to a scheduler once the template gains a job runner with
 * scheduled triggers — today `features/jobs` only dispatches ad-hoc events, so
 * nothing calls this automatically (EDD 0073 Task 5).
 */
export async function sweepStalePendingFiles(): Promise<number> {
  const cutoff = new Date(Date.now() - STALE_AFTER_MS);
  const stale = await db.query.files.findMany({
    where: and(eq(files.status, "pending"), lt(files.createdAt, cutoff)),
  });

  const driver = resolveFilesDriver();
  for (const row of stale) {
    await driver.deleteObject({ fileId: row.id, key: row.key });
    await db.delete(files).where(eq(files.id, row.id));
  }
  return stale.length;
}
