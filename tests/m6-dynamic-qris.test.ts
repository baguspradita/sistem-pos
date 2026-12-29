import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, desc, eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import QRCode from "qrcode";
import sharp from "sharp";
import { v7 as uuidv7 } from "uuid";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  DELETE as deleteTenantQrisRoute,
  POST as postTenantQrisRoute,
} from "@/app/api/tenant/qris/route";
import { PATCH as patchTenantSettingsRoute } from "@/app/api/tenant/settings/route";
import { db, pool } from "@/db";
import {
  analyticsEvents,
  auditLogs,
  loginAttempts,
  outlets,
  paymentMethods,
  tenants,
  units,
  userOutlets,
  userSessions,
  users,
} from "@/db/schema.mysql";
import { SESSION_COOKIE_NAME, signSessionToken } from "@/lib/auth/session";
import { decodeQrisFromImageBuffer } from "@/lib/qris/decode-image";
import {
  buildDynamicQrisPayload,
  computeCrc16CcittFalse,
  extractQrisMerchantInfo,
  MAX_QRIS_PAYLOAD_LENGTH,
  parseEmvcoTlv,
  validateQrisPayload,
} from "@/lib/qris/emvco";
import { readTenantQris } from "@/lib/storage/tenant-qris";
import { updateTenantSettingsSchema } from "@/lib/validators/auth";
import {
  registerOwnerAndTenant,
  type AuthResult,
} from "@/services/auth.service";
import type { TenantContext } from "@/services/tenant-context";

const cookieState = vi.hoisted(() => ({
  sessionToken: undefined as string | undefined,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "pos_session" && cookieState.sessionToken
        ? { name, value: cookieState.sessionToken }
        : undefined,
    set: () => undefined,
  }),
}));

const MANAGED_ENV_KEYS = [
  "APP_ORIGIN",
  "IMAGE_AUTO_OPTIMIZE",
  "STORAGE_DRIVER",
  "STORAGE_LOCAL_DIR",
  "TENANT_QRIS_DIR",
] as const;

type ManagedEnvKey = (typeof MANAGED_ENV_KEYS)[number];

const initialEnv = new Map<ManagedEnvKey, string | undefined>();
for (const key of MANAGED_ENV_KEYS) {
  initialEnv.set(key, process.env[key]);
}

const TEST_ORIGIN = "http://localhost:3000";
const TEST_HOST = "localhost:3000";
const SESSION_TTL_MS = 3600 * 1000;
const QR_PNG_WIDTH = 512;
const QR_PNG_MARGIN = 4;
const BLANK_PNG_SIZE = 256;
const SAMPLE_DYNAMIC_AMOUNT = 45000;
const EXISTING_TAG_54_AMOUNT = 15000;
const ROUND_TRIP_AMOUNT = 27500;
const MERCHANT_ACCOUNT_SUB_TLV =
  "0014ID.LINKAJA.WWW011893600911002123456702150000000000000010303UMI";
const PRIMARY_MERCHANT_NAME = "WARUNG KOPI MAJU";
const PRIMARY_MERCHANT_CITY = "JAKARTA SELATAN";
const MANUAL_MERCHANT_NAME = "TOKO MANUAL JAYA";
const MANUAL_MERCHANT_CITY = "KOTA YOGYAKARTA";

const runId = uuidv7();
const trackedTenantIds = new Set<string>();
const trackedEmails = new Set<string>();
const tempDirs: string[] = [];

function formatTlv(tag: string, value: string): string {
  return `${tag}${String(value.length).padStart(2, "0")}${value}`;
}

interface BuildTestQrisOptions {
  initiationMethod?: "11" | "12";
  currencyCode?: string;
  countryCode?: string;
  amount?: string;
  merchantName?: string;
  merchantCity?: string;
  extraTags?: Array<{ tag: string; value: string }>;
}

