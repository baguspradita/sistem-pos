import {
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import sharp from "sharp";
import { v7 as uuidv7 } from "uuid";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isSafeTenantQrisUrl } from "@/components/pos/pos-types";
import { ValidationError } from "@/lib/auth/errors";
import { optimizeTenantQrisImage } from "@/lib/storage/image-optimizer";
import {
  resetS3ClientForTests,
  setS3ClientForTests,
  type S3ClientLike,
} from "@/lib/storage/object-storage";
import {
  planOrphanCleanup,
  type StorageObjectCandidate,
} from "@/lib/storage/orphan-cleanup";
import {
  deleteTenantQris,
  readTenantQris,
  saveTenantQris,
} from "@/lib/storage/tenant-qris";
import {
  isValidQrisUrl,
  updateTenantSettingsSchema,
} from "@/lib/validators/auth";

const MANAGED_ENV_KEYS = [
  "IMAGE_AUTO_OPTIMIZE",
  "STORAGE_DRIVER",
  "STORAGE_LOCAL_DIR",
  "TENANT_QRIS_DIR",
  "S3_BUCKET",
  "S3_REGION",
  "S3_ENDPOINT",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
  "S3_FORCE_PATH_STYLE",
  "S3_KEY_PREFIX",
  "S3_PUBLIC_BASE_URL",
] as const;

type ManagedEnvKey = (typeof MANAGED_ENV_KEYS)[number];

const initialEnv = new Map<ManagedEnvKey, string | undefined>();
for (const key of MANAGED_ENV_KEYS) {
  initialEnv.set(key, process.env[key]);
}

const TEST_S3_BUCKET = "pos-umkm-qris-test-bucket";
const TEST_CDN_BASE = "https://cdn.tokoanda.id";
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
const MAX_QRIS_URL_LENGTH = 512;
const MINUTE_MS = 60_000;

const SVG_PAYLOAD = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
const INVALID_MAGIC_BYTES = Buffer.from("not-a-valid-image-payload");

const tempDirs: string[] = [];

interface MockS3Object {
  body: Buffer;
  contentType: string | undefined;
  cacheControl: string | undefined;
}

function clearManagedEnv(): void {
  for (const key of MANAGED_ENV_KEYS) {
    delete process.env[key];
  }
}

function restoreManagedEnv(): void {
  for (const key of MANAGED_ENV_KEYS) {
    const previous = initialEnv.get(key);
    if (previous === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = previous;
    }
  }
}

function configureS3Env(
  overrides: Partial<Record<ManagedEnvKey, string>> = {},
): void {
  clearManagedEnv();
  process.env.STORAGE_DRIVER = "s3";
  process.env.S3_BUCKET = TEST_S3_BUCKET;
  process.env.S3_ACCESS_KEY_ID = "test-access-key";
  process.env.S3_SECRET_ACCESS_KEY = "test-secret-key";
  for (const [key, value] of Object.entries(overrides) as Array<
    [ManagedEnvKey, string | undefined]
  >) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createAsyncChunkBody(
  buffer: Buffer,
  chunkSize = 64 * 1024,
): AsyncIterable<Uint8Array> {
  return {
    async *[Symbol.asyncIterator]() {
      for (let offset = 0; offset < buffer.byteLength; offset += chunkSize) {
        yield buffer.subarray(
          offset,
          Math.min(offset + chunkSize, buffer.byteLength),
        );
      }
    },
  };
}

function createInMemoryS3Client(
  objects: Map<string, MockS3Object>,
): S3ClientLike {
  return {
    async send(command: unknown): Promise<unknown> {
      if (command instanceof PutObjectCommand) {
        expect(command.input.Bucket).toBe(TEST_S3_BUCKET);
        const key = command.input.Key;
        if (!key) {
          throw new Error("Missing PutObject Key");
        }
        const rawBody = command.input.Body;
        const body =
          rawBody instanceof Uint8Array
            ? Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength)
            : Buffer.from(String(rawBody ?? ""));
        objects.set(key, {
          body,
          contentType: command.input.ContentType,
          cacheControl: command.input.CacheControl,
        });
        return {};
      }

      if (command instanceof GetObjectCommand) {
        expect(command.input.Bucket).toBe(TEST_S3_BUCKET);
        const key = command.input.Key;
        const entry = key ? objects.get(key) : undefined;
        if (!entry) {
          const err = new Error("NoSuchKey");
          err.name = "NoSuchKey";
          throw err;
        }
        return {
          Body: createAsyncChunkBody(entry.body),
          ContentType: entry.contentType,
          ContentLength: entry.body.byteLength,
        };
      }

      if (command instanceof DeleteObjectCommand) {
        expect(command.input.Bucket).toBe(TEST_S3_BUCKET);
        if (command.input.Key) {
          objects.delete(command.input.Key);
        }
        return {};
      }

      throw new Error(`Unsupported mock S3 command: ${String(command)}`);
    },
  };
}

