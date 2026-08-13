import { config } from "@/config";
import { createLocalDriver } from "../drivers/local-driver";
import { createS3Driver } from "../drivers/s3-driver";
import type { FilesDriver } from "../types";

let driver: FilesDriver | null = null;

/** One driver per process, resolved from `files-mode` (RFC 0073 §5.3) — feature code never branches on environment. */
export function resolveFilesDriver(): FilesDriver {
  if (!driver)
    driver =
      config.files.mode === "s3" ? createS3Driver() : createLocalDriver();
  return driver;
}
