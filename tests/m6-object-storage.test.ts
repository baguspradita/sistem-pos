import {
  existsSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { and, eq, inArray } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { db, pool } from "@/db";
import {
  analyticsEvents,
  auditLogs,
  categories,
  items,
  loginAttempts,
  outlets,
  paymentMethods,
  priceHistory,
  tenants,
  units,
  userOutlets,
  userSessions,
  users,
} from "@/db/schema.mysql";
import {
  AppError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { MAX_ITEM_IMAGE_BYTES } from "@/lib/constants/limits";
import {
  deleteItemImage,
  readItemImage,
  saveItemImage,
} from "@/lib/storage/item-image";
import {
  getS3StorageConfig,
  getStorageDriver,
  resetS3ClientForTests,
  resolveStorageKey,
  setS3ClientForTests,
  type S3ClientLike,
} from "@/lib/storage/object-storage";
import {
  deleteTenantLogo,
  readTenantLogo,
  saveTenantLogo,
} from "@/lib/storage/tenant-logo";
import {
  isSafeItemImageUrl,
  MAX_ITEM_IMAGE_URL_LENGTH,
} from "@/lib/validators/catalog";
import {
  registerOwnerAndTenant,
  type AuthResult,
} from "@/services/auth.service";
import {
  assertItemExistsForTenant,
  createItem,
  listUnits,
  updateItem,
  updateItemImageUrl,
} from "@/services/catalog.service";
import type { TenantContext } from "@/services/tenant-context";
import { createUser } from "@/services/user.service";

const MANAGED_ENV_KEYS = [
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

const PNG_BUF = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
]);
const JPG_BUF = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_BUF = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([0x10, 0x00, 0x00, 0x00]),
  Buffer.from("WEBP"),
  Buffer.from([0x00, 0x01]),
]);
const SVG_PAYLOAD = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
const HTML_PAYLOAD = Buffer.from("<!doctype html><html><body>x</body></html>");
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";
const TEST_S3_BUCKET = "pos-umkm-test-bucket";
const TEST_CDN_BASE = "https://cdn.tokoanda.id";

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

function configureValidS3Env(overrides: Partial<Record<ManagedEnvKey, string>> = {}): void {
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

interface MockS3Object {
  body: Buffer;
  contentType: string | undefined;
  cacheControl: string | undefined;
}

function createAsyncChunkBody(
  buffer: Buffer,
  chunkSize = 64 * 1024,
  onDestroy?: () => void,
): AsyncIterable<Uint8Array> & { destroy: () => void } {
  return {
    destroy: () => {
      onDestroy?.();
    },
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
  options: {
    expectedBucket?: string;
    missingErrorMode?: "NoSuchKey" | "Http404";
  } = {},
): S3ClientLike {
  const expectedBucket = options.expectedBucket ?? TEST_S3_BUCKET;
  const missingErrorMode = options.missingErrorMode ?? "NoSuchKey";

  return {
    async send(command: unknown): Promise<unknown> {
      if (command instanceof PutObjectCommand) {
        expect(command.input.Bucket).toBe(expectedBucket);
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
        expect(command.input.Bucket).toBe(expectedBucket);
        const key = command.input.Key;
        const entry = key ? objects.get(key) : undefined;
        if (!entry) {
          if (missingErrorMode === "Http404") {
            throw {
              name: "UnknownError",
              $metadata: { httpStatusCode: 404 },
            };
          }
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
        expect(command.input.Bucket).toBe(expectedBucket);
        if (command.input.Key) {
          objects.delete(command.input.Key);
        }
        return {};
      }

      throw new Error(`Unsupported mock S3 command: ${String(command)}`);
    },
  };
}

function expectStorageConfigError(fn: () => unknown): void {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(AppError);
  expect((caught as AppError).code).toBe("STORAGE_CONFIG_ERROR");
  expect((caught as AppError).statusCode).toBe(500);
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

describe("Object storage config and key validation", () => {
  it("parses STORAGE_DRIVER safely and rejects unknown values", () => {
    expect(getStorageDriver()).toBe("local");

    process.env.STORAGE_DRIVER = "   ";
    expect(getStorageDriver()).toBe("local");

    process.env.STORAGE_DRIVER = "local";
    expect(getStorageDriver()).toBe("local");

    process.env.STORAGE_DRIVER = "LOCAL";
    expect(getStorageDriver()).toBe("local");

    process.env.STORAGE_DRIVER = " s3 ";
    expect(getStorageDriver()).toBe("s3");

    process.env.STORAGE_DRIVER = "S3";
    expect(getStorageDriver()).toBe("s3");

    process.env.STORAGE_DRIVER = "gcs";
    expectStorageConfigError(() => getStorageDriver());
  });

  it("validates required S3 env vars, URLs, prefix, and path-style defaults", () => {
    configureValidS3Env({ S3_BUCKET: undefined });
    expectStorageConfigError(() => getS3StorageConfig());

    configureValidS3Env({ S3_ACCESS_KEY_ID: undefined });
    expectStorageConfigError(() => getS3StorageConfig());

    configureValidS3Env({ S3_SECRET_ACCESS_KEY: undefined });
    expectStorageConfigError(() => getS3StorageConfig());

    const invalidPublicUrls = [
      "http://cdn.tokoanda.id",
      "javascript:alert(1)",
      "https://cdn.tokoanda.id?token=abc",
      "https://cdn.tokoanda.id#frag",
      "https://user:pass@cdn.tokoanda.id",
      "https://user@cdn.tokoanda.id",
    ];
    for (const badUrl of invalidPublicUrls) {
      configureValidS3Env({ S3_PUBLIC_BASE_URL: badUrl });
      expectStorageConfigError(() => getS3StorageConfig());
    }

    const invalidPrefixes = [
      "../evil",
      "pos/../evil",
      "pos\x07bad",
      "pos\\evil",
      "pos/with space",
    ];
    for (const badPrefix of invalidPrefixes) {
      configureValidS3Env({ S3_KEY_PREFIX: badPrefix });
      expectStorageConfigError(() => getS3StorageConfig());
    }

    configureValidS3Env({ S3_FORCE_PATH_STYLE: "yes" });
    expectStorageConfigError(() => getS3StorageConfig());

    // Default without endpoint: forcePathStyle is false, region defaults to "auto".
    configureValidS3Env({
      S3_PUBLIC_BASE_URL: `${TEST_CDN_BASE}///`,
      S3_KEY_PREFIX: "/pos/",
    });
    expect(getS3StorageConfig()).toEqual({
      bucket: TEST_S3_BUCKET,
      region: "auto",
      endpoint: undefined,
      accessKeyId: "test-access-key",
      secretAccessKey: "test-secret-key",
      forcePathStyle: false,
      keyPrefix: "pos",
      publicBaseUrl: TEST_CDN_BASE,
    });

    // With custom endpoint: forcePathStyle auto-defaults to true.
    configureValidS3Env({
      S3_ENDPOINT: "https://r2.example.test///",
      S3_REGION: "ap-southeast-1",
    });
    const endpointConfig = getS3StorageConfig();
    expect(endpointConfig.forcePathStyle).toBe(true);
    expect(endpointConfig.endpoint).toBe("https://r2.example.test");
    expect(endpointConfig.region).toBe("ap-southeast-1");

    // Explicit false overrides endpoint default.
    configureValidS3Env({
      S3_ENDPOINT: "https://r2.example.test",
      S3_FORCE_PATH_STYLE: "false",
    });
    expect(getS3StorageConfig().forcePathStyle).toBe(false);
  });

  it("validates storage keys and applies S3_KEY_PREFIX only in s3 mode", () => {
    const invalidKeys = [
      "",
      "../secret.png",
      "tenants/../secret.png",
      "/tenants/a/logo.png",
      "tenants/a/logo.png/",
      "tenants\\a\\logo.png",
      "tenants/a/logo\x00.png",
      "tenants/a/./logo.png",
    ];
    for (const badKey of invalidKeys) {
      expect(() => resolveStorageKey(badKey)).toThrow(ValidationError);
    }

    process.env.S3_KEY_PREFIX = "pos";
    expect(resolveStorageKey("tenants/a/logo.png")).toBe("tenants/a/logo.png");

    configureValidS3Env({ S3_KEY_PREFIX: "pos" });
    expect(resolveStorageKey("tenants/a/logo.png")).toBe(
      "pos/tenants/a/logo.png",
    );

    configureValidS3Env({ S3_KEY_PREFIX: undefined });
    expect(resolveStorageKey("tenants/a/logo.png")).toBe("tenants/a/logo.png");
  });
});

describe("S3 driver with mocked in-memory bucket", () => {
  it("supports tenant logo private mode, replacement cleanup, deletion, and magic-byte sniffing", async () => {
    configureValidS3Env();
    const bucket = new Map<string, MockS3Object>();
    setS3ClientForTests(createInMemoryS3Client(bucket));

    const tenantId = uuidv7();
    const pngKey = `tenants/${tenantId}/logo.png`;
    const jpgKey = `tenants/${tenantId}/logo.jpg`;

    const savedPng = await saveTenantLogo(tenantId, PNG_BUF);
    expect(savedPng).toEqual({
      ext: "png",
      contentType: "image/png",
      mimeType: "image/png",
      size: PNG_BUF.byteLength,
      key: pngKey,
      publicUrl: null,
    });
    expect(bucket.get(pngKey)?.cacheControl).toBe(IMMUTABLE_CACHE_CONTROL);

    const readPng = await readTenantLogo(tenantId);
    expect(readPng?.contentType).toBe("image/png");
    expect(readPng?.buffer.equals(PNG_BUF)).toBe(true);

    const savedJpg = await saveTenantLogo(tenantId, JPG_BUF);
    expect(savedJpg.ext).toBe("jpg");
    expect(savedJpg.key).toBe(jpgKey);
    expect(savedJpg.publicUrl).toBeNull();
    expect(bucket.has(pngKey)).toBe(false);
    expect(bucket.has(jpgKey)).toBe(true);
    expect((await readTenantLogo(tenantId))?.contentType).toBe("image/jpeg");

    await deleteTenantLogo(tenantId);
    expect(bucket.size).toBe(0);
    expect(await readTenantLogo(tenantId)).toBeNull();
  });

  it("supports tenant logo hybrid public CDN mode with S3_KEY_PREFIX", async () => {
    configureValidS3Env({
      S3_PUBLIC_BASE_URL: `${TEST_CDN_BASE}/`,
      S3_KEY_PREFIX: "pos",
    });
    const bucket = new Map<string, MockS3Object>();
    setS3ClientForTests(createInMemoryS3Client(bucket));

    const tenantId = uuidv7();
    const expectedKey = `pos/tenants/${tenantId}/logo.webp`;
    const saved = await saveTenantLogo(tenantId, WEBP_BUF);

    expect(saved.key).toBe(expectedKey);
    expect(saved.publicUrl).toBe(`${TEST_CDN_BASE}/${expectedKey}`);
    expect(bucket.has(expectedKey)).toBe(true);
    expect((await readTenantLogo(tenantId))?.contentType).toBe("image/webp");
  });

  it("supports item image private/public modes, format switch cleanup, delete, and 404/NoSuchKey", async () => {
    configureValidS3Env();
    const bucket = new Map<string, MockS3Object>();
    setS3ClientForTests(
      createInMemoryS3Client(bucket, { missingErrorMode: "NoSuchKey" }),
    );

    const tenantId = uuidv7();
    const itemId = uuidv7();
    const pngKey = `tenants/${tenantId}/items/${itemId}.png`;
    const jpgKey = `tenants/${tenantId}/items/${itemId}.jpg`;

    expect(await readItemImage(tenantId, itemId)).toBeNull();

    const savedPng = await saveItemImage(tenantId, itemId, PNG_BUF);
    expect(savedPng).toEqual({
      ext: "png",
      mimeType: "image/png",
      size: PNG_BUF.byteLength,
      key: pngKey,
      publicUrl: null,
    });
    expect(bucket.get(pngKey)?.cacheControl).toBe(IMMUTABLE_CACHE_CONTROL);
    expect((await readItemImage(tenantId, itemId))?.buffer.equals(PNG_BUF)).toBe(
      true,
    );

    const savedJpg = await saveItemImage(tenantId, itemId, JPG_BUF);
    expect(savedJpg.ext).toBe("jpg");
    expect(savedJpg.key).toBe(jpgKey);
    expect(bucket.has(pngKey)).toBe(false);
    expect(bucket.has(jpgKey)).toBe(true);

    await deleteItemImage(tenantId, itemId);
    expect(bucket.size).toBe(0);

    setS3ClientForTests(
      createInMemoryS3Client(bucket, { missingErrorMode: "Http404" }),
    );
    expect(await readItemImage(tenantId, itemId)).toBeNull();

    configureValidS3Env({
      S3_PUBLIC_BASE_URL: `${TEST_CDN_BASE}/`,
      S3_KEY_PREFIX: "pos",
    });
    const publicKey = `pos/tenants/${tenantId}/items/${itemId}.webp`;
    const savedWebp = await saveItemImage(tenantId, itemId, WEBP_BUF);
    expect(savedWebp.key).toBe(publicKey);
    expect(savedWebp.publicUrl).toBe(`${TEST_CDN_BASE}/${publicKey}`);
    expect((await readItemImage(tenantId, itemId))?.mimeType).toBe("image/webp");
  });

  it("enforces MAX_ITEM_IMAGE_BYTES on both ContentLength and unknown-length S3 streams", async () => {
    configureValidS3Env();
    const tenantId = uuidv7();
    const itemId = uuidv7();
    const oversizedPayload = Buffer.concat([
      PNG_BUF,
      Buffer.alloc(MAX_ITEM_IMAGE_BYTES),
    ]);
    const destroySpy = vi.fn();

    // Case 1: ContentLength omitted, so limit is enforced while consuming chunks.
    setS3ClientForTests({
      async send(command: unknown) {
        if (command instanceof GetObjectCommand) {
          return {
            Body: createAsyncChunkBody(oversizedPayload, 512 * 1024, destroySpy),
            ContentType: "image/png",
          };
        }
        throw new Error("Unexpected command");
      },
    });

    let streamErr: unknown;
    try {
      await readItemImage(tenantId, itemId);
    } catch (error) {
      streamErr = error;
    }
    expect(streamErr).toBeInstanceOf(AppError);
    expect((streamErr as AppError).code).toBe("STORAGE_OBJECT_TOO_LARGE");
    expect((streamErr as AppError).statusCode).toBe(413);
    expect(destroySpy).toHaveBeenCalledTimes(1);

    // Case 2: ContentLength header already exceeds limit.
    const headerDestroySpy = vi.fn();
    setS3ClientForTests({
      async send(command: unknown) {
        if (command instanceof GetObjectCommand) {
          return {
            Body: createAsyncChunkBody(PNG_BUF, 16, headerDestroySpy),
            ContentType: "image/png",
            ContentLength: MAX_ITEM_IMAGE_BYTES + 1,
          };
        }
        throw new Error("Unexpected command");
      },
    });

    let headerErr: unknown;
    try {
      await readItemImage(tenantId, itemId);
    } catch (error) {
      headerErr = error;
    }
    expect(headerErr).toBeInstanceOf(AppError);
    expect((headerErr as AppError).code).toBe("STORAGE_OBJECT_TOO_LARGE");
    expect((headerErr as AppError).statusCode).toBe(413);
    expect(headerDestroySpy).toHaveBeenCalledTimes(1);
  });

  it("propagates unexpected non-404 S3 errors instead of returning null", async () => {
    configureValidS3Env();
    setS3ClientForTests({
      async send() {
        const err = new Error("AccessDenied");
        err.name = "AccessDenied";
        throw err;
      },
    });

    await expect(readItemImage(uuidv7(), uuidv7())).rejects.toThrow(
      "AccessDenied",
    );
  });
});

describe("Local disk driver with isolated temp directories", () => {
  it("handles item image save, read, format switch cleanup, delete, and validation", async () => {
    const storageDir = createTempDir("pos-storage-test-");
    process.env.STORAGE_LOCAL_DIR = storageDir;

    const tenantId = uuidv7();
    const itemId = uuidv7();
    const pngPath = path.join(
      storageDir,
      "tenants",
      tenantId,
      "items",
      `${itemId}.png`,
    );
    const webpPath = path.join(
      storageDir,
      "tenants",
      tenantId,
      "items",
      `${itemId}.webp`,
    );

    await expect(saveItemImage("../evil", itemId, PNG_BUF)).rejects.toThrow(
      ValidationError,
    );
    await expect(saveItemImage(tenantId, "not-a-uuid", PNG_BUF)).rejects.toThrow(
      ValidationError,
    );
    await expect(saveItemImage(tenantId, itemId, SVG_PAYLOAD)).rejects.toThrow(
      ValidationError,
    );
    await expect(saveItemImage(tenantId, itemId, HTML_PAYLOAD)).rejects.toThrow(
      ValidationError,
    );
    await expect(saveItemImage(tenantId, itemId, Buffer.alloc(0))).rejects.toThrow(
      ValidationError,
    );
    await expect(
      saveItemImage(
        tenantId,
        itemId,
        Buffer.concat([PNG_BUF, Buffer.alloc(MAX_ITEM_IMAGE_BYTES)]),
      ),
    ).rejects.toThrow(ValidationError);

    const savedPng = await saveItemImage(tenantId, itemId, PNG_BUF);
    expect(savedPng.ext).toBe("png");
    expect(savedPng.publicUrl).toBeNull();
    expect(existsSync(pngPath)).toBe(true);
    expect((await readItemImage(tenantId, itemId))?.buffer.equals(PNG_BUF)).toBe(
      true,
    );

    const savedWebp = await saveItemImage(tenantId, itemId, WEBP_BUF);
    expect(savedWebp.ext).toBe("webp");
    expect(existsSync(pngPath)).toBe(false);
    expect(existsSync(webpPath)).toBe(true);
    expect((await readItemImage(tenantId, itemId))?.mimeType).toBe("image/webp");

    await deleteItemImage(tenantId, itemId);
    expect(existsSync(webpPath)).toBe(false);
    expect(await readItemImage(tenantId, itemId)).toBeNull();

    // Spoofed bytes stored with a .png extension must not be served.
    mkdirSync(path.dirname(pngPath), { recursive: true });
    writeFileSync(pngPath, SVG_PAYLOAD);
    expect(await readItemImage(tenantId, itemId)).toBeNull();
  });

  it("handles tenant logo save, format switch cleanup, and delete under TENANT_LOGO_DIR", async () => {
    const logoDir = createTempDir("pos-storage-test-");
    process.env.TENANT_LOGO_DIR = logoDir;

    const tenantId = uuidv7();
    const pngPath = path.join(logoDir, `${tenantId}.png`);
    const webpPath = path.join(logoDir, `${tenantId}.webp`);

    await expect(saveTenantLogo("not-a-uuid", PNG_BUF)).rejects.toThrow(
      ValidationError,
    );
    await expect(saveTenantLogo(tenantId, SVG_PAYLOAD)).rejects.toThrow(
      ValidationError,
    );

    const savedPng = await saveTenantLogo(tenantId, PNG_BUF);
    expect(savedPng.ext).toBe("png");
    expect(savedPng.publicUrl).toBeNull();
    expect(existsSync(pngPath)).toBe(true);

    const savedWebp = await saveTenantLogo(tenantId, WEBP_BUF);
    expect(savedWebp.ext).toBe("webp");
    expect(existsSync(pngPath)).toBe(false);
    expect(existsSync(webpPath)).toBe(true);
    expect((await readTenantLogo(tenantId))?.contentType).toBe("image/webp");

    await deleteTenantLogo(tenantId);
    expect(existsSync(webpPath)).toBe(false);
    expect(await readTenantLogo(tenantId)).toBeNull();
  });
});

describe("Catalog image URL validator (isSafeItemImageUrl)", () => {
  it("accepts internal item image URLs, local menu assets, and HTTPS URLs", () => {
    const validId = uuidv7();
    const validUrls = [
      `/api/items/${validId}/image`,
      `/api/items/${validId}/image?v=1735000000000`,
      "/images/menu/kopi-susu.webp",
      "https://cdn.tokoanda.id/tenants/a/items/b.jpg",
    ];

    for (const url of validUrls) {
      expect(isSafeItemImageUrl(url)).toBe(true);
    }
  });

  it("rejects malformed UUIDs, traversal, insecure schemes, whitespace, and oversized URLs", () => {
    const validId = uuidv7();
    const oversizedUrl = `https://cdn.tokoanda.id/${"a".repeat(MAX_ITEM_IMAGE_URL_LENGTH)}.jpg`;
    const invalidUrls: Array<string | null | undefined> = [
      null,
      undefined,
      "",
      "   ",
      "/api/items/not-a-uuid/image",
      `/api/items/${validId}/../image`,
      "http://cdn.tokoanda.id/a.jpg",
      "javascript:alert(1)",
      "data:image/png;base64,AAA",
      "https://cdn.tokoanda.id/my photo.jpg",
      "/images/menu/kopi susu.webp",
      oversizedUrl,
    ];

    for (const badUrl of invalidUrls) {
      expect(isSafeItemImageUrl(badUrl)).toBe(false);
    }
  });
});

describe("Catalog item image DB integration and tenant isolation", () => {
  const runId = uuidv7();
  const trackedTenantIds = new Set<string>();
  const trackedEmails = new Set<string>();

  let tenantA!: AuthResult;
  let ownerACtx!: TenantContext;
  let cashierACtx!: TenantContext;
  let ownerBCtx!: TenantContext;
  let unitAId = "";
  let itemAId = "";

  function makeEmail(label: string): string {
    const email = `m6-storage-${runId}-${label}@example.test`.toLowerCase();
    trackedEmails.add(email);
    return email;
  }

  beforeAll(async () => {
    tenantA = await registerOwnerAndTenant({
      businessName: "Toko Storage A",
      businessType: "fnb",
      timezone: "Asia/Jakarta",
      ownerName: "Owner A",
      email: makeEmail("owner-a"),
      password: "Password123!",
    });
    trackedTenantIds.add(tenantA.tenant.id);
    ownerACtx = {
      tenantId: tenantA.tenant.id,
      userId: tenantA.user.id,
      role: "owner",
    };

    const cashierA = await createUser(ownerACtx, {
      name: "Kasir A",
      email: makeEmail("cashier-a"),
      password: "Password123!",
      role: "cashier",
    });
    cashierACtx = {
      tenantId: tenantA.tenant.id,
      userId: cashierA.id,
      role: "cashier",
    };

    const tenantB = await registerOwnerAndTenant({
      businessName: "Toko Storage B",
      businessType: "retail",
      timezone: "Asia/Jakarta",
      ownerName: "Owner B",
      email: makeEmail("owner-b"),
      password: "Password123!",
    });
    trackedTenantIds.add(tenantB.tenant.id);
    ownerBCtx = {
      tenantId: tenantB.tenant.id,
      userId: tenantB.user.id,
      role: "owner",
    };

    const unitsA = await listUnits(ownerACtx);
    const pcsUnit = unitsA.find((unit) => !unit.allowDecimal) ?? unitsA[0];
    if (!pcsUnit) {
      throw new Error("Expected seeded unit for Tenant A");
    }
    unitAId = pcsUnit.id;

    const itemA = await createItem(ownerACtx, {
      type: "barang",
      name: "Kopi Susu Storage",
      unitId: unitAId,
      price: 18000,
      trackStock: false,
      isFavorite: false,
    });
    itemAId = itemA.id;
  });

  afterAll(async () => {
    try {
      const emailList = Array.from(trackedEmails);
      if (emailList.length > 0) {
        const orphanedUsers = await db
          .select({ tenantId: users.tenantId })
          .from(users)
          .where(inArray(users.email, emailList));
        for (const row of orphanedUsers) {
          trackedTenantIds.add(row.tenantId);
        }
        await db
          .delete(loginAttempts)
          .where(inArray(loginAttempts.email, emailList));
      }

      const tenantIdList = Array.from(trackedTenantIds);
      if (tenantIdList.length > 0) {
        await db
          .delete(auditLogs)
          .where(inArray(auditLogs.tenantId, tenantIdList));
        await db
          .delete(analyticsEvents)
          .where(inArray(analyticsEvents.tenantId, tenantIdList));
        await db
          .delete(priceHistory)
          .where(inArray(priceHistory.tenantId, tenantIdList));
        await db.delete(items).where(inArray(items.tenantId, tenantIdList));
        await db
          .delete(categories)
          .where(inArray(categories.tenantId, tenantIdList));
        await db
          .delete(paymentMethods)
          .where(inArray(paymentMethods.tenantId, tenantIdList));
        await db.delete(units).where(inArray(units.tenantId, tenantIdList));
        await db
          .delete(userSessions)
          .where(inArray(userSessions.tenantId, tenantIdList));
        await db
          .delete(userOutlets)
          .where(inArray(userOutlets.tenantId, tenantIdList));
        await db.delete(users).where(inArray(users.tenantId, tenantIdList));
        await db.delete(outlets).where(inArray(outlets.tenantId, tenantIdList));
        await db.delete(tenants).where(inArray(tenants.id, tenantIdList));
      }
    } finally {
      await pool.end();
    }
  });

  it("allows owner image updates, blocks cashier (403), and prevents cross-tenant IDOR (404)", async () => {
    const internalUrl = `/api/items/${itemAId}/image?v=123`;
    const cdnUrl = `${TEST_CDN_BASE}/menu.webp`;

    const updatedInternal = await updateItemImageUrl(
      ownerACtx,
      itemAId,
      internalUrl,
    );
    expect(updatedInternal).toEqual({ id: itemAId, imageUrl: internalUrl });

    const updatedCdn = await updateItemImageUrl(ownerACtx, itemAId, cdnUrl);
    expect(updatedCdn).toEqual({ id: itemAId, imageUrl: cdnUrl });

    await expect(
      updateItemImageUrl(ownerACtx, itemAId, "javascript:alert(1)"),
    ).rejects.toThrow(ValidationError);

    let cashierError: unknown;
    try {
      await updateItemImageUrl(cashierACtx, itemAId, `${TEST_CDN_BASE}/nope.webp`);
    } catch (error) {
      cashierError = error;
    }
    expect(cashierError).toBeInstanceOf(ForbiddenError);
    expect((cashierError as ForbiddenError).statusCode).toBe(403);

    await expect(
      assertItemExistsForTenant(ownerBCtx, itemAId),
    ).rejects.toThrow(NotFoundError);

    let idorUpdateError: unknown;
    try {
      await updateItemImageUrl(ownerBCtx, itemAId, `${TEST_CDN_BASE}/idor.webp`);
    } catch (error) {
      idorUpdateError = error;
    }
    expect(idorUpdateError).toBeInstanceOf(NotFoundError);
    expect((idorUpdateError as NotFoundError).statusCode).toBe(404);

    // Ensure rejected updates did not mutate the persisted value.
    const [persisted] = await db
      .select({ imageUrl: items.imageUrl })
      .from(items)
      .where(and(eq(items.id, itemAId), eq(items.tenantId, tenantA.tenant.id)))
      .limit(1);
    expect(persisted?.imageUrl).toBe(cdnUrl);

    const cleared = await updateItemImageUrl(ownerACtx, itemAId, null);
    expect(cleared).toEqual({ id: itemAId, imageUrl: null });

    const [afterClear] = await db
      .select({ imageUrl: items.imageUrl })
      .from(items)
      .where(and(eq(items.id, itemAId), eq(items.tenantId, tenantA.tenant.id)))
      .limit(1);
    expect(afterClear?.imageUrl).toBeNull();
  });

  it("distinguishes active vs inactive items in assertItemExistsForTenant and updateItemImageUrl", async () => {
    const tempItem = await createItem(ownerACtx, {
      type: "barang",
      name: "Roti Bakar Sementara",
      unitId: unitAId,
      price: 12000,
      trackStock: false,
      isFavorite: false,
    });

    const activeCheck = await assertItemExistsForTenant(
      ownerACtx,
      tempItem.id,
      { requireActive: true },
    );
    expect(activeCheck.isActive).toBe(true);

    await updateItem(ownerACtx, tempItem.id, { isActive: false });

    const historicalCheck = await assertItemExistsForTenant(
      ownerACtx,
      tempItem.id,
      { requireActive: false },
    );
    expect(historicalCheck).toMatchObject({
      id: tempItem.id,
      isActive: false,
    });

    await expect(
      assertItemExistsForTenant(ownerACtx, tempItem.id, { requireActive: true }),
    ).rejects.toThrow(NotFoundError);

    let inactiveUpdateError: unknown;
    try {
      await updateItemImageUrl(
        ownerACtx,
        tempItem.id,
        `${TEST_CDN_BASE}/inactive.webp`,
      );
    } catch (error) {
      inactiveUpdateError = error;
    }
    expect(inactiveUpdateError).toBeInstanceOf(NotFoundError);
    expect((inactiveUpdateError as NotFoundError).statusCode).toBe(404);
  });
});