async function createSolidPng(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 24, g: 138, b: 92, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

async function createSolidJpeg(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 240, g: 240, b: 240 },
    },
  })
    .jpeg({ quality: 92 })
    .toBuffer();
}

async function createSolidWebp(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 15, g: 23, b: 42, alpha: 1 },
    },
  })
    .webp({ quality: 95 })
    .toBuffer();
}

async function expectValidationError(
  action: () => unknown | Promise<unknown>,
): Promise<ValidationError> {
  let caught: unknown;
  try {
    await action();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ValidationError);
  expect((caught as ValidationError).statusCode).toBe(400);
  return caught as ValidationError;
}

beforeEach(() => {
  clearManagedEnv();
  process.env.STORAGE_DRIVER = "local";
  resetS3ClientForTests();
});

afterEach(() => {
  resetS3ClientForTests();
  restoreManagedEnv();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("QRIS URL validation", () => {
  const validUrls = [
    "/api/tenant/qris",
    "/api/tenant/qris?v=1735000000000",
    "https://cdn.tokoanda.id/qris.webp",
  ];

  const baseInvalidUrls = [
    "http://cdn.tokoanda.id/qris.webp",
    "/api/tenant/logo",
    "/api/tenant/qris/../secret",
    "javascript:alert(1)",
    "data:image/png;base64,AAA",
  ];

  const oversizedUrl = `https://cdn.tokoanda.id/${"a".repeat(
    MAX_QRIS_URL_LENGTH - "https://cdn.tokoanda.id/".length + 1,
  )}`;

  it("accepts valid internal and https QRIS URLs across validator and UI guard", () => {
    for (const url of validUrls) {
      expect(isValidQrisUrl(url)).toBe(true);
      expect(isSafeTenantQrisUrl(url)).toBe(true);
      const parsed = updateTenantSettingsSchema.safeParse({
        qrisImageUrl: url,
      });
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.qrisImageUrl).toBe(url);
      }
    }
  });

  it("rejects unsafe protocols, wrong paths, traversal, whitespace, and oversized strings", () => {
    for (const url of baseInvalidUrls) {
      expect(isValidQrisUrl(url)).toBe(false);
      expect(isSafeTenantQrisUrl(url)).toBe(false);
      expect(
        updateTenantSettingsSchema.safeParse({ qrisImageUrl: url }).success,
      ).toBe(false);
    }

    expect(isValidQrisUrl("   ")).toBe(false);
    expect(isValidQrisUrl("/api/tenant/qris ")).toBe(false);
    expect(isValidQrisUrl(" /api/tenant/qris")).toBe(false);
    expect(isValidQrisUrl(oversizedUrl)).toBe(false);

    expect(isSafeTenantQrisUrl("   ")).toBe(false);
    expect(isSafeTenantQrisUrl("")).toBe(false);
    expect(isSafeTenantQrisUrl(null)).toBe(false);
    expect(isSafeTenantQrisUrl(undefined)).toBe(false);

    expect(
      updateTenantSettingsSchema.safeParse({ qrisImageUrl: oversizedUrl })
        .success,
    ).toBe(false);

    const cleared = updateTenantSettingsSchema.safeParse({
      qrisImageUrl: "   ",
    });
    expect(cleared.success).toBe(true);
    if (cleared.success) {
      expect(cleared.data.qrisImageUrl).toBeNull();
    }
  });
});

