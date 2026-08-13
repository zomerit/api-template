import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// ─── Test doubles ─────────────────────────────────────────────────────────────
// Capability tests run driver-agnostic against the local driver (EDD 0073 Task 5):
// a real filesystem in a temp dir, an in-memory stand-in for the `files` table.

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "files-plugin-test-"));

const filesConfig = {
  mode: "local" as "local" | "s3",
  bucket: "",
  publicBaseUrl: "",
  maxSizeMb: 1,
  quotaGb: 1,
  allowedContentTypes: "*,!application/x-msdownload",
  appKey: "api",
  localDir: tmpDir,
};

vi.mock("@/config", () => ({
  config: {
    region: "eu-central-1",
    get files() {
      return filesConfig;
    },
  },
}));

type Row = Record<string, any>;
let rows: Row[] = [];
let idCounter = 0;

// The capability layer only ever filters by id (`eq(files.id, fileId)`) — the
// mocked `eq` captures the value so the fake table can match on it.
vi.mock("drizzle-orm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("drizzle-orm")>();
  return {
    ...actual,
    eq: (_col: unknown, value: unknown) => ({ __eqValue: value }),
  };
});

function findRow(where: any): Row | undefined {
  return rows.find((r) => r.id === where?.__eqValue);
}

vi.mock("@/app", () => ({
  db: {
    query: { files: { findFirst: async ({ where }: any) => findRow(where) } },
    insert: () => ({
      values: (v: Row) => ({
        returning: async () => {
          const row = {
            ownerId: null,
            entityTable: null,
            entityId: null,
            status: "pending",
            createdAt: new Date(),
            updatedAt: new Date(),
            ...v,
            id: `00000000-0000-7000-8000-${String(++idCounter).padStart(12, "0")}`,
          };
          rows.push(row);
          return [row];
        },
      }),
    }),
    update: () => ({
      set: (patch: Row) => ({
        where: (w: any) => {
          const apply = async () => {
            const row = findRow(w);
            if (row) Object.assign(row, patch);
            return row;
          };
          return {
            returning: async () => [await apply()],
            then: (res: any, rej: any) => apply().then(res, rej),
          };
        },
      }),
    }),
    delete: () => ({
      where: async (w: any) => {
        rows = rows.filter((r) => r.id !== w?.__eqValue);
      },
    }),
    select: () => ({
      from: async () => [
        { total: String(rows.reduce((sum, r) => sum + (r.sizeBytes || 0), 0)) },
      ],
    }),
  },
}));

import { completeUpload } from "./complete-upload";
import { createUpload } from "./create-upload";
import { deleteFile } from "./delete-file";
import { localObjectPath } from "./drivers/local-driver";
import { createS3Driver } from "./drivers/s3-driver";
import { getFileUrl } from "./get-file-url";
import { isContentTypeAllowed } from "./lib";
import { saveFile } from "./save-file";

beforeEach(() => {
  rows = [];
  filesConfig.mode = "local";
  filesConfig.maxSizeMb = 1;
  filesConfig.quotaGb = 1;
});

afterAll(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ─── Capability round-trips (local driver) ────────────────────────────────────

describe("saveFile → getFileUrl → deleteFile", () => {
  it("stores a server-produced file and serves it through the dev route", async () => {
    const ref = await saveFile({
      data: Buffer.from("%PDF-1.7 fake invoice"),
      filename: "invoice-42.pdf",
      contentType: "application/pdf",
      visibility: "private",
    });

    expect(ref.key).toMatch(/^api\/private\/[0-9a-f-]+\/invoice-42\.pdf$/);
    expect(ref.publicUrl).toBeNull();
    expect(fs.readFileSync(localObjectPath(ref.key), "utf8")).toContain(
      "fake invoice",
    );

    const url = await getFileUrl(ref.fileId);
    expect(url).toBe(`/api/_files/local/${ref.fileId}`);

    await deleteFile(ref.fileId);
    expect(fs.existsSync(localObjectPath(ref.key))).toBe(false);
    await expect(getFileUrl(ref.fileId)).rejects.toThrow("File not found");
  });

  it("gives public files a public URL", async () => {
    const ref = await saveFile({
      data: "logo-bytes",
      filename: "logo.png",
      contentType: "image/png",
      visibility: "public",
    });
    expect(ref.publicUrl).toBe(`/api/_files/local/${ref.fileId}`);
  });
});

describe("createUpload → completeUpload", () => {
  it("issues an upload URL for a pending row and finalizes only once the object exists", async () => {
    const upload = await createUpload({
      filename: "avatar.png",
      contentType: "image/png",
      sizeBytes: 1024,
      visibility: "private",
    });
    expect(upload.uploadUrl).toBe(`/api/_files/local/${upload.fileId}`);

    // The browser never PUT the bytes → completing must refuse.
    await expect(completeUpload(upload.fileId)).rejects.toThrow(
      "upload has not arrived",
    );

    // Simulate the PUT, then complete.
    const key = rows[0].key;
    fs.mkdirSync(path.dirname(localObjectPath(key)), { recursive: true });
    fs.writeFileSync(localObjectPath(key), "png-bytes");
    const ref = await completeUpload(upload.fileId);
    expect(ref.fileId).toBe(upload.fileId);
    expect(rows[0].status).toBe("ready");

    // Idempotent re-complete.
    await expect(completeUpload(upload.fileId)).resolves.toMatchObject({
      fileId: upload.fileId,
    });
  });

  it("pending files are never served", async () => {
    const upload = await createUpload({
      filename: "doc.pdf",
      contentType: "application/pdf",
      sizeBytes: 10,
      visibility: "private",
    });
    await expect(getFileUrl(upload.fileId)).rejects.toThrow("File not found");
  });
});

// ─── Rejection paths (RFC 0073 §6) ────────────────────────────────────────────

describe("upload validation", () => {
  it("rejects files over the size cap with a friendly message", async () => {
    await expect(
      createUpload({
        filename: "big.bin",
        contentType: "image/png",
        sizeBytes: 2 * 1024 * 1024,
        visibility: "private",
      }),
    ).rejects.toThrow("maximum file size is 1 MB");
  });

  it("rejects blocklisted content types", async () => {
    await expect(
      saveFile({
        data: "MZ",
        filename: "setup.exe",
        contentType: "application/x-msdownload",
        visibility: "private",
      }),
    ).rejects.toThrow("not allowed");
  });

  it("rejects uploads past the storage quota but keeps reads working", async () => {
    const ref = await saveFile({
      data: "ok",
      filename: "a.txt",
      contentType: "text/plain",
      visibility: "private",
    });
    rows[0].sizeBytes = 1024 ** 3; // occupy the whole quota

    await expect(
      createUpload({
        filename: "b.txt",
        contentType: "text/plain",
        sizeBytes: 10,
        visibility: "private",
      }),
    ).rejects.toThrow("Storage is full");

    await expect(getFileUrl(ref.fileId)).resolves.toBeTruthy();
  });
});

describe("isContentTypeAllowed", () => {
  it("supports wildcard, prefix patterns, and deny-wins negation", () => {
    expect(isContentTypeAllowed("image/png", "*")).toBe(true);
    expect(isContentTypeAllowed("image/png", "image/*")).toBe(true);
    expect(isContentTypeAllowed("video/mp4", "image/*")).toBe(false);
    expect(isContentTypeAllowed("application/pdf", "application/pdf")).toBe(
      true,
    );
    expect(
      isContentTypeAllowed(
        "application/x-msdownload",
        "*,!application/x-msdownload",
      ),
    ).toBe(false);
    expect(isContentTypeAllowed("image/png; charset=binary", "image/*")).toBe(
      true,
    );
    expect(isContentTypeAllowed("image/png", "")).toBe(false);
  });
});

// ─── S3 driver presign parameters (no live AWS) ───────────────────────────────

const getSignedUrl = vi.hoisted(() => vi.fn());
vi.mock("@aws-sdk/s3-request-presigner", () => ({ getSignedUrl }));

describe("s3 driver presigning", () => {
  beforeEach(() => {
    filesConfig.mode = "s3";
    filesConfig.bucket = "acme-stage-files-123456789012";
    filesConfig.publicBaseUrl = "https://web.acme.example.com/files";
    getSignedUrl.mockClear();
    getSignedUrl.mockResolvedValue("https://signed.example.com/put");
  });

  it("pins bucket, key, content-type, and size into the upload presign (RFC 0073 §9.3)", async () => {
    const driver = createS3Driver();
    const { uploadUrl, headers } = await driver.createUploadUrl({
      fileId: "f1",
      key: "api/private/uuid/a.png",
      contentType: "image/png",
      sizeBytes: 2048,
      visibility: "private",
    });

    expect(uploadUrl).toBe("https://signed.example.com/put");
    const [, command, options] = getSignedUrl.mock.calls[0];
    expect(command.input).toMatchObject({
      Bucket: "acme-stage-files-123456789012",
      Key: "api/private/uuid/a.png",
      ContentType: "image/png",
      ContentLength: 2048,
    });
    expect(command.input.Tagging).toBeUndefined();
    expect(options.expiresIn).toBe(15 * 60);
    expect(headers["Content-Type"]).toBe("image/png");
  });

  it("tags tmp uploads so the bucket lifecycle can expire them", async () => {
    const driver = createS3Driver();
    const { headers } = await driver.createUploadUrl({
      fileId: "f1",
      key: "api/tmp/uuid/export.csv",
      contentType: "text/csv",
      sizeBytes: 10,
      visibility: "tmp",
    });
    const [, command] = getSignedUrl.mock.calls[0];
    expect(command.input.Tagging).toBe("visibility=tmp");
    expect(headers["x-amz-tagging"]).toBe("visibility=tmp");
  });

  it("builds public URLs from the CDN base and presigns short-lived private reads", async () => {
    const driver = createS3Driver();
    expect(
      driver.getPublicUrl({ fileId: "f1", key: "api/public/uuid/logo.png" }),
    ).toBe("https://web.acme.example.com/files/api/public/uuid/logo.png");

    getSignedUrl.mockResolvedValue("https://signed.example.com/get");
    await driver.getDownloadUrl({
      fileId: "f1",
      key: "api/private/uuid/a.pdf",
      filename: "a.pdf",
    });
    const [, command, options] = getSignedUrl.mock.calls.at(-1)!;
    expect(command.input).toMatchObject({
      Bucket: "acme-stage-files-123456789012",
      Key: "api/private/uuid/a.pdf",
    });
    expect(options.expiresIn).toBe(15 * 60);
  });
});
