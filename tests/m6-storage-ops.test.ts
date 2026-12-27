import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DeleteObjectCommand,
  ListObjectsV2Command,
} from "@aws-sdk/client-s3";
import sharp from "sharp";
import { v7 as uuidv7 } from "uuid";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ValidationError } from "@/lib/auth/errors";
import { MAX_TENANT_LOGO_BYTES } from "@/lib/constants/limits";
import {
  isImageAutoOptimizeEnabled,
  optimizeItemImage,
  optimizeTenantLogoImage,
} from "@/lib/storage/image-optimizer";
import {
  listStorageObjects,
  resetS3ClientForTests,
  setS3ClientForTests,
  type S3ClientLike,
} from "@/lib/storage/object-storage";
import {
  collectManagedStorageObjects,
  executeOrphanCleanup,
  planOrphanCleanup,
  type StorageObjectCandidate,
} from "@/lib/storage/orphan-cleanup";

const MANAGED_ENV_KEYS = [
  "IMAGE_AUTO_OPTIMIZE",
  "STORAGE_DRIVER",
  "STORAGE_LOCAL_DIR",
  "TENANT_LOGO_DIR",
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

const PNG_HEADER_ONLY = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
]);
const SVG_PAYLOAD = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
const HTML_PAYLOAD = Buffer.from("<!doctype html><html><body>x</body></html>");
const TEST_S3_BUCKET = "pos-umkm-ops-test-bucket";
const MINUTE_MS = 60_000;

const tempDirs: string[] = [];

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

function writeFileAt(
  baseDir: string,
  relativeKey: string,
  content: Buffer,
  mtime?: Date,
): string {
  const filePath = path.join(baseDir, ...relativeKey.split("/"));
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
  if (mtime) {
    utimesSync(filePath, mtime, mtime);
  }
  return filePath;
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

async function createExifJpeg(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 210, g: 120, b: 40 },
    },
  })
    .withExif({
      IFD0: {
        Artist: "POS UMKM Test",
        Copyright: "POS UMKM 2026",
      },
    })
    .jpeg({ quality: 90 })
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

describe("image-optimizer", () => {
  it("parses IMAGE_AUTO_OPTIMIZE flag accurately", () => {
    expect(isImageAutoOptimizeEnabled()).toBe(true);

    process.env.IMAGE_AUTO_OPTIMIZE = "false";
    expect(isImageAutoOptimizeEnabled()).toBe(false);

    process.env.IMAGE_AUTO_OPTIMIZE = "0";
    expect(isImageAutoOptimizeEnabled()).toBe(false);

    process.env.IMAGE_AUTO_OPTIMIZE = " FALSE ";
    expect(isImageAutoOptimizeEnabled()).toBe(false);

    process.env.IMAGE_AUTO_OPTIMIZE = "true";
    expect(isImageAutoOptimizeEnabled()).toBe(true);

    process.env.IMAGE_AUTO_OPTIMIZE = "1";
    expect(isImageAutoOptimizeEnabled()).toBe(true);
  });

  it("downscales a 900x600 PNG logo to fit 512x512 WebP", async () => {
    const input = await createSolidPng(900, 600);
    const result = await optimizeTenantLogoImage(input);

    expect(result.ext).toBe("webp");
    expect(result.mimeType).toBe("image/webp");
    expect(result.wasOptimized).toBe(true);
    expect(result.width).toBe(512);
    expect(result.height).toBe(341);
    expect(result.originalSize).toBe(input.byteLength);
    expect(result.optimizedSize).toBe(result.buffer.byteLength);

    const metadata = await sharp(result.buffer).metadata();
    expect(metadata.format).toBe("webp");
    expect(metadata.width).toBe(512);
    expect(metadata.height).toBe(341);
  });

  it("downscales a 1200x1000 EXIF JPEG item image to 800x667 WebP and strips EXIF", async () => {
    const input = await createExifJpeg(1200, 1000);
    const inputMeta = await sharp(input).metadata();
    expect(inputMeta.exif).toBeDefined();

    const result = await optimizeItemImage(input);
    expect(result.ext).toBe("webp");
    expect(result.mimeType).toBe("image/webp");
    expect(result.wasOptimized).toBe(true);
    expect(result.width).toBe(800);
    expect(result.height).toBe(667);

    const outputMeta = await sharp(result.buffer).metadata();
    expect(outputMeta.format).toBe("webp");
    expect(outputMeta.width).toBe(800);
    expect(outputMeta.height).toBe(667);
    expect(outputMeta.exif).toBeUndefined();
  });

  it("does not upscale a small 120x80 PNG", async () => {
    const input = await createSolidPng(120, 80);
    const result = await optimizeTenantLogoImage(input);

    expect(result.ext).toBe("webp");
    expect(result.mimeType).toBe("image/webp");
    expect(result.wasOptimized).toBe(true);
    expect(result.width).toBe(120);
    expect(result.height).toBe(80);

    const metadata = await sharp(result.buffer).metadata();
    expect(metadata.width).toBe(120);
    expect(metadata.height).toBe(80);
  });

  it("passes through exact PNG bytes when IMAGE_AUTO_OPTIMIZE is false", async () => {
    process.env.IMAGE_AUTO_OPTIMIZE = "false";
    const input = await createSolidPng(320, 240);
    const result = await optimizeTenantLogoImage(input);

    expect(result.ext).toBe("png");
    expect(result.mimeType).toBe("image/png");
    expect(result.wasOptimized).toBe(false);
    expect(result.width).toBeNull();
    expect(result.height).toBeNull();
    expect(result.originalSize).toBe(input.byteLength);
    expect(result.optimizedSize).toBe(input.byteLength);
    expect(result.buffer.equals(input)).toBe(true);
  });

  it("rejects SVG, HTML, oversized payloads, and corrupted PNG headers with ValidationError", async () => {
    await expectValidationError(() => optimizeTenantLogoImage(SVG_PAYLOAD));
    await expectValidationError(() => optimizeTenantLogoImage(HTML_PAYLOAD));
    await expectValidationError(() =>
      optimizeTenantLogoImage(
        Buffer.concat([PNG_HEADER_ONLY, Buffer.alloc(MAX_TENANT_LOGO_BYTES)]),
      ),
    );
    await expectValidationError(() => optimizeTenantLogoImage(PNG_HEADER_ONLY));
  });
});

