// The File service capability surface (RFC 0073 §5.1) — everything file-shaped
// goes through these five calls. Never store file bytes in Postgres, never write
// to local disk outside this plugin, never add storage vendor SDKs or keys.
export { completeUpload } from "./complete-upload";
export { createUpload } from "./create-upload";
export { deleteFile } from "./delete-file";
export { getFileUrl } from "./get-file-url";
export { sweepStalePendingFiles } from "./lib";
export { registerFilesLocalRoutes } from "./local-routes";
export { saveFile } from "./save-file";
export type {
  CreateUploadArgs,
  CreateUploadResult,
  FileEntityLink,
  FileRef,
  FileVisibility,
  SaveFileArgs,
} from "./types";
