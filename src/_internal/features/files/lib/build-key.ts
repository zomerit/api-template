import { config } from "@/config";
import { randomUUID } from "crypto";
import type { FileVisibility } from "../types";

/**
 * Object key layout (RFC 0073 §4): `<appKey>/<visibility>/<uuid>/<filename>` —
 * app-prefixed because a project can contain several api apps; env-agnostic so
 * stage promotion copies objects without rewriting keys (RFC 0073 §7.1).
 */
export function buildKey(visibility: FileVisibility, filename: string): string {
  return `${config.files.appKey}/${visibility}/${randomUUID()}/${sanitizeFilename(filename)}`;
}

/** Keep the original name readable but strip anything path- or header-hostile. */
export function sanitizeFilename(filename: string): string {
  const base = filename.split(/[/\\]/).pop() || "file";
  return base.replace(/[^\w.\-()+ ]+/g, "_").slice(0, 200) || "file";
}
