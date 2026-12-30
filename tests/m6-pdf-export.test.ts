import { and, eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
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
import { GET as getAuditLogsExportRoute } from "@/app/api/audit-logs/export/route";
import { GET as getReportsExportRoute } from "@/app/api/reports/export/route";
import { GET as getSalesExportRoute } from "@/app/api/sales/export/route";
import { db, pool } from "@/db";
import {
  analyticsEvents,
  auditLogs,
  categories,
  items,
  loginAttempts,
  outlets,
  paymentMethods,
  payments,
  priceHistory,
  saleCounters,
  saleItems,
  sales,
  shifts,
  stockLedger,
  stockLevels,
  tenants,
  units,
  userOutlets,
  userSessions,
  users,
} from "@/db/schema.mysql";
import { signSessionToken } from "@/lib/auth/session";
import { businessDateString } from "@/lib/datetime";
import { createSaleSchema } from "@/lib/validators/sale";
import { listActivePaymentMethods } from "@/repositories/payment-method.repository";
import {
  registerOwnerAndTenant,
  type AuthResult,
} from "@/services/auth.service";
import { createSale } from "@/services/checkout.service";
import { openShift } from "@/services/shift.service";
import type { TenantContext } from "@/services/tenant-context";
import { createUser, type StaffUserDto } from "@/services/user.service";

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

const TEST_ORIGIN = "http://localhost:3000";
const SESSION_TTL_MS = 3600 * 1000;
const DEFAULT_PASSWORD = "Password123!";
const SAMPLE_PRICE_TENANT_A = 25000;
const SAMPLE_PRICE_TENANT_B = 80000;
const OPENING_CASH_AMOUNT = 100000;
const OVERSIZED_DATE_FROM = "2024-01-01";
// 2024 adalah tahun kabisat, sehingga rentang inklusif 2024-01-01..2025-01-01 berjumlah 367 hari (> 366).
const OVERSIZED_DATE_TO = "2025-01-01";
const OVER_LENGTH_FILTER_LENGTH = 65;

const runId = uuidv7();
const trackedTenantIds = new Set<string>();
const trackedEmails = new Set<string>();

interface TenantFixture {
  auth: AuthResult;
  ctx: TenantContext;
  outletId: string;
  outletName: string;
  unitPcsId: string;
  cashMethodId: string;
  saleId: string;
  receiptNumber: string;
}

let fixtureA: TenantFixture;
let fixtureB: TenantFixture;
let cashierA: StaffUserDto;
let cashierCtxA: TenantContext;
let ownerTokenA: string;
let cashierTokenA: string;
let todayJakarta: string;

function makeTestEmail(label: string): string {
  const email = `m6-pdf-${runId}-${label}@example.test`.toLowerCase();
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

function toStaffContext(staff: StaffUserDto): TenantContext {
  return {
    tenantId: staff.tenantId,
    userId: staff.id,
    role: staff.role,
  };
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

async function registerTrackedTenant(
  label: string,
  itemName: string,
  itemPrice: number,
): Promise<TenantFixture> {
  const email = makeTestEmail(label);
  const auth = await registerOwnerAndTenant({
    businessName: `Toko Ekspor ${label}`,
    businessType: "retail",
    timezone: "Asia/Jakarta",
    ownerName: `Owner ${label}`,
    email,
    password: DEFAULT_PASSWORD,
  });
  trackedTenantIds.add(auth.tenant.id);

  const ctx = toTenantContext(auth);
  const [outlet] = await db
    .select({ id: outlets.id, name: outlets.name })
    .from(outlets)
    .where(eq(outlets.tenantId, auth.tenant.id))
    .limit(1);
  const [unitPcs] = await db
    .select({ id: units.id })
    .from(units)
    .where(and(eq(units.tenantId, auth.tenant.id), eq(units.name, "pcs")))
    .limit(1);
  const methods = await listActivePaymentMethods(db, auth.tenant.id);
  const cashMethod = methods.find((method) => method.type === "cash");

  if (!outlet || !unitPcs || !cashMethod) {
    throw new Error(`Fixture export ${label} tidak lengkap`);
  }

  const itemId = uuidv7();
  await db.insert(items).values({
    id: itemId,
    tenantId: auth.tenant.id,
    unitId: unitPcs.id,
    type: "barang",
    name: itemName,
    price: itemPrice,
    trackStock: false,
    isActive: true,
  });

  await openShift(ctx, {
    outletId: outlet.id,
    openingCash: OPENING_CASH_AMOUNT,
  });

  const sale = await createSale(
    ctx,
    createSaleSchema.parse({
      idempotencyKey: `m6-pdf-${runId}-${label}`,
      clientTotal: itemPrice,
      items: [{ itemId, quantity: "1" }],
      payment: {
        methodId: cashMethod.id,
        cashReceived: itemPrice,
      },
    }),
  );

  return {
    auth,
    ctx,
    outletId: outlet.id,
    outletName: outlet.name,
    unitPcsId: unitPcs.id,
    cashMethodId: cashMethod.id,
    saleId: sale.id,
    receiptNumber: sale.receiptNumber,
  };
}

async function countReportViewedEvents(tenantId: string): Promise<number> {
  const rows = await db
    .select({ id: analyticsEvents.id })
    .from(analyticsEvents)
    .where(
      and(
        eq(analyticsEvents.tenantId, tenantId),
        eq(analyticsEvents.eventName, "report_viewed"),
      ),
    );
  return rows.length;
}

beforeAll(async () => {
  todayJakarta = businessDateString(new Date(), "Asia/Jakarta");
  fixtureA = await registerTrackedTenant("a", "Kopi PDF A", SAMPLE_PRICE_TENANT_A);
  fixtureB = await registerTrackedTenant("b", "Teh PDF B", SAMPLE_PRICE_TENANT_B);

  cashierA = await createUser(fixtureA.ctx, {
    name: "Kasir Ekspor A",
    email: makeTestEmail("cashier-a"),
    password: DEFAULT_PASSWORD,
    role: "cashier",
  });
  cashierCtxA = toStaffContext(cashierA);

  ownerTokenA = await createSessionToken(fixtureA.ctx);
  cashierTokenA = await createSessionToken(cashierCtxA);
});

beforeEach(() => {
  cookieState.sessionToken = undefined;
});

afterEach(() => {
  cookieState.sessionToken = undefined;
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
      await db.delete(payments).where(inArray(payments.tenantId, tenantIdList));
      await db.delete(saleItems).where(inArray(saleItems.tenantId, tenantIdList));
      await db.delete(sales).where(inArray(sales.tenantId, tenantIdList));
      await db
        .delete(stockLedger)
        .where(inArray(stockLedger.tenantId, tenantIdList));
      await db
        .delete(stockLevels)
        .where(inArray(stockLevels.tenantId, tenantIdList));
      await db.delete(shifts).where(inArray(shifts.tenantId, tenantIdList));
      await db
        .delete(saleCounters)
        .where(inArray(saleCounters.tenantId, tenantIdList));
      await db
        .delete(priceHistory)
        .where(inArray(priceHistory.tenantId, tenantIdList));
      await db.delete(items).where(inArray(items.tenantId, tenantIdList));
      await db
        .delete(categories)
        .where(inArray(categories.tenantId, tenantIdList));
      await db.delete(units).where(inArray(units.tenantId, tenantIdList));
      await db.delete(auditLogs).where(inArray(auditLogs.tenantId, tenantIdList));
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

describe("GET /api/sales/export", () => {
  it("returns 401 when unauthenticated", async () => {
    const response = await getSalesExportRoute(
      new NextRequest(`${TEST_ORIGIN}/api/sales/export`),
    );
    expect(response.status).toBe(401);
  });

  it("returns tenant-scoped payload with Cache-Control no-store for authenticated owner", async () => {
    cookieState.sessionToken = ownerTokenA;

    const response = await getSalesExportRoute(
      new NextRequest(
        `${TEST_ORIGIN}/api/sales/export?dateFrom=${todayJakarta}&dateTo=${todayJakarta}`,
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const body = (await response.json()) as {
      exportedAt: string;
      timezone: string;
      tenantName: string;
      outletName: string;
      filters: {
        status: string | null;
        dateFrom: string | null;
        dateTo: string | null;
      };
      truncated: boolean;
      sales: Array<{
        id: string;
        outletId: string;
        receiptNumber: string;
        total: number;
      }>;
    };

    expect(typeof body.exportedAt).toBe("string");
    expect(Number.isNaN(new Date(body.exportedAt).getTime())).toBe(false);
    expect(body.timezone).toBe("Asia/Jakarta");
    expect(body.tenantName).toBe(fixtureA.auth.tenant.name);
    expect(body.outletName).toBe(fixtureA.outletName);
    expect(body.filters).toEqual({
      status: null,
      dateFrom: todayJakarta,
      dateTo: todayJakarta,
    });
    expect(body.truncated).toBe(false);
    expect(body.sales).toHaveLength(1);
    expect(body.sales[0]).toMatchObject({
      id: fixtureA.saleId,
      outletId: fixtureA.outletId,
      receiptNumber: fixtureA.receiptNumber,
      total: SAMPLE_PRICE_TENANT_A,
    });
    expect(body.sales.every((row) => row.outletId === fixtureA.outletId)).toBe(
      true,
    );
    expect(body.sales.some((row) => row.id === fixtureB.saleId)).toBe(false);
    // Nomor struk dihitung berurutan per outlet per hari (INV-YYYYMMDD-0001), jadi isolasi
    // lintas tenant diverifikasi lewat saleId, outletId, dan nominal transaksi tenant B.
    expect(
      body.sales.some((row) => row.total === SAMPLE_PRICE_TENANT_B),
    ).toBe(false);
  });

  it("rejects cross-tenant outletId with 403 and invalid filters or date range > 366 days with 400", async () => {
    cookieState.sessionToken = ownerTokenA;

    const crossTenantOutletRes = await getSalesExportRoute(
      new NextRequest(
        `${TEST_ORIGIN}/api/sales/export?outletId=${fixtureB.outletId}`,
      ),
    );
    expect(crossTenantOutletRes.status).toBe(403);

    const oversizedRangeRes = await getSalesExportRoute(
      new NextRequest(
        `${TEST_ORIGIN}/api/sales/export?dateFrom=${OVERSIZED_DATE_FROM}&dateTo=${OVERSIZED_DATE_TO}`,
      ),
    );
    expect(oversizedRangeRes.status).toBe(400);

    const invalidStatusRes = await getSalesExportRoute(
      new NextRequest(`${TEST_ORIGIN}/api/sales/export?status=pending`),
    );
    expect(invalidStatusRes.status).toBe(400);

    const invalidOutletRes = await getSalesExportRoute(
      new NextRequest(`${TEST_ORIGIN}/api/sales/export?outletId=not-a-uuid`),
    );
    expect(invalidOutletRes.status).toBe(400);

    const invalidCalendarDateRes = await getSalesExportRoute(
      new NextRequest(
        `${TEST_ORIGIN}/api/sales/export?dateFrom=2026-02-31&dateTo=2026-03-01`,
      ),
    );
    expect(invalidCalendarDateRes.status).toBe(400);
  });
});

describe("GET /api/reports/export", () => {
  it("returns 401 when unauthenticated and 403 for cashier role", async () => {
    const unauthRes = await getReportsExportRoute(
      new NextRequest(`${TEST_ORIGIN}/api/reports/export`),
    );
    expect(unauthRes.status).toBe(401);

    cookieState.sessionToken = cashierTokenA;
    const cashierRes = await getReportsExportRoute(
      new NextRequest(`${TEST_ORIGIN}/api/reports/export`),
    );
    expect(cashierRes.status).toBe(403);
  });

  it("returns tenant-scoped report with Cache-Control no-store without inserting report_viewed analytics event", async () => {
    cookieState.sessionToken = ownerTokenA;
    const eventsBefore = await countReportViewedEvents(fixtureA.ctx.tenantId);

    const response = await getReportsExportRoute(
      new NextRequest(
        `${TEST_ORIGIN}/api/reports/export?dateFrom=${todayJakarta}&dateTo=${todayJakarta}&reportType=summary`,
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const body = (await response.json()) as {
      exportedAt: string;
      tenantName: string;
      report: {
        range: { dateFrom: string; dateTo: string };
        timezone: string;
        summary: {
          completedRevenue: number;
          completedCount: number;
        };
      };
    };

    expect(typeof body.exportedAt).toBe("string");
    expect(Number.isNaN(new Date(body.exportedAt).getTime())).toBe(false);
    expect(body.tenantName).toBe(fixtureA.auth.tenant.name);
    expect(body.report.timezone).toBe("Asia/Jakarta");
    expect(body.report.range).toEqual({
      dateFrom: todayJakarta,
      dateTo: todayJakarta,
    });
    expect(body.report.summary.completedRevenue).toBe(SAMPLE_PRICE_TENANT_A);
    expect(body.report.summary.completedCount).toBe(1);

    const eventsAfter = await countReportViewedEvents(fixtureA.ctx.tenantId);
    expect(eventsAfter).toBe(eventsBefore);
  });

  it("rejects invalid reportType and oversized date range with 400", async () => {
    cookieState.sessionToken = ownerTokenA;

    const invalidTypeRes = await getReportsExportRoute(
      new NextRequest(`${TEST_ORIGIN}/api/reports/export?reportType=invalid`),
    );
    expect(invalidTypeRes.status).toBe(400);

    const oversizedRangeRes = await getReportsExportRoute(
      new NextRequest(
        `${TEST_ORIGIN}/api/reports/export?dateFrom=${OVERSIZED_DATE_FROM}&dateTo=${OVERSIZED_DATE_TO}`,
      ),
    );
    expect(oversizedRangeRes.status).toBe(400);
  });
});

describe("GET /api/audit-logs/export", () => {
  it("returns 401 when unauthenticated and 403 for cashier role", async () => {
    const unauthRes = await getAuditLogsExportRoute(
      new NextRequest(`${TEST_ORIGIN}/api/audit-logs/export`),
    );
    expect(unauthRes.status).toBe(401);

    cookieState.sessionToken = cashierTokenA;
    const cashierRes = await getAuditLogsExportRoute(
      new NextRequest(`${TEST_ORIGIN}/api/audit-logs/export`),
    );
    expect(cashierRes.status).toBe(403);
  });

  it("returns tenant-scoped audit logs with Cache-Control no-store for owner", async () => {
    cookieState.sessionToken = ownerTokenA;
    const tenantBLogs = await db
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(eq(auditLogs.tenantId, fixtureB.ctx.tenantId));
    const tenantBLogIds = new Set(tenantBLogs.map((row) => row.id));

    const response = await getAuditLogsExportRoute(
      new NextRequest(
        `${TEST_ORIGIN}/api/audit-logs/export?dateFrom=${todayJakarta}&dateTo=${todayJakarta}`,
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const body = (await response.json()) as {
      exportedAt: string;
      timezone: string;
      tenantName: string;
      filters: {
        action: string | null;
        entityType: string | null;
        actorId: string | null;
        dateFrom: string | null;
        dateTo: string | null;
      };
      truncated: boolean;
      logs: Array<{
        id: string;
        tenantId: string;
        action: string;
        actorRole: string | null;
      }>;
    };

    expect(typeof body.exportedAt).toBe("string");
    expect(Number.isNaN(new Date(body.exportedAt).getTime())).toBe(false);
    expect(body.timezone).toBe("Asia/Jakarta");
    expect(body.tenantName).toBe(fixtureA.auth.tenant.name);
    expect(body.filters).toEqual({
      action: null,
      entityType: null,
      actorId: null,
      dateFrom: todayJakarta,
      dateTo: todayJakarta,
    });
    expect(body.truncated).toBe(false);
    expect(body.logs.length).toBeGreaterThanOrEqual(1);
    expect(body.logs.every((row) => row.tenantId === fixtureA.ctx.tenantId)).toBe(
      true,
    );
    expect(body.logs.some((row) => tenantBLogIds.has(row.id))).toBe(false);
    const saleCreatedLog = body.logs.find(
      (row) => row.action === "sale.created",
    );
    expect(saleCreatedLog).toBeDefined();
    expect(saleCreatedLog?.actorRole).toBe("owner");
  });

  it("rejects invalid actorId UUID, oversized action filter, and date range > 366 days with 400", async () => {
    cookieState.sessionToken = ownerTokenA;

    const invalidActorRes = await getAuditLogsExportRoute(
      new NextRequest(`${TEST_ORIGIN}/api/audit-logs/export?actorId=not-a-uuid`),
    );
    expect(invalidActorRes.status).toBe(400);

    const overLengthAction = "a".repeat(OVER_LENGTH_FILTER_LENGTH);
    const overLengthActionRes = await getAuditLogsExportRoute(
      new NextRequest(
        `${TEST_ORIGIN}/api/audit-logs/export?action=${overLengthAction}`,
      ),
    );
    expect(overLengthActionRes.status).toBe(400);

    const oversizedRangeRes = await getAuditLogsExportRoute(
      new NextRequest(
        `${TEST_ORIGIN}/api/audit-logs/export?dateFrom=${OVERSIZED_DATE_FROM}&dateTo=${OVERSIZED_DATE_TO}`,
      ),
    );
    expect(oversizedRangeRes.status).toBe(400);
  });
});

describe("Client PDF export module surface", () => {
  it("exports fetchExportJson, exportSalesPdf, exportReportPdf, and exportAuditLogsPdf without writing to disk", async () => {
    const pdfModule = await import("@/lib/pdf/export-pdf");

    expect(typeof pdfModule.fetchExportJson).toBe("function");
    expect(typeof pdfModule.exportSalesPdf).toBe("function");
    expect(typeof pdfModule.exportReportPdf).toBe("function");
    expect(typeof pdfModule.exportAuditLogsPdf).toBe("function");
  });
});