describe("listStorageObjects", () => {
  it("handles missing dir, recursive sorting, prefix filtering, ignored files, maxKeys, and bad prefixes locally", async () => {
    const missingDir = path.join(tmpdir(), `pos-missing-${uuidv7()}`);
    expect(await listStorageObjects({ localBaseDir: missingDir })).toEqual([]);

    const rootDir = createTempDir("pos-list-ops-");
    writeFileAt(rootDir, "tenants/b/items/item-2.webp", Buffer.from("b2"));
    writeFileAt(rootDir, "tenants/a/logo.png", Buffer.from("al"));
    writeFileAt(rootDir, "tenants/a/items/item-1.webp", Buffer.from("a1"));
    writeFileAt(rootDir, "_healthcheck/probe-1.png", Buffer.from("hc"));
    writeFileAt(rootDir, "tenants/a/.hidden.png", Buffer.from("hid"));
    writeFileAt(rootDir, "tenants/a/upload.tmp", Buffer.from("tmp"));
    writeFileAt(rootDir, "tenants/.hidden-dir/ignored.png", Buffer.from("hd"));

    const allEntries = await listStorageObjects({ localBaseDir: rootDir });
    expect(allEntries.map((entry) => entry.key)).toEqual([
      "_healthcheck/probe-1.png",
      "tenants/a/items/item-1.webp",
      "tenants/a/logo.png",
      "tenants/b/items/item-2.webp",
    ]);

    const tenantAEntries = await listStorageObjects({
      localBaseDir: rootDir,
      prefix: "tenants/a/",
    });
    expect(tenantAEntries.map((entry) => entry.key)).toEqual([
      "tenants/a/items/item-1.webp",
      "tenants/a/logo.png",
    ]);

    const cappedEntries = await listStorageObjects({
      localBaseDir: rootDir,
      maxKeys: 2,
    });
    const cappedKeys = cappedEntries.map((entry) => entry.key);
    const allKeys = new Set(allEntries.map((entry) => entry.key));
    expect(cappedEntries).toHaveLength(2);
    expect(cappedKeys).toEqual([...cappedKeys].sort());
    expect(cappedKeys.every((key) => allKeys.has(key))).toBe(true);

    const invalidPrefixes = [
      "../evil",
      "tenants/../a",
      "tenants\\a",
      "/tenants/a",
      "/",
      "tenants/a\x00bad",
    ];
    for (const prefix of invalidPrefixes) {
      await expectValidationError(() =>
        listStorageObjects({ localBaseDir: rootDir, prefix }),
      );
    }
  });

  it("paginates S3 ListObjectsV2, strips S3_KEY_PREFIX, skips folder placeholders, and enforces maxKeys", async () => {
    configureS3Env({ S3_KEY_PREFIX: "pos-env" });

    const seenTokens: Array<string | undefined> = [];
    const seenMaxKeys: Array<number | undefined> = [];
    const timestamp = new Date("2026-12-20T00:00:00.000Z");

    const client: S3ClientLike = {
      async send(command: unknown) {
        if (!(command instanceof ListObjectsV2Command)) {
          throw new Error(`Unexpected command: ${String(command)}`);
        }
        expect(command.input.Bucket).toBe(TEST_S3_BUCKET);
        expect(command.input.Prefix).toBe("pos-env/tenants/");
        seenTokens.push(command.input.ContinuationToken);
        seenMaxKeys.push(command.input.MaxKeys);

        if (!command.input.ContinuationToken) {
          return {
            Contents: [
              { Key: "pos-env/tenants/", Size: 0, LastModified: timestamp },
              {
                Key: "pos-env/tenants/b/logo.webp",
                Size: 20,
                LastModified: timestamp,
              },
              {
                Key: "pos-env/tenants/a/",
                Size: 0,
                LastModified: timestamp,
              },
              {
                Key: "other-prefix/tenants/z/logo.png",
                Size: 99,
                LastModified: timestamp,
              },
            ],
            IsTruncated: true,
            NextContinuationToken: "page-2-token",
          };
        }

        if (command.input.ContinuationToken === "page-2-token") {
          return {
            Contents: [
              {
                Key: "pos-env/tenants/a/items/1.webp",
                Size: 30,
                LastModified: timestamp,
              },
              {
                Key: "pos-env/tenants/c/logo.png",
                Size: 40,
                LastModified: timestamp,
              },
            ],
            IsTruncated: true,
            NextContinuationToken: "page-3-token",
          };
        }

        return {
          Contents: [
            {
              Key: "pos-env/tenants/d/logo.png",
              Size: 50,
              LastModified: timestamp,
            },
          ],
          IsTruncated: false,
        };
      },
    };
    setS3ClientForTests(client);

    const allEntries = await listStorageObjects({ prefix: "tenants/" });
    expect(seenTokens).toEqual([undefined, "page-2-token", "page-3-token"]);
    expect(allEntries.map((entry) => entry.key)).toEqual([
      "tenants/a/items/1.webp",
      "tenants/b/logo.webp",
      "tenants/c/logo.png",
      "tenants/d/logo.png",
    ]);

    seenTokens.length = 0;
    seenMaxKeys.length = 0;
    const cappedEntries = await listStorageObjects({
      prefix: "tenants/",
      maxKeys: 2,
    });
    expect(seenTokens).toEqual([undefined, "page-2-token"]);
    expect(seenMaxKeys).toEqual([2, 1]);
    expect(cappedEntries).toHaveLength(2);
    expect(cappedEntries.map((entry) => entry.key)).toEqual([
      "tenants/a/items/1.webp",
      "tenants/b/logo.webp",
    ]);
  });
});

