import { db } from "@/app";
import { config } from "@/config";
import { files } from "@/db/schema";
import express, { type Request, type Response, type Router } from "express";
import { eq } from "drizzle-orm";
import * as fs from "fs";
import * as path from "path";
import { localObjectPath } from "./drivers/local-driver";
import { isContentTypeAllowed } from "./lib";

/**
 * Dev-api transport routes for the local files driver (RFC 0073 §5.3) — the
 * "presigned URLs" of the Build sandbox. Registered only when `files-mode`
 * resolves to `local`; on Rehearsal/Live these paths don't exist (uploads go
 * straight to the bucket).
 *
 *   PUT /api/_files/local/:fileId — receive the upload bytes for a pending row
 *   GET /api/_files/local/:fileId — stream a stored object
 */
export function registerFilesLocalRoutes(router: Router) {
  if (config.files.mode !== "local") return;

  router.put(
    "/api/_files/local/:fileId",
    // Raw body, capped at the same per-file limit presign validation enforced.
    express.raw({ type: "*/*", limit: `${config.files.maxSizeMb}mb` }),
    async (req: Request, res: Response) => {
      const row = await db.query.files.findFirst({
        where: eq(files.id, req.params.fileId),
      });
      if (!row) return res.status(404).json({ message: "File not found." });

      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from([]);
      const contentType = (req.headers["content-type"] || "")
        .split(";")[0]
        .trim();
      if (contentType && contentType !== row.contentType) {
        return res
          .status(400)
          .json({ message: "Content type does not match the created upload." });
      }
      if (
        !isContentTypeAllowed(row.contentType, config.files.allowedContentTypes)
      ) {
        return res
          .status(415)
          .json({
            message: `Files of type "${row.contentType}" are not allowed.`,
          });
      }
      if (body.byteLength > config.files.maxSizeMb * 1024 * 1024) {
        return res
          .status(413)
          .json({
            message: `This file is too large — the maximum file size is ${config.files.maxSizeMb} MB.`,
          });
      }

      const filePath = localObjectPath(row.key);
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      await fs.promises.writeFile(filePath, body);

      // Mirror what a real bucket PUT records; completeUpload still flips the status.
      await db
        .update(files)
        .set({ sizeBytes: body.byteLength, updatedAt: new Date() })
        .where(eq(files.id, row.id));

      return res.status(200).end();
    },
  );

  router.get(
    "/api/_files/local/:fileId",
    async (req: Request, res: Response) => {
      const row = await db.query.files.findFirst({
        where: eq(files.id, req.params.fileId),
      });
      if (!row) return res.status(404).json({ message: "File not found." });

      const filePath = localObjectPath(row.key);
      if (!fs.existsSync(filePath))
        return res.status(404).json({ message: "File not found." });

      res.setHeader("Content-Type", row.contentType);
      res.setHeader(
        "Content-Disposition",
        `inline; filename="${encodeURIComponent(row.filename)}"`,
      );
      return fs.createReadStream(filePath).pipe(res);
    },
  );
}
