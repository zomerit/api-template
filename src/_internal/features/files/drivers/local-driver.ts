import { config } from "@/config";
import * as fs from "fs";
import * as path from "path";
import type { FilesDriver, FileVisibility } from "../types";

/**
 * Local-disk transport (RFC 0073 §5.3) — the Build sandbox has no AWS access by
 * design. Objects live under `config.files.localDir`; "presigned" URLs are plain
 * dev-api routes (`PUT/GET /api/_files/local/:fileId`, see `local-routes.ts`).
 * Fully functional so file features are built and demo-able in Build; files are
 * ephemeral with the sandbox, same standing as the per-user dev DB.
 */

export function localObjectPath(key: string): string {
  const root = path.resolve(config.files.localDir);
  const resolved = path.resolve(root, key);
  // The key is server-generated, but never trust path joins with user-influenced
  // filenames — refuse anything that escapes the data dir.
  if (!resolved.startsWith(root + path.sep))
    throw new Error(`Invalid file key: ${key}`);
  return resolved;
}

export function createLocalDriver(): FilesDriver {
  return {
    async putObject(args: {
      key: string;
      data: Buffer;
      contentType: string;
      visibility: FileVisibility;
    }) {
      const filePath = localObjectPath(args.key);
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      await fs.promises.writeFile(filePath, args.data);
    },

    async createUploadUrl(args: { fileId: string }) {
      return { uploadUrl: `/api/_files/local/${args.fileId}`, headers: {} };
    },

    async objectExists(args: { key: string }) {
      try {
        await fs.promises.access(localObjectPath(args.key));
        return true;
      } catch {
        return false;
      }
    },

    async getDownloadUrl(args: { fileId: string }) {
      return `/api/_files/local/${args.fileId}`;
    },

    getPublicUrl(args: { fileId: string }) {
      return `/api/_files/local/${args.fileId}`;
    },

    async deleteObject(args: { key: string }) {
      await fs.promises.rm(localObjectPath(args.key), { force: true });
    },
  };
}