describe("optimizeTenantQrisImage", () => {
  it("downscales a 1500x1500 PNG to 1200x1200 WebP", async () => {
    const input = await createSolidPng(1500, 1500);
    const result = await optimizeTenantQrisImage(input);

    expect(result.ext).toBe("webp");
    expect(result.mimeType).toBe("image/webp");
    expect(result.wasOptimized).toBe(true);
    expect(result.width).toBe(1200);
    expect(result.height).toBe(1200);
    expect(result.originalSize).toBe(input.byteLength);
    expect(result.optimizedSize).toBe(result.buffer.byteLength);

    const metadata = await sharp(result.buffer).metadata();
    expect(metadata.format).toBe("webp");
    expect(metadata.width).toBe(1200);
    expect(metadata.height).toBe(1200);
  });

  it("does not upscale a small 400x400 PNG", async () => {
    const input = await createSolidPng(400, 400);
    const result = await optimizeTenantQrisImage(input);

    expect(result.ext).toBe("webp");
    expect(result.mimeType).toBe("image/webp");
    expect(result.wasOptimized).toBe(true);
    expect(result.width).toBe(400);
    expect(result.height).toBe(400);

    const metadata = await sharp(result.buffer).metadata();
    expect(metadata.format).toBe("webp");
    expect(metadata.width).toBe(400);
    expect(metadata.height).toBe(400);
  });

  it("rejects SVG payload and invalid magic bytes with ValidationError", async () => {
    await expectValidationError(() => optimizeTenantQrisImage(SVG_PAYLOAD));
    await expectValidationError(() =>
      optimizeTenantQrisImage(INVALID_MAGIC_BYTES),
    );
  });
});

describe("tenant QRIS storage", () => {
  it("saves, reads with magic-byte check, replaces format, and deletes in isolated local temp dir", async () => {
    const qrisDir = createTempDir("pos-tenant-qris-");
    process.env.TENANT_QRIS_DIR = qrisDir;

    const tenantId = uuidv7();
    const pngBuffer = await createSolidPng(256, 256);
    const jpgBuffer = await createSolidJpeg(256, 256);

    const savedPng = await saveTenantQris(tenantId, pngBuffer);
    expect(savedPng.ext).toBe("png");
    expect(savedPng.mimeType).toBe("image/png");
    expect(savedPng.contentType).toBe("image/png");
    expect(savedPng.size).toBe(pngBuffer.byteLength);
    expect(savedPng.key).toBe(`tenants/${tenantId}/qris.png`);
    expect(savedPng.publicUrl).toBeNull();
    expect(existsSync(path.join(qrisDir, `${tenantId}.png`))).toBe(true);

    const readPng = await readTenantQris(tenantId);
    expect(readPng).not.toBeNull();
    expect(readPng?.ext).toBe("png");
    expect(readPng?.mimeType).toBe("image/png");
    expect(readPng?.buffer.equals(pngBuffer)).toBe(true);

    const savedJpg = await saveTenantQris(tenantId, jpgBuffer);
    expect(savedJpg.ext).toBe("jpg");
    expect(savedJpg.mimeType).toBe("image/jpeg");
    expect(savedJpg.key).toBe(`tenants/${tenantId}/qris.jpg`);
    expect(existsSync(path.join(qrisDir, `${tenantId}.png`))).toBe(false);
    expect(existsSync(path.join(qrisDir, `${tenantId}.jpg`))).toBe(true);

    const readJpg = await readTenantQris(tenantId);
    expect(readJpg).not.toBeNull();
    expect(readJpg?.ext).toBe("jpg");
    expect(readJpg?.mimeType).toBe("image/jpeg");
    expect(readJpg?.buffer.equals(jpgBuffer)).toBe(true);

    await deleteTenantQris(tenantId);
    expect(existsSync(path.join(qrisDir, `${tenantId}.jpg`))).toBe(false);
    expect(await readTenantQris(tenantId)).toBeNull();

    // Ensure mismatched magic bytes on disk are never served with a spoofed MIME type.
    const spoofedTenantId = uuidv7();
    writeFileSync(path.join(qrisDir, `${spoofedTenantId}.png`), jpgBuffer);
    expect(await readTenantQris(spoofedTenantId)).toBeNull();
  });

  it("rejects malformed UUID on save, read, and delete", async () => {
    const qrisDir = createTempDir("pos-tenant-qris-uuid-");
    process.env.TENANT_QRIS_DIR = qrisDir;
    const pngBuffer = await createSolidPng(64, 64);

    await expectValidationError(() => saveTenantQris("../evil", pngBuffer));
    await expectValidationError(() => readTenantQris("../evil"));
    await expectValidationError(() => deleteTenantQris("../evil"));
  });

  it("supports mocked S3 storage, hybrid public URL, format switch cleanup, and deletion", async () => {
    const objects = new Map<string, MockS3Object>();
    setS3ClientForTests(createInMemoryS3Client(objects));
    configureS3Env();

    const tenantId = uuidv7();
    const pngBuffer = await createSolidPng(200, 200);
    const webpBuffer = await createSolidWebp(200, 200);

    const pngKey = `tenants/${tenantId}/qris.png`;
    const webpKey = `tenants/${tenantId}/qris.webp`;

    const savedPng = await saveTenantQris(tenantId, pngBuffer);
    expect(savedPng.key).toBe(pngKey);
    expect(savedPng.publicUrl).toBeNull();
    expect(objects.get(pngKey)?.contentType).toBe("image/png");
    expect(objects.get(pngKey)?.cacheControl).toBe(IMMUTABLE_CACHE_CONTROL);

    const readPng = await readTenantQris(tenantId);
    expect(readPng?.ext).toBe("png");
    expect(readPng?.buffer.equals(pngBuffer)).toBe(true);

    configureS3Env({ S3_PUBLIC_BASE_URL: TEST_CDN_BASE });
    const savedWebp = await saveTenantQris(tenantId, webpBuffer);
    expect(savedWebp.key).toBe(webpKey);
    expect(savedWebp.publicUrl).toBe(`${TEST_CDN_BASE}/${webpKey}`);
    expect(objects.has(pngKey)).toBe(false);
    expect(objects.get(webpKey)?.contentType).toBe("image/webp");
    expect(objects.get(webpKey)?.cacheControl).toBe(IMMUTABLE_CACHE_CONTROL);

    const readWebp = await readTenantQris(tenantId);
    expect(readWebp?.ext).toBe("webp");
    expect(readWebp?.mimeType).toBe("image/webp");
    expect(readWebp?.buffer.equals(webpBuffer)).toBe(true);

    await deleteTenantQris(tenantId);
    expect(objects.has(webpKey)).toBe(false);
    expect(await readTenantQris(tenantId)).toBeNull();
  });
});

