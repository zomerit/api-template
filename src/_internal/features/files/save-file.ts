import { db } from "@/app";
import { files } from "@/db/schema";
import {
  buildKey,
  resolveFilesDriver,
  sanitizeFilename,
  validateUpload,
} from "./lib";
import { toFileRef, type FileRef, type SaveFileArgs } from "./types";

/**
 * Server-side write (RFC 0073 §3 use case 4): app code stores a file it produced —
 * a PDF invoice, a CSV export — with no browser involved. Validates against the
 * same size/type/quota config as uploads, stores the object, and returns a ready
 * FileRef in one call.
 */
export async function saveFile(args: SaveFileArgs): Promise<FileRef> {
  const data = Buffer.isBuffer(args.data)
    ? args.data
    : Buffer.from(args.data as Uint8Array | string);
  await validateUpload({
    contentType: args.contentType,
    sizeBytes: data.byteLength,
  });

  const driver = resolveFilesDriver();
  const key = buildKey(args.visibility, args.filename);

  await driver.putObject({
    key,
    data,
    contentType: args.contentType,
    visibility: args.visibility,
  });

  const [row] = await db
    .insert(files)
    .values({
      key,
      filename: sanitizeFilename(args.filename),
      contentType: args.contentType,
      sizeBytes: data.byteLength,
      visibility: args.visibility,
      ownerId: args.ownerId,
      entityTable: args.entity?.table,
      entityId: args.entity?.id,
      status: "ready",
    })
    .returning();

  return toFileRef(row, driver);
}