describe("orphan-cleanup", () => {
  it("classifies orphans, retains active objects, skips recent/unknown keys, and validates minAgeMinutes", async () => {
    const now = new Date("2026-12-27T12:00:00.000Z");
    const oldTime = new Date(now.getTime() - 120 * MINUTE_MS);
    const recentTime = new Date(now.getTime() - 15 * MINUTE_MS);

    const activeTenantId = uuidv7();
    const clearedLogoTenantId = uuidv7();
    const missingTenantId = uuidv7();
    const activeItemId = uuidv7();
    const clearedItemId = uuidv7();
    const missingItemId = uuidv7();
    const recentMissingTenantId = uuidv7();

    const objects: StorageObjectCandidate[] = [
      {
        key: `tenants/${activeTenantId}/logo.webp`,
        size: 100,
        lastModified: oldTime,
        source: "s3",
      },
      {
        key: `tenants/${activeTenantId}/items/${activeItemId}.webp`,
        size: 200,
        lastModified: oldTime,
        source: "s3",
      },
      {
        key: `tenants/${missingTenantId}/logo.png`,
        size: 11,
        lastModified: oldTime,
        source: "s3",
      },
      {
        key: `tenants/${clearedLogoTenantId}/logo.jpg`,
        size: 22,
        lastModified: oldTime,
        source: "s3",
      },
      {
        key: `tenants/${activeTenantId}/items/${missingItemId}.png`,
        size: 33,
        lastModified: oldTime,
        source: "s3",
      },
      {
        key: `tenants/${activeTenantId}/items/${clearedItemId}.webp`,
        size: 44,
        lastModified: oldTime,
        source: "s3",
      },
      {
        key: `tenants/${recentMissingTenantId}/logo.png`,
        size: 55,
        lastModified: recentTime,
        source: "s3",
      },
      {
        key: "_healthcheck/probe-123.png",
        size: 66,
        lastModified: oldTime,
        source: "s3",
      },
    ];

    const plan = planOrphanCleanup({
      objects,
      tenants: [
        { id: activeTenantId, logoUrl: "/api/tenant/logo" },
        { id: clearedLogoTenantId, logoUrl: null },
      ],
      items: [
        {
          id: activeItemId,
          tenantId: activeTenantId,
          imageUrl: `/api/items/${activeItemId}/image`,
        },
        {
          id: clearedItemId,
          tenantId: activeTenantId,
          imageUrl: "   ",
        },
      ],
      now,
      minAgeMinutes: 60,
    });

    expect(plan.scannedCount).toBe(8);
    expect(plan.retainedCount).toBe(2);
    expect(plan.skippedRecentCount).toBe(1);
    expect(plan.skippedUnknownKeyCount).toBe(1);
    expect(plan.totalOrphanBytes).toBe(11 + 22 + 33 + 44);
    expect(
      plan.orphans.map((entry) => ({
        key: entry.candidate.key,
        reason: entry.reason,
      })),
    ).toEqual([
      {
        key: `tenants/${missingTenantId}/logo.png`,
        reason: "missing_tenant",
      },
      {
        key: `tenants/${clearedLogoTenantId}/logo.jpg`,
        reason: "cleared_logo",
      },
      {
        key: `tenants/${activeTenantId}/items/${missingItemId}.png`,
        reason: "missing_item",
      },
      {
        key: `tenants/${activeTenantId}/items/${clearedItemId}.webp`,
        reason: "cleared_item_image",
      },
    ]);

    await expectValidationError(() =>
      planOrphanCleanup({
        objects: [],
        tenants: [],
        items: [],
        minAgeMinutes: -1,
      }),
    );
    await expectValidationError(() =>
      planOrphanCleanup({
        objects: [],
        tenants: [],
        items: [],
        minAgeMinutes: Number.NaN,
      }),
    );
  });

  it("collects local managed files and deletes only old orphans when apply is true", async () => {
    const localRootDir = createTempDir("pos-orphan-root-");
    const localLogosDir = createTempDir("pos-orphan-logos-");
    process.env.STORAGE_LOCAL_DIR = localRootDir;
    process.env.TENANT_LOGO_DIR = localLogosDir;

    const now = new Date();
    const oldTime = new Date(now.getTime() - 120 * MINUTE_MS);
    const recentTime = new Date(now.getTime() - 10 * MINUTE_MS);

    const activeTenantId = uuidv7();
    const orphanTenantId = uuidv7();
    const activeItemId = uuidv7();
    const oldOrphanItemId = uuidv7();
    const recentOrphanItemId = uuidv7();

    const activeLogoPath = writeFileAt(
      localLogosDir,
      `${activeTenantId}.webp`,
      Buffer.from("active-logo"),
      oldTime,
    );
    const orphanLogoPath = writeFileAt(
      localLogosDir,
      `${orphanTenantId}.png`,
      Buffer.from("orphan-logo"),
      oldTime,
    );
    const activeItemPath = writeFileAt(
      localRootDir,
      `tenants/${activeTenantId}/items/${activeItemId}.webp`,
      Buffer.from("active-item"),
      oldTime,
    );
    const oldOrphanItemPath = writeFileAt(
      localRootDir,
      `tenants/${activeTenantId}/items/${oldOrphanItemId}.png`,
      Buffer.from("old-orphan-item"),
      oldTime,
    );
    const recentOrphanItemPath = writeFileAt(
      localRootDir,
      `tenants/${activeTenantId}/items/${recentOrphanItemId}.png`,
      Buffer.from("recent-orphan-item"),
      recentTime,
    );

    const objects = await collectManagedStorageObjects();
    expect(objects).toHaveLength(5);

    const plan = planOrphanCleanup({
      objects,
      tenants: [{ id: activeTenantId, logoUrl: "/api/tenant/logo" }],
      items: [
        {
          id: activeItemId,
          tenantId: activeTenantId,
          imageUrl: `/api/items/${activeItemId}/image`,
        },
      ],
      now,
      minAgeMinutes: 60,
    });

    expect(plan.orphans).toHaveLength(2);
    expect(plan.retainedCount).toBe(2);
    expect(plan.skippedRecentCount).toBe(1);

    const dryRunResult = await executeOrphanCleanup({ plan, apply: false });
    expect(dryRunResult.dryRun).toBe(true);
    expect(dryRunResult.deletedCount).toBe(0);
    expect(dryRunResult.deletedBytes).toBe(0);
    expect(dryRunResult.errors).toEqual([]);
    expect(existsSync(orphanLogoPath)).toBe(true);
    expect(existsSync(oldOrphanItemPath)).toBe(true);

    const applyResult = await executeOrphanCleanup({ plan, apply: true });
    expect(applyResult.dryRun).toBe(false);
    expect(applyResult.deletedCount).toBe(2);
    expect(applyResult.deletedBytes).toBe(
      Buffer.byteLength("orphan-logo") + Buffer.byteLength("old-orphan-item"),
    );
    expect(applyResult.errors).toEqual([]);

    expect(existsSync(orphanLogoPath)).toBe(false);
    expect(existsSync(oldOrphanItemPath)).toBe(false);
    expect(existsSync(activeLogoPath)).toBe(true);
    expect(existsSync(activeItemPath)).toBe(true);
    expect(existsSync(recentOrphanItemPath)).toBe(true);
  });

  it("continues deleting remaining S3 orphans when one DeleteObjectCommand fails", async () => {
    configureS3Env();

    const firstKey = `tenants/${uuidv7()}/logo.png`;
    const failingKey = `tenants/${uuidv7()}/logo.jpg`;
    const thirdKey = `tenants/${uuidv7()}/logo.webp`;
    const deletedKeys: string[] = [];

    const client: S3ClientLike = {
      async send(command: unknown) {
        if (!(command instanceof DeleteObjectCommand)) {
          throw new Error(`Unexpected command: ${String(command)}`);
        }
        const key = command.input.Key ?? "";
        if (key === failingKey) {
          throw new Error("Simulated S3 delete failure");
        }
        deletedKeys.push(key);
        return {};
      },
    };
    setS3ClientForTests(client);

    const oldTime = new Date("2026-12-20T00:00:00.000Z");
    const result = await executeOrphanCleanup({
      apply: true,
      plan: {
        scannedCount: 3,
        skippedRecentCount: 0,
        skippedUnknownKeyCount: 0,
        retainedCount: 0,
        totalOrphanBytes: 60,
        orphans: [
          {
            candidate: {
              key: firstKey,
              size: 10,
              lastModified: oldTime,
              source: "s3",
            },
            reason: "missing_tenant",
          },
          {
            candidate: {
              key: failingKey,
              size: 20,
              lastModified: oldTime,
              source: "s3",
            },
            reason: "cleared_logo",
          },
          {
            candidate: {
              key: thirdKey,
              size: 30,
              lastModified: oldTime,
              source: "s3",
            },
            reason: "missing_tenant",
          },
        ],
      },
    });

    expect(result.dryRun).toBe(false);
    expect(deletedKeys).toEqual([firstKey, thirdKey]);
    expect(result.deletedCount).toBe(2);
    expect(result.deletedBytes).toBe(40);
    expect(result.errors).toEqual([
      {
        key: failingKey,
        message: "Simulated S3 delete failure",
      },
    ]);
  });
});