describe("planOrphanCleanup QRIS tracking", () => {
  it("retains active QRIS files and marks cleared_qris and missing_tenant across s3 and local-qris", () => {
    const now = new Date("2026-12-28T10:00:00.000Z");
    const oldTime = new Date(now.getTime() - 120 * MINUTE_MS);

    const activeTenantId = uuidv7();
    const clearedTenantId = uuidv7();
    const missingTenantId = uuidv7();

    const objects: StorageObjectCandidate[] = [
      {
        key: `tenants/${activeTenantId}/qris.webp`,
        size: 100,
        lastModified: oldTime,
        source: "s3",
      },
      {
        key: `${activeTenantId}.webp`,
        size: 110,
        lastModified: oldTime,
        source: "local-qris",
      },
      {
        key: `tenants/${clearedTenantId}/qris.webp`,
        size: 20,
        lastModified: oldTime,
        source: "s3",
      },
      {
        key: `${clearedTenantId}.png`,
        size: 25,
        lastModified: oldTime,
        source: "local-qris",
      },
      {
        key: `tenants/${missingTenantId}/qris.jpg`,
        size: 30,
        lastModified: oldTime,
        source: "s3",
      },
      {
        key: `${missingTenantId}.webp`,
        size: 35,
        lastModified: oldTime,
        source: "local-qris",
      },
    ];

    const plan = planOrphanCleanup({
      objects,
      tenants: [
        {
          id: activeTenantId,
          logoUrl: null,
          qrisImageUrl: "/api/tenant/qris?v=1735000000000",
        },
        {
          id: clearedTenantId,
          logoUrl: null,
          qrisImageUrl: null,
        },
      ],
      items: [],
      now,
      minAgeMinutes: 60,
    });

    expect(plan.scannedCount).toBe(6);
    expect(plan.retainedCount).toBe(2);
    expect(plan.skippedRecentCount).toBe(0);
    expect(plan.skippedUnknownKeyCount).toBe(0);
    expect(plan.totalOrphanBytes).toBe(20 + 25 + 30 + 35);
    expect(
      plan.orphans.map((entry) => ({
        source: entry.candidate.source,
        key: entry.candidate.key,
        reason: entry.reason,
      })),
    ).toEqual([
      {
        source: "s3",
        key: `tenants/${clearedTenantId}/qris.webp`,
        reason: "cleared_qris",
      },
      {
        source: "local-qris",
        key: `${clearedTenantId}.png`,
        reason: "cleared_qris",
      },
      {
        source: "s3",
        key: `tenants/${missingTenantId}/qris.jpg`,
        reason: "missing_tenant",
      },
      {
        source: "local-qris",
        key: `${missingTenantId}.webp`,
        reason: "missing_tenant",
      },
    ]);
  });
});