function buildTestQrisPayload(options: BuildTestQrisOptions = {}): string {
  const {
    initiationMethod = "11",
    currencyCode = "360",
    countryCode = "ID",
    amount,
    merchantName = PRIMARY_MERCHANT_NAME,
    merchantCity = PRIMARY_MERCHANT_CITY,
    extraTags = [],
  } = options;

  const parts = [
    formatTlv("00", "01"),
    formatTlv("01", initiationMethod),
    formatTlv("26", MERCHANT_ACCOUNT_SUB_TLV),
    formatTlv("52", "5411"),
    formatTlv("53", currencyCode),
  ];

  if (amount !== undefined) {
    parts.push(formatTlv("54", amount));
  }

  parts.push(formatTlv("58", countryCode));
  parts.push(formatTlv("59", merchantName));
  parts.push(formatTlv("60", merchantCity));

  for (const extra of extraTags) {
    parts.push(formatTlv(extra.tag, extra.value));
  }

  const body = `${parts.join("")}6304`;
  return `${body}${computeCrc16CcittFalse(body)}`;
}

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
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

async function createQrPng(text: string): Promise<Buffer> {
  return QRCode.toBuffer(text, {
    type: "png",
    width: QR_PNG_WIDTH,
    margin: QR_PNG_MARGIN,
  });
}

async function createBlankWhitePng(size = BLANK_PNG_SIZE): Promise<Buffer> {
  return sharp({
    create: {
      width: size,
      height: size,
      channels: 4,
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

function makeTestEmail(label: string): string {
  const email = `m6-dynqris-${runId}-${label}@example.test`.toLowerCase();
  trackedEmails.add(email);
  return email;
}

function toTenantContext(auth: AuthResult): TenantContext {
  return {
    tenantId: auth.user.tenantId,
    userId: auth.user.id,
    role: auth.user.role,
  };
}

async function registerTrackedTenant(label: string): Promise<{
  auth: AuthResult;
  ctx: TenantContext;
  email: string;
}> {
  const email = makeTestEmail(label);
  const auth = await registerOwnerAndTenant({
    businessName: `Toko QRIS ${label}`,
    businessType: "retail",
    timezone: "Asia/Jakarta",
    ownerName: `Owner QRIS ${label}`,
    email,
    password: "Password123!",
  });
  trackedTenantIds.add(auth.tenant.id);
  return { auth, ctx: toTenantContext(auth), email };
}

async function createSessionToken(ctx: TenantContext): Promise<string> {
  const jti = uuidv7();
  await db.insert(userSessions).values({
    id: jti,
    tenantId: ctx.tenantId,
    userId: ctx.userId,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    revokedAt: null,
  });
  return signSessionToken({
    userId: ctx.userId,
    tenantId: ctx.tenantId,
    role: ctx.role,
    jti,
  });
}

function makeSameOriginHeaders(sessionToken: string): Record<string, string> {
  return {
    host: TEST_HOST,
    origin: TEST_ORIGIN,
    "sec-fetch-site": "same-origin",
    cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
  };
}

function makeMultipartQrisRequest(
  pngBuffer: Buffer,
  filename: string,
  sessionToken: string,
): NextRequest {
  const formData = new FormData();
  formData.append(
    "file",
    new File([new Uint8Array(pngBuffer)], filename, { type: "image/png" }),
  );
  return new NextRequest(`${TEST_ORIGIN}/api/tenant/qris`, {
    method: "POST",
    headers: makeSameOriginHeaders(sessionToken),
    body: formData,
  });
}

function makeSameOriginJsonRequest(
  url: string,
  method: "PATCH",
  body: Record<string, unknown>,
  sessionToken: string,
): NextRequest {
  return new NextRequest(url, {
    method,
    headers: {
      "content-type": "application/json",
      ...makeSameOriginHeaders(sessionToken),
    },
    body: JSON.stringify(body),
  });
}

function makeSameOriginDeleteRequest(sessionToken: string): NextRequest {
  return new NextRequest(`${TEST_ORIGIN}/api/tenant/qris`, {
    method: "DELETE",
    headers: makeSameOriginHeaders(sessionToken),
  });
}

async function readTenantQrisRow(tenantId: string): Promise<{
  qrisImageUrl: string | null;
  qrisPayload: string | null;
} | undefined> {
  const [row] = await db
    .select({
      qrisImageUrl: tenants.qrisImageUrl,
      qrisPayload: tenants.qrisPayload,
    })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
  return row;
}

beforeEach(() => {
  process.env.STORAGE_DRIVER = "local";
  process.env.APP_ORIGIN = TEST_ORIGIN;
  process.env.STORAGE_LOCAL_DIR = createTempDir("pos-dynamic-qris-root-");
  process.env.TENANT_QRIS_DIR = createTempDir("pos-dynamic-qris-");
  cookieState.sessionToken = undefined;
});

afterEach(() => {
  cookieState.sessionToken = undefined;
  restoreManagedEnv();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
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
        .delete(userSessions)
        .where(inArray(userSessions.tenantId, tenantIdList));
      await db
        .delete(userOutlets)
        .where(inArray(userOutlets.tenantId, tenantIdList));
      await db
        .delete(paymentMethods)
        .where(inArray(paymentMethods.tenantId, tenantIdList));
      await db.delete(units).where(inArray(units.tenantId, tenantIdList));
      await db.delete(users).where(inArray(users.tenantId, tenantIdList));
      await db.delete(outlets).where(inArray(outlets.tenantId, tenantIdList));
      await db.delete(tenants).where(inArray(tenants.id, tenantIdList));
    }

    if (emailList.length > 0) {
      await db
        .delete(loginAttempts)
        .where(inArray(loginAttempts.email, emailList));
    }
  } finally {
    await pool.end();
  }
});

describe("EMVCo pure engine (src/lib/qris/emvco.ts)", () => {
  it("matches the standard CRC-16/CCITT-FALSE check vector", () => {
    expect(computeCrc16CcittFalse("123456789")).toBe("29B1");
  });

  it("validates a static Indonesian QRIS payload and preserves inner spaces", () => {
    const staticPayload = buildTestQrisPayload();
    const result = validateQrisPayload(`  ${staticPayload}  `);

    expect(result.valid).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.info).toEqual({
      merchantName: PRIMARY_MERCHANT_NAME,
      merchantCity: PRIMARY_MERCHANT_CITY,
      currencyCode: "360",
      countryCode: "ID",
      initiationMethod: "static",
      originalAmount: null,
    });
  });

  it("rejects wrong CRC, non-ID country, non-360 currency, truncated TLV, trailing garbage, and oversized payloads", () => {
    const valid = buildTestQrisPayload();
    const wrongCrc = `${valid.slice(0, -4)}${valid.endsWith("0000") ? "FFFF" : "0000"}`;
    expect(validateQrisPayload(wrongCrc).valid).toBe(false);

    const nonIdCountry = buildTestQrisPayload({ countryCode: "SG" });
    expect(validateQrisPayload(nonIdCountry).valid).toBe(false);

    const nonIdrCurrency = buildTestQrisPayload({ currencyCode: "840" });
    expect(validateQrisPayload(nonIdrCurrency).valid).toBe(false);

    // Tag 62 tertulis panjang 15 tetapi nilai aktual hanya 3 karakter.
    const truncatedBody = `${valid.slice(0, -8)}6215ABC6304`;
    const truncated = `${truncatedBody}${computeCrc16CcittFalse(truncatedBody)}`;
    expect(validateQrisPayload(truncated).valid).toBe(false);

    const trailingGarbage = `${valid}XYZ`;
    expect(validateQrisPayload(trailingGarbage).valid).toBe(false);

    const paddedExtraValue = "A".repeat(99);
    const extraTags: Array<{ tag: string; value: string }> = [];
    for (let i = 0; i < 12; i++) {
      extraTags.push({
        tag: String(80 + i),
        value: paddedExtraValue,
      });
    }
    const oversized = buildTestQrisPayload({ extraTags });
    expect(oversized.length).toBeGreaterThan(MAX_QRIS_PAYLOAD_LENGTH);
    expect(validateQrisPayload(oversized).valid).toBe(false);
  });

  it("builds a dynamic QRIS payload with tag 01=12, exact tag 54, and valid recomputed CRC-16", () => {
    const staticPayload = buildTestQrisPayload();
    const dynamicPayload = buildDynamicQrisPayload(
      staticPayload,
      SAMPLE_DYNAMIC_AMOUNT,
    );

    const validation = validateQrisPayload(dynamicPayload);
    expect(validation.valid).toBe(true);
    expect(validation.info).toEqual({
      merchantName: PRIMARY_MERCHANT_NAME,
      merchantCity: PRIMARY_MERCHANT_CITY,
      currencyCode: "360",
      countryCode: "ID",
      initiationMethod: "dynamic",
      originalAmount: SAMPLE_DYNAMIC_AMOUNT,
    });

    const tags = parseEmvcoTlv(dynamicPayload);
    expect(tags.find((entry) => entry.tag === "01")?.value).toBe("12");
    expect(tags.filter((entry) => entry.tag === "54")).toEqual([
      { tag: "54", value: String(SAMPLE_DYNAMIC_AMOUNT) },
    ]);
  });

  it("replaces an existing tag 54 instead of duplicating it", () => {
    const existingAmountPayload = buildTestQrisPayload({
      initiationMethod: "12",
      amount: String(EXISTING_TAG_54_AMOUNT),
    });

    const rebuilt = buildDynamicQrisPayload(
      existingAmountPayload,
      SAMPLE_DYNAMIC_AMOUNT,
    );
    const validation = validateQrisPayload(rebuilt);
    expect(validation.valid).toBe(true);
    expect(validation.info?.originalAmount).toBe(SAMPLE_DYNAMIC_AMOUNT);

    const amountTags = parseEmvcoTlv(rebuilt).filter(
      (entry) => entry.tag === "54",
    );
    expect(amountTags).toEqual([
      { tag: "54", value: String(SAMPLE_DYNAMIC_AMOUNT) },
    ]);
  });

  it("rejects zero, negative, and float amounts in buildDynamicQrisPayload", () => {
    const staticPayload = buildTestQrisPayload();

    expect(() => buildDynamicQrisPayload(staticPayload, 0)).toThrow();
    expect(() => buildDynamicQrisPayload(staticPayload, -1000)).toThrow();
    expect(() => buildDynamicQrisPayload(staticPayload, 12500.5)).toThrow();
    expect(() => buildDynamicQrisPayload(staticPayload, Number.NaN)).toThrow();
    expect(() =>
      buildDynamicQrisPayload(staticPayload, Number.POSITIVE_INFINITY),
    ).toThrow();
  });

  it("returns null from extractQrisMerchantInfo on invalid input without throwing", () => {
    const valid = buildTestQrisPayload();
    const invalidCrc = `${valid.slice(0, -4)}${valid.endsWith("0000") ? "FFFF" : "0000"}`;

    expect(extractQrisMerchantInfo(null)).toBeNull();
    expect(extractQrisMerchantInfo(undefined)).toBeNull();
    expect(extractQrisMerchantInfo("")).toBeNull();
    expect(extractQrisMerchantInfo("not-a-qris-payload")).toBeNull();
    expect(extractQrisMerchantInfo(invalidCrc)).toBeNull();
    expect(extractQrisMerchantInfo(valid)?.merchantName).toBe(
      PRIMARY_MERCHANT_NAME,
    );
  });
});

describe("QRIS image decoder (src/lib/qris/decode-image.ts)", () => {
  it("decodes a valid EMVCo QR PNG generated via QRCode.toBuffer", async () => {
    const payload = buildTestQrisPayload();
    const pngBuffer = await createQrPng(payload);

    const result = await decodeQrisFromImageBuffer(pngBuffer);
    expect(result).toEqual({
      status: "decoded",
      payload,
      info: {
        merchantName: PRIMARY_MERCHANT_NAME,
        merchantCity: PRIMARY_MERCHANT_CITY,
        currencyCode: "360",
        countryCode: "ID",
        initiationMethod: "static",
        originalAmount: null,
      },
    });
  });

  it("returns invalid_emvco for a non-EMVCo URL QR PNG", async () => {
    const urlPng = await createQrPng("https://example.com");

    const result = await decodeQrisFromImageBuffer(urlPng);
    expect(result.status).toBe("invalid_emvco");
    if (result.status === "invalid_emvco") {
      expect(result.rawPayload).toBe("https://example.com");
      expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("returns unreadable for blank PNG, malformed bytes, and empty buffer", async () => {
    const blankPng = await createBlankWhitePng();

    expect(await decodeQrisFromImageBuffer(blankPng)).toEqual({
      status: "unreadable",
    });
    expect(
      await decodeQrisFromImageBuffer(Buffer.from("not-a-valid-image-bytes")),
    ).toEqual({
      status: "unreadable",
    });
    expect(await decodeQrisFromImageBuffer(Buffer.alloc(0))).toEqual({
      status: "unreadable",
    });
  });
});

describe("Dynamic QRIS API and MySQL integration", () => {
  it("uploads valid EMVCo QR, clears payload on unreadable replace, validates manual PATCH + audit log, deletes cleanly, and round-trips dynamic payload", async () => {
    const { ctx } = await registerTrackedTenant("lifecycle");
    const ownerToken = await createSessionToken(ctx);
    cookieState.sessionToken = ownerToken;

    const validStaticPayload = buildTestQrisPayload();
    const validQrPng = await createQrPng(validStaticPayload);

    // 1. Upload valid EMVCo QR PNG.
    const uploadRes = await postTenantQrisRoute(
      makeMultipartQrisRequest(validQrPng, "qris-valid.png", ownerToken),
    );
    expect(uploadRes.status).toBe(200);
    const uploadBody = (await uploadRes.json()) as {
      qrisImageUrl: string;
      qrisDecodeStatus: string;
      qrisDecodeError: string | null;
      qrisMerchant: {
        merchantName: string | null;
        merchantCity: string | null;
        currencyCode: string | null;
        countryCode: string | null;
        initiationMethod: "static" | "dynamic" | null;
        originalAmount: number | null;
      } | null;
      settings: {
        qrisImageUrl: string | null;
        qrisPayload: string | null;
      };
    };

    expect(uploadBody.qrisImageUrl).toMatch(/^\/api\/tenant\/qris\?v=\d+$/);
    expect(uploadBody.qrisDecodeStatus).toBe("decoded");
    expect(uploadBody.qrisDecodeError).toBeNull();
    expect(uploadBody.qrisMerchant).toEqual({
      merchantName: PRIMARY_MERCHANT_NAME,
      merchantCity: PRIMARY_MERCHANT_CITY,
      currencyCode: "360",
      countryCode: "ID",
      initiationMethod: "static",
      originalAmount: null,
    });
    expect(uploadBody.settings.qrisImageUrl).toBe(uploadBody.qrisImageUrl);
    expect(uploadBody.settings.qrisPayload).toBe(validStaticPayload);

    const persistedAfterUpload = await readTenantQrisRow(ctx.tenantId);
    expect(persistedAfterUpload?.qrisImageUrl).toBe(uploadBody.qrisImageUrl);
    expect(persistedAfterUpload?.qrisPayload).toBe(validStaticPayload);
    expect(await readTenantQris(ctx.tenantId)).not.toBeNull();

    // Round-trip check using payload persisted in MySQL.
    const dynamicFromDb = buildDynamicQrisPayload(
      persistedAfterUpload?.qrisPayload ?? "",
      ROUND_TRIP_AMOUNT,
    );
    const roundTripValidation = validateQrisPayload(dynamicFromDb);
    expect(roundTripValidation.valid).toBe(true);
    expect(roundTripValidation.info).toEqual({
      merchantName: PRIMARY_MERCHANT_NAME,
      merchantCity: PRIMARY_MERCHANT_CITY,
      currencyCode: "360",
      countryCode: "ID",
      initiationMethod: "dynamic",
      originalAmount: ROUND_TRIP_AMOUNT,
    });

    // 2. Replace with unreadable blank PNG: image updates, qrisPayload clears to null.
    const blankPng = await createBlankWhitePng();
    const replaceRes = await postTenantQrisRoute(
      makeMultipartQrisRequest(blankPng, "qris-blank.png", ownerToken),
    );
    expect(replaceRes.status).toBe(200);
    const replaceBody = (await replaceRes.json()) as {
      qrisImageUrl: string;
      qrisDecodeStatus: string;
      qrisDecodeError: string | null;
      qrisMerchant: unknown;
      settings: {
        qrisImageUrl: string | null;
        qrisPayload: string | null;
      };
    };

    expect(replaceBody.qrisDecodeStatus).toBe("unreadable");
    expect(replaceBody.qrisDecodeError).toBeNull();
    expect(replaceBody.qrisMerchant).toBeNull();
    expect(replaceBody.qrisImageUrl).toMatch(/^\/api\/tenant\/qris\?v=\d+$/);
    expect(replaceBody.settings.qrisPayload).toBeNull();

    const persistedAfterReplace = await readTenantQrisRow(ctx.tenantId);
    expect(persistedAfterReplace?.qrisImageUrl).toBe(replaceBody.qrisImageUrl);
    expect(persistedAfterReplace?.qrisPayload).toBeNull();

    // 3. Manual valid qrisPayload via schema and PATCH /api/tenant/settings persists + logs audit.
    const manualPayload = buildTestQrisPayload({
      merchantName: MANUAL_MERCHANT_NAME,
      merchantCity: MANUAL_MERCHANT_CITY,
    });
    const parsedManual = updateTenantSettingsSchema.safeParse({
      qrisPayload: manualPayload,
    });
    expect(parsedManual.success).toBe(true);

    const patchRes = await patchTenantSettingsRoute(
      makeSameOriginJsonRequest(
        `${TEST_ORIGIN}/api/tenant/settings`,
        "PATCH",
        { qrisPayload: manualPayload },
        ownerToken,
      ),
    );
    expect(patchRes.status).toBe(200);
    const patchBody = (await patchRes.json()) as {
      settings: { qrisPayload: string | null };
    };
    expect(patchBody.settings.qrisPayload).toBe(manualPayload);

    const persistedAfterPatch = await readTenantQrisRow(ctx.tenantId);
    expect(persistedAfterPatch?.qrisPayload).toBe(manualPayload);

    const auditRows = await db
      .select({
        action: auditLogs.action,
        entityType: auditLogs.entityType,
        beforeValue: auditLogs.beforeValue,
        afterValue: auditLogs.afterValue,
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, ctx.tenantId),
          eq(auditLogs.action, "settings_updated"),
        ),
      )
      .orderBy(desc(auditLogs.id));

    const manualAudit = auditRows.find(
      (row) => row.afterValue?.qrisPayload === manualPayload,
    );
    expect(manualAudit).toBeDefined();
    expect(manualAudit?.entityType).toBe("tenant");
    expect(manualAudit?.beforeValue?.qrisPayload).toBeNull();

    // Invalid CRC must fail schema validation and return HTTP 400 without overwriting DB.
    const invalidManualPayload = `${manualPayload.slice(0, -4)}${
      manualPayload.endsWith("0000") ? "FFFF" : "0000"
    }`;
    expect(
      updateTenantSettingsSchema.safeParse({
        qrisPayload: invalidManualPayload,
      }).success,
    ).toBe(false);

    const invalidPatchRes = await patchTenantSettingsRoute(
      makeSameOriginJsonRequest(
        `${TEST_ORIGIN}/api/tenant/settings`,
        "PATCH",
        { qrisPayload: invalidManualPayload },
        ownerToken,
      ),
    );
    expect(invalidPatchRes.status).toBe(400);

    const persistedAfterInvalidPatch = await readTenantQrisRow(ctx.tenantId);
    expect(persistedAfterInvalidPatch?.qrisPayload).toBe(manualPayload);

    // 4. DELETE /api/tenant/qris clears BOTH qrisImageUrl and qrisPayload to null and deletes file.
    const deleteRes = await deleteTenantQrisRoute(
      makeSameOriginDeleteRequest(ownerToken),
    );
    expect(deleteRes.status).toBe(200);
    expect(await deleteRes.json()).toEqual({
      qrisImageUrl: null,
      qrisPayload: null,
    });

    const persistedAfterDelete = await readTenantQrisRow(ctx.tenantId);
    expect(persistedAfterDelete).toEqual({
      qrisImageUrl: null,
      qrisPayload: null,
    });
    expect(await readTenantQris(ctx.tenantId)).toBeNull();
  });
});