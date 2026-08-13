import { db } from "@/app";
import { files } from "@/db/schema";
import {
  buildKey,
  resolveFilesDriver,
  sanitizeFilename,
  validateUpload,
} from "./lib";
import type { CreateUploadArgs, CreateUploadResult } from "./types";

/**
 * Step 1 of direct browser upload (RFC 0073 §5.1): validate, create a `pending`
 * row, and hand the client a presigned PUT URL. The client PUTs the blob (see the
 * web-template's `uploadFile` helper) and then calls completeUpload — only then
 * does the file become servable. Lambda's ~6 MB payload cap makes proxying
 * uploads through the api a dead end by construction; this is the only path.
 */
export async function createUpload(
  args: CreateUploadArgs,
): Promise<CreateUploadResult> {
  await validateUpload({
    contentType: args.contentType,
    sizeBytes: args.sizeBytes,
  });

  const driver = resolveFilesDriver();
  const key = buildKey(args.visibility, args.filename);

  const [row] = await db
    .insert(files)
    .values({
      key,
      filename: sanitizeFilename(args.filename),
      contentType: args.contentType,
      sizeBytes: args.sizeBytes,
      visibility: args.visibility,
      ownerId: args.ownerId,
      entityTable: args.entity?.table,
      entityId: args.entity?.id,
      status: "pending",
    })
    .returning();

  const { uploadUrl, headers } = await driver.createUploadUrl({
    fileId: row.id,
    key,
    contentType: args.contentType,
    sizeBytes: args.sizeBytes,
    visibility: args.visibility,
  });

  return { fileId: row.id, uploadUrl, headers };
}
