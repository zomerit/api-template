import type { FileRow } from "@/db/schema";

export type FileVisibility = "public" | "private" | "tmp";

export type FileEntityLink = { table: string; id: string };

/** What capability calls hand back to app code — never a bucket, never a vendor type. */
export type FileRef = {
  fileId: string;
  key: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  visibility: FileVisibility;
  /** Stable public URL for `public` files; null for `private`/`tmp` (use getFileUrl). */
  publicUrl: string | null;
};

export type SaveFileArgs = {
  data: Buffer | Uint8Array | string;
  filename: string;
  contentType: string;
  visibility: FileVisibility;
  ownerId?: string;
  entity?: FileEntityLink;
};

export type CreateUploadArgs = {
  filename: string;
  contentType: string;
  sizeBytes: number;
  visibility: FileVisibility;
  ownerId?: string;
  entity?: FileEntityLink;
};

export type CreateUploadResult = {
  fileId: string;
  uploadUrl: string;
  /** Headers the client must send with the PUT — pinned into the presign policy (RFC 0073 §9.3). */
  headers: Record<string, string>;
};

/**
 * Transport behind the capability surface (RFC 0073 §5.3) — mirror of the
 * SandboxDriver discipline: feature code never branches on environment; the
 * driver is resolved once from config (`files-mode`).
 */
export interface FilesDriver {
  putObject(args: {
    key: string;
    data: Buffer;
    contentType: string;
    visibility: FileVisibility;
  }): Promise<void>;
  createUploadUrl(args: {
    fileId: string;
    key: string;
    contentType: string;
    sizeBytes: number;
    visibility: FileVisibility;
  }): Promise<{ uploadUrl: string; headers: Record<string, string> }>;
  objectExists(args: { fileId: string; key: string }): Promise<boolean>;
  /** Short-lived (minutes) URL for a private read. */
  getDownloadUrl(args: {
    fileId: string;
    key: string;
    filename: string;
  }): Promise<string>;
  /** Stable URL for a `public` file, or null if the transport has no public path. */
  getPublicUrl(args: { fileId: string; key: string }): string | null;
  deleteObject(args: { fileId: string; key: string }): Promise<void>;
}

export function toFileRef(row: FileRow, driver: FilesDriver): FileRef {
  return {
    fileId: row.id,
    key: row.key,
    filename: row.filename,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    visibility: row.visibility,
    publicUrl:
      row.visibility === "public"
        ? driver.getPublicUrl({ fileId: row.id, key: row.key })
        : null,
  };
}
