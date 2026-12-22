import { and, eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { v7 as uuidv7 } from "uuid";
import { afterAll, describe, expect, it, vi } from "vitest";
import { GET as getAuditLogsRoute } from "@/app/api/audit-logs/route";
import { GET as getReportsRoute } from "@/app/api/reports/route";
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
  type TenantTimezone,
} from "@/db/schema.mysql";
import { ForbiddenError, ValidationError } from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import { signSessionToken } from "@/lib/auth/session";
import {
  businessDateString,
  listBusinessDatesInRange,
  parseBusinessDateRangeToUtc,
} from "@/lib/datetime";
import { createSaleSchema } from "@/lib/validators/sale";
import { updateTenantSettingsSchema } from "@/lib/validators/auth";
import { listActivePaymentMethods } from "@/repositories/payment-method.repository";
import { MAX_REPORT_GROUP_ROWS } from "@/repositories/report.repository";
import {
  listAuditLogs,
  MAX_AUDIT_LOGS_PAGE,
  redactSensitiveAuditFields,
} from "@/services/audit.service";
import { registerOwnerAndTenant, type AuthResult } from "@/services/auth.service";
import { createSale } from "@/services/checkout.service";
import {
  ALLOWED_REPORT_TYPES,
  assertValidReportType,
  getBusinessReport,
  getTodaySalesSummary,
} from "@/services/report.service";
import { closeShift, openShift } from "@/services/shift.service";
import type { TenantContext } from "@/services/tenant-context";
import { getOnboardingStatus, updateTenantSettings } from "@/services/tenant.service";
import { createUser } from "@/services/user.service";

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

const runId = uuidv7();
const trackedEmails = new Set<string>();
const trackedTenantIds = new Set<string>();

function makeTestEmail(label: string): string {
  const email = `m5-test-${runId}-${label}@example.test`.toLowerCase();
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

async function createSessionToken(ctx: TenantContext): Promise<string> {
  const jti = uuidv7();
  await db.insert(userSessions).values({
    id: jti,
    tenantId: ctx.tenantId,
    userId: ctx.userId,
    expiresAt: new Date(Date.now() + 3600 * 1000),
    revokedAt: null,
  });
  return signSessionToken({
    userId: ctx.userId,
    tenantId: ctx.tenantId,
    role: ctx.role,
    jti,
  });
}

async function createTenantFixture(
  label: string,
  timezone: TenantTimezone = "Asia/Jakarta",
) {
  const auth = await registerOwnerAndTenant({
    businessName: `Usaha M5 ${label}`,
    businessType: "fnb",
    timezone,
    ownerName: `Pemilik ${label}`,
    email: makeTestEmail(label),
    password: "Password123!",
  });
  trackedTenantIds.add(auth.tenant.id);

  const ctx = toTenantContext(auth);
  const [outlet] = await db
    .select({ id: outlets.id, name: outlets.name })
    .from(outlets)
    .where(eq(outlets.tenantId, auth.tenant.id))
    .limit(1);
  const [unitPcs] = await db
    .select({ id: units.id, name: units.name })
    .from(units)
    .where(and(eq(units.tenantId, auth.tenant.id), eq(units.name, "pcs")))
    .limit(1);
  const [unitKg] = await db
    .select({ id: units.id, name: units.name })
    .from(units)
    .where(and(eq(units.tenantId, auth.tenant.id), eq(units.name, "kg")))
    .limit(1);
  const methods = await listActivePaymentMethods(db, auth.tenant.id);
  const cash = methods.find((m) => m.type === "cash");
  const qris = methods.find((m) => m.type === "non_cash");

  if (!outlet || !unitPcs || !unitKg || !cash || !qris) {
    throw new Error("Fixture M5 tidak lengkap");
  }

  return {
    auth,
    ctx,
    outletId: outlet.id,
    outletName: outlet.name,
    unitPcsId: unitPcs.id,
    unitKgId: unitKg.id,
    cashMethodId: cash.id,
    qrisMethodId: qris.id,
  };
}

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

describe("M5.1 business timezone datetime helpers", () => {
  it("formats businessDateString accurately across WIB/WITA/WIT midnight boundaries", () => {
    // 2026-12-10 15:30:00 UTC -> WIB 22:30 (10th), WITA 23:30 (10th), WIT 00:30 (11th)
    const utcMoment = new Date("2026-12-10T15:30:00.000Z");
    expect(businessDateString(utcMoment, "Asia/Jakarta")).toBe("2026-12-10");
    expect(businessDateString(utcMoment, "Asia/Makassar")).toBe("2026-12-10");
    expect(businessDateString(utcMoment, "Asia/Jayapura")).toBe("2026-12-11");
  });

  it("converts business date ranges into exact half-open UTC ranges", () => {
    const wib = parseBusinessDateRangeToUtc(
      "2026-12-11",
      "2026-12-12",
      "Asia/Jakarta",
    );
    expect(wib).toEqual({
      dateFrom: "2026-12-11",
      dateTo: "2026-12-12",
      startUtc: new Date("2026-12-10T17:00:00.000Z"),
      endExclusiveUtc: new Date("2026-12-12T17:00:00.000Z"),
    });

    const wita = parseBusinessDateRangeToUtc(
      "2024-02-28",
      "2024-02-29",
      "Asia/Makassar",
    );
    expect(wita.startUtc.toISOString()).toBe("2024-02-27T16:00:00.000Z");
    expect(wita.endExclusiveUtc.toISOString()).toBe("2024-02-29T16:00:00.000Z");

    const wit = parseBusinessDateRangeToUtc(
      "2026-12-31",
      "2026-12-31",
      "Asia/Jayapura",
    );
    expect(wit.startUtc.toISOString()).toBe("2026-12-30T15:00:00.000Z");
    expect(wit.endExclusiveUtc.toISOString()).toBe("2026-12-31T15:00:00.000Z");

    // 366 inclusive days (full leap year) is permitted
    const leapYear = parseBusinessDateRangeToUtc(
      "2024-01-01",
      "2024-12-31",
      "Asia/Jakarta",
    );
    expect(listBusinessDatesInRange(leapYear.dateFrom, leapYear.dateTo)).toHaveLength(
      366,
    );
  });

  it("rejects invalid dates, reversed ranges, invalid timezone, and ranges over 366 days", () => {
    expect(() =>
      parseBusinessDateRangeToUtc("2026-02-30", "2026-03-01", "Asia/Jakarta"),
    ).toThrowError(ValidationError);
    expect(() =>
      parseBusinessDateRangeToUtc("2026-13-01", "2026-13-01", "Asia/Jakarta"),
    ).toThrowError(ValidationError);
    expect(() =>
      parseBusinessDateRangeToUtc("2026/01/01", "2026-01-02", "Asia/Jakarta"),
    ).toThrowError(ValidationError);
    expect(() =>
      parseBusinessDateRangeToUtc("2026-05-10", "2026-05-09", "Asia/Jakarta"),
    ).toThrowError(ValidationError);
    expect(() =>
      parseBusinessDateRangeToUtc("2024-01-01", "2025-01-01", "Asia/Jakarta"),
    ).toThrowError(ValidationError);
    expect(() =>
      parseBusinessDateRangeToUtc(
        "2026-01-01",
        "2026-01-01",
        "UTC" as TenantTimezone,
      ),
    ).toThrowError(ValidationError);
    expect(() =>
      parseBusinessDateRangeToUtc("9999-12-31", "9999-12-31", "Asia/Jakarta"),
    ).toThrowError(ValidationError);
    expect(() =>
      parseBusinessDateRangeToUtc("1000-01-01", "1000-01-01", "Asia/Jakarta"),
    ).toThrowError(ValidationError);
  });

  it("accepts safe MySQL boundary years 1001-01-01 and 9998-12-31 with valid UTC dates", () => {
    const minBoundary = parseBusinessDateRangeToUtc(
      "1001-01-01",
      "1001-01-01",
      "Asia/Jakarta",
    );
    expect(Number.isNaN(minBoundary.startUtc.getTime())).toBe(false);
    expect(Number.isNaN(minBoundary.endExclusiveUtc.getTime())).toBe(false);
    expect(minBoundary.startUtc.toISOString()).toBe("1000-12-31T17:00:00.000Z");

    const maxBoundary = parseBusinessDateRangeToUtc(
      "9998-12-31",
      "9998-12-31",
      "Asia/Jayapura",
    );
    expect(Number.isNaN(maxBoundary.startUtc.getTime())).toBe(false);
    expect(Number.isNaN(maxBoundary.endExclusiveUtc.getTime())).toBe(false);
    expect(maxBoundary.endExclusiveUtc.toISOString()).toBe(
      "9998-12-31T15:00:00.000Z",
    );
  });
});

describe("M5.2 security and performance hardening helpers", () => {
  it("redacts sensitive audit fields recursively while preserving safe values", () => {
    const createdAt = new Date("2026-12-22T03:00:00.000Z");
    const redacted = redactSensitiveAuditFields({
      name: "Budi",
      password: "plain-password",
      passwordHash: "$2b$10$hash",
      PIN: "1234",
      pinHash: "pin-hash",
      secret: "top-secret",
      token: "jwt-token",
      Authorization: "Bearer xyz",
      apiKey: "key-123",
      nested: {
        role: "manager",
        secret: "nested-secret",
        items: [{ token: "arr-token", label: "Aman" }],
      },
      createdAt,
    });

    expect(redacted).toEqual({
      name: "Budi",
      password: "[REDACTED]",
      passwordHash: "[REDACTED]",
      PIN: "[REDACTED]",
      pinHash: "[REDACTED]",
      secret: "[REDACTED]",
      token: "[REDACTED]",
      Authorization: "[REDACTED]",
      apiKey: "[REDACTED]",
      nested: {
        role: "manager",
        secret: "[REDACTED]",
        items: [{ token: "[REDACTED]", label: "Aman" }],
      },
      createdAt,
    });

    expect(redactSensitiveAuditFields(null)).toBeNull();
    expect(redactSensitiveAuditFields(undefined)).toBeNull();

    const circular: Record<string, unknown> = { ok: true, token: "abc" };
    circular.self = circular;
    expect(redactSensitiveAuditFields(circular)).toEqual({
      ok: true,
      token: "[REDACTED]",
      self: "[CIRCULAR]",
    });
  });

  it("enforces reportType allowlist and bounded audit/report constants", async () => {
    expect(ALLOWED_REPORT_TYPES).toEqual([
      "summary",
      "items",
      "categories",
      "shifts",
    ]);
    expect(MAX_AUDIT_LOGS_PAGE).toBe(1000);
    expect(MAX_REPORT_GROUP_ROWS).toBe(500);

    for (const reportType of ALLOWED_REPORT_TYPES) {
      expect(assertValidReportType(reportType)).toBe(reportType);
    }
    expect(assertValidReportType("  ITEMS ")).toBe("items");
    expect(assertValidReportType(undefined)).toBeUndefined();
    expect(assertValidReportType("")).toBeUndefined();

    expect(() => assertValidReportType("item")).toThrowError(ValidationError);
    expect(() => assertValidReportType("custom_report")).toThrowError(
      ValidationError,
    );
    expect(() => assertValidReportType("../secret")).toThrowError(
      ValidationError,
    );

    const ownerCtx: TenantContext = {
      tenantId: uuidv7(),
      userId: uuidv7(),
      role: "owner",
    };
    await expect(listAuditLogs(ownerCtx, { page: 0 })).rejects.toThrowError(
      ValidationError,
    );
    await expect(
      listAuditLogs(ownerCtx, { page: MAX_AUDIT_LOGS_PAGE + 1 }),
    ).rejects.toThrowError(ValidationError);
  });
});

describe("M5.1 RBAC audit:view permission", () => {
  it("grants audit:view exclusively to owner", () => {
    expect(canAccess("owner", "audit:view")).toBe(true);
    expect(canAccess("manager", "audit:view")).toBe(false);
    expect(canAccess("cashier", "audit:view")).toBe(false);
  });
});

describe("M5.1 Reporting, snapshots, analytics, audit viewer, and onboarding status", () => {
  it("aggregates reports accurately under MySQL ONLY_FULL_GROUP_BY, preserves snapshots, excludes voids, and isolates tenants", async () => {
    const fixtureA = await createTenantFixture("report-a", "Asia/Jayapura");
    const fixtureB = await createTenantFixture("report-b", "Asia/Jakarta");

    const managerA = await createUser(fixtureA.ctx, {
      name: "Manajer A",
      email: makeTestEmail("manager-a"),
      password: "Password123!",
      role: "manager",
      outletIds: [fixtureA.outletId],
    });
    const managerCtxA: TenantContext = {
      tenantId: fixtureA.ctx.tenantId,
      userId: managerA.id,
      role: "manager",
    };

    const cashierA = await createUser(fixtureA.ctx, {
      name: "Kasir Baru A",
      email: makeTestEmail("cashier-a"),
      password: "Password123!",
      role: "cashier",
      outletIds: [fixtureA.outletId],
    });
    const cashierCtxA: TenantContext = {
      tenantId: fixtureA.ctx.tenantId,
      userId: cashierA.id,
      role: "cashier",
    };

    // Create category and items (one categorized, one uncategorized)
    const categoryId = uuidv7();
    await db.insert(categories).values({
      id: categoryId,
      tenantId: fixtureA.ctx.tenantId,
      name: "Minuman",
      sortOrder: 1,
    });

    const kopiId = uuidv7();
    const berasId = uuidv7();
    await db.insert(items).values([
      {
        id: kopiId,
        tenantId: fixtureA.ctx.tenantId,
        categoryId,
        unitId: fixtureA.unitPcsId,
        type: "barang",
        name: "Kopi Susu Lama",
        price: 15000,
        trackStock: false,
        isActive: true,
      },
      {
        id: berasId,
        tenantId: fixtureA.ctx.tenantId,
        categoryId: null,
        unitId: fixtureA.unitKgId,
        type: "barang",
        name: "Beras Premium",
        price: 20000,
        trackStock: false,
        isActive: true,
      },
    ]);

    const itemBId = uuidv7();
    await db.insert(items).values({
      id: itemBId,
      tenantId: fixtureB.ctx.tenantId,
      unitId: fixtureB.unitPcsId,
      type: "barang",
      name: "Produk Tenant B",
      price: 99000,
      trackStock: false,
      isActive: true,
    });

    // Open shift for A and B
    const shiftA = await openShift(cashierCtxA, {
      outletId: fixtureA.outletId,
      openingCash: 100000,
    });
    await openShift(fixtureB.ctx, {
      outletId: fixtureB.outletId,
      openingCash: 50000,
    });

    // Cashier A first sale (cash, 2x Kopi Susu = 30,000)
    const sale1 = await createSale(
      cashierCtxA,
      createSaleSchema.parse({
        idempotencyKey: `m5-${runId}-sale1`,
        clientTotal: 30000,
        items: [{ itemId: kopiId, quantity: "2" }],
        payment: { methodId: fixtureA.cashMethodId, cashReceived: 50000 },
      }),
    );

    // Cashier A second sale (non-cash QRIS, 1.5kg Beras = 30,000)
    await createSale(
      cashierCtxA,
      createSaleSchema.parse({
        idempotencyKey: `m5-${runId}-sale2`,
        clientTotal: 30000,
        items: [{ itemId: berasId, quantity: "1.5" }],
        payment: {
          methodId: fixtureA.qrisMethodId,
          referenceNumber: "QR-M5-002",
        },
      }),
    );

    // Owner A sale that will be marked voided to confirm exclusion from totals
    const voidedSale = await createSale(
      fixtureA.ctx,
      createSaleSchema.parse({
        idempotencyKey: `m5-${runId}-voided`,
        clientTotal: 15000,
        items: [{ itemId: kopiId, quantity: "1" }],
        payment: { methodId: fixtureA.cashMethodId, cashReceived: 20000 },
      }),
    );
    await db
      .update(sales)
      .set({ status: "voided", voidReason: "Salah input", voidedAt: new Date() })
      .where(eq(sales.id, voidedSale.id));

    // Tenant B sale (must never leak into Tenant A)
    await createSale(
      fixtureB.ctx,
      createSaleSchema.parse({
        idempotencyKey: `m5-${runId}-tenantb`,
        clientTotal: 99000,
        items: [{ itemId: itemBId, quantity: "1" }],
        payment: { methodId: fixtureB.cashMethodId, cashReceived: 100000 },
      }),
    );

    // Verify first_transaction_by_new_cashier recorded ONCE for cashier A
    const firstTxEvents = await db
      .select({ properties: analyticsEvents.properties })
      .from(analyticsEvents)
      .where(
        and(
          eq(analyticsEvents.tenantId, fixtureA.ctx.tenantId),
          eq(analyticsEvents.eventName, "first_transaction_by_new_cashier"),
        ),
      );
    expect(firstTxEvents).toHaveLength(1);
    expect(firstTxEvents[0].properties).toEqual({ outletId: fixtureA.outletId });

    // Rename & reprice Kopi Susu after sale to verify US-11 historical snapshot preservation
    await db
      .update(items)
      .set({ name: "Kopi Susu Baru", price: 25000 })
      .where(eq(items.id, kopiId));

    // Close shift A with slight overage (+5,000) to verify shift_closed analytics event
    const closedShift = await closeShift(cashierCtxA, {
      outletId: fixtureA.outletId,
      actualCash: 135000,
      note: "Uang lebih receh",
    });
    expect(closedShift.cashDifference).toBe(5000);

    const shiftClosedEvents = await db
      .select({ properties: analyticsEvents.properties })
      .from(analyticsEvents)
      .where(
        and(
          eq(analyticsEvents.tenantId, fixtureA.ctx.tenantId),
          eq(analyticsEvents.eventName, "shift_closed"),
        ),
      );
    expect(shiftClosedEvents).toHaveLength(1);
    expect(shiftClosedEvents[0].properties).toEqual({
      outletId: fixtureA.outletId,
      differenceBucket: "over",
    });

    // Mark onboarding completed twice; only first false->true transition logs event
    await updateTenantSettings(
      fixtureA.ctx,
      updateTenantSettingsSchema.parse({ onboardingCompleted: true }),
    );
    await updateTenantSettings(
      fixtureA.ctx,
      updateTenantSettingsSchema.parse({ onboardingCompleted: true }),
    );

    const onboardingEvents = await db
      .select({ properties: analyticsEvents.properties })
      .from(analyticsEvents)
      .where(
        and(
          eq(analyticsEvents.tenantId, fixtureA.ctx.tenantId),
          eq(analyticsEvents.eventName, "onboarding_completed"),
        ),
      );
    expect(onboardingEvents).toHaveLength(1);
    expect(onboardingEvents[0].properties).toMatchObject({
      initialItemCount: 2,
    });
    expect(
      typeof (onboardingEvents[0].properties as { durationSeconds: unknown })
        .durationSeconds,
    ).toBe("number");

    // Verify enhanced getOnboardingStatus fields
    const onboardingStatus = await getOnboardingStatus(fixtureA.ctx);
    expect(onboardingStatus.outletCount).toBe(1);
    expect(onboardingStatus.saleCount).toBe(2); // voided excluded
    expect(onboardingStatus.itemCount).toBe(2);
    expect(onboardingStatus.staffCount).toBe(2);
    expect(onboardingStatus.createdAt).toBeInstanceOf(Date);
    expect(onboardingStatus.onboardingCompleted).toBe(true);

    // Fetch report as owner (and test owner empty user_outlets fallback too)
    const todayWit = businessDateString(sale1.soldAt, "Asia/Jayapura");
    const report = await getBusinessReport(fixtureA.ctx, {
      dateFrom: todayWit,
      dateTo: todayWit,
      reportType: "summary",
    });

    expect(report.timezone).toBe("Asia/Jayapura");
    expect(report.summary).toEqual({
      completedRevenue: 60000,
      completedCount: 2,
      averageTicket: 30000,
      voidedCount: 1,
      voidedTotal: 15000,
    });
    expect(report.dailyTrend).toEqual([
      { date: todayWit, revenue: 60000, transactionCount: 2 },
    ]);
    expect(report.byPaymentMethod).toEqual([
      {
        methodName: "QRIS",
        methodType: "non_cash",
        transactionCount: 1,
        totalAmount: 30000,
      },
      {
        methodName: "Tunai",
        methodType: "cash",
        transactionCount: 1,
        totalAmount: 30000,
      },
    ]);
    expect(report.byItem).toEqual([
      {
        itemName: "Beras Premium",
        unitName: "kg",
        unitPrice: 20000,
        totalQuantity: "1.500",
        totalRevenue: 30000,
        lineCount: 1,
      },
      {
        itemName: "Kopi Susu Lama",
        unitName: "pcs",
        unitPrice: 15000,
        totalQuantity: "2.000",
        totalRevenue: 30000,
        lineCount: 1,
      },
    ]);
    expect(report.byCategory).toEqual([
      {
        categoryId,
        categoryName: "Minuman",
        totalQuantity: "2.000",
        totalRevenue: 30000,
        lineCount: 1,
      },
      {
        categoryId: null,
        categoryName: "Tanpa Kategori",
        totalQuantity: "1.500",
        totalRevenue: 30000,
        lineCount: 1,
      },
    ]);
    expect(report.shifts).toHaveLength(1);
    expect(report.shifts[0]).toMatchObject({
      id: shiftA.id,
      outletId: fixtureA.outletId,
      outletName: fixtureA.outletName,
      cashierName: "Kasir Baru A",
      status: "closed",
      openingCash: 100000,
      expectedCash: 130000,
      actualCash: 135000,
      cashDifference: 5000,
      paymentBreakdown: [
        {
          methodName: "QRIS",
          methodType: "non_cash",
          transactionCount: 1,
          totalAmount: 30000,
        },
        {
          methodName: "Tunai",
          methodType: "cash",
          transactionCount: 1,
          totalAmount: 30000,
        },
      ],
    });

    // Cross-tenant outlet filter rejected
    await expect(
      getBusinessReport(fixtureA.ctx, { outletId: fixtureB.outletId }),
    ).rejects.toThrowError(ForbiddenError);

    // Owner fallback when user_outlets is empty
    await db
      .delete(userOutlets)
      .where(
        and(
          eq(userOutlets.tenantId, fixtureA.ctx.tenantId),
          eq(userOutlets.userId, fixtureA.ctx.userId),
        ),
      );
    const ownerFallbackReport = await getBusinessReport(fixtureA.ctx, {
      dateFrom: todayWit,
      dateTo: todayWit,
    });
    expect(ownerFallbackReport.summary.completedRevenue).toBe(60000);

    // Cashier forbidden on service & route
    await expect(getBusinessReport(cashierCtxA)).rejects.toThrowError(
      ForbiddenError,
    );

    // Verify /api/reports route RBAC (manager 200, invalid reportType 400, cashier 403)
    cookieState.sessionToken = await createSessionToken(managerCtxA);
    const managerReportRes = await getReportsRoute(
      new NextRequest(
        `http://localhost:3000/api/reports?dateFrom=${todayWit}&dateTo=${todayWit}&reportType=items`,
      ),
    );
    expect(managerReportRes.status).toBe(200);
    const managerReportBody = (await managerReportRes.json()) as {
      report: { summary: { completedRevenue: number } };
    };
    expect(managerReportBody.report.summary.completedRevenue).toBe(60000);

    const badReportTypeRes = await getReportsRoute(
      new NextRequest(
        `http://localhost:3000/api/reports?dateFrom=${todayWit}&dateTo=${todayWit}&reportType=item`,
      ),
    );
    expect(badReportTypeRes.status).toBe(400);

    const arbitraryReportTypeRes = await getReportsRoute(
      new NextRequest(
        `http://localhost:3000/api/reports?dateFrom=${todayWit}&dateTo=${todayWit}&reportType=unknown_type`,
      ),
    );
    expect(arbitraryReportTypeRes.status).toBe(400);

    const todaySummary = await getTodaySalesSummary(fixtureA.ctx);
    expect(todaySummary.completedRevenue).toBe(60000);
    expect(todaySummary.completedCount).toBe(2);
    expect(todaySummary.averageTicket).toBe(30000);
    expect(todaySummary.voidedCount).toBe(1);
    expect(todaySummary.voidedTotal).toBe(15000);
    await expect(getTodaySalesSummary(cashierCtxA)).rejects.toThrowError(
      ForbiddenError,
    );

    cookieState.sessionToken = await createSessionToken(cashierCtxA);
    const cashierReportRes = await getReportsRoute(
      new NextRequest("http://localhost:3000/api/reports"),
    );
    expect(cashierReportRes.status).toBe(403);

    // Verify report_viewed analytics events logged
    const reportViewedEvents = await db
      .select({ properties: analyticsEvents.properties })
      .from(analyticsEvents)
      .where(
        and(
          eq(analyticsEvents.tenantId, fixtureA.ctx.tenantId),
          eq(analyticsEvents.eventName, "report_viewed"),
        ),
      );
    expect(reportViewedEvents.length).toBeGreaterThanOrEqual(3);

    // Owner audit log viewer: filtering, pagination, distinct dropdown values, isolation
    await expect(listAuditLogs(managerCtxA)).rejects.toThrowError(ForbiddenError);
    await expect(listAuditLogs(cashierCtxA)).rejects.toThrowError(ForbiddenError);

    const auditAll = await listAuditLogs(fixtureA.ctx, { page: 1, limit: 2 });
    expect(auditAll.items).toHaveLength(2);
    expect(auditAll.pagination.total).toBeGreaterThanOrEqual(6);
    expect(auditAll.pagination.totalPages).toBe(
      Math.ceil(auditAll.pagination.total / 2),
    );
    expect(auditAll.items.every((row) => row.tenantId === fixtureA.ctx.tenantId)).toBe(
      true,
    );
    expect(auditAll.filters.actions).toContain("shift.closed");
    expect(auditAll.filters.actions).toContain("settings_updated");
    expect(auditAll.filters.entityTypes).toContain("shift");
    expect(auditAll.filters.entityTypes).toContain("sale");

    const auditFiltered = await listAuditLogs(fixtureA.ctx, {
      action: "shift.closed",
      entityType: "shift",
      dateFrom: todayWit,
      dateTo: todayWit,
    });
    expect(auditFiltered.items).toHaveLength(1);
    expect(auditFiltered.items[0].entityId).toBe(shiftA.id);

    // Partial date filters work
    const auditDateFromOnly = await listAuditLogs(fixtureA.ctx, {
      dateFrom: todayWit,
    });
    expect(auditDateFromOnly.pagination.total).toBeGreaterThanOrEqual(1);

    // /api/audit-logs route RBAC & query validation
    cookieState.sessionToken = await createSessionToken(managerCtxA);
    expect(
      (await getAuditLogsRoute(new NextRequest("http://localhost:3000/api/audit-logs")))
        .status,
    ).toBe(403);

    cookieState.sessionToken = await createSessionToken(cashierCtxA);
    expect(
      (await getAuditLogsRoute(new NextRequest("http://localhost:3000/api/audit-logs")))
        .status,
    ).toBe(403);

    cookieState.sessionToken = await createSessionToken(fixtureA.ctx);
    const auditPage2 = await listAuditLogs(fixtureA.ctx, { page: 2, limit: 2 });
    expect(auditPage2.filters.actions).toEqual([]);
    expect(auditPage2.filters.entityTypes).toEqual([]);

    const badPageRes = await getAuditLogsRoute(
      new NextRequest("http://localhost:3000/api/audit-logs?page=abc"),
    );
    expect(badPageRes.status).toBe(400);

    const overMaxPageRes = await getAuditLogsRoute(
      new NextRequest(
        `http://localhost:3000/api/audit-logs?page=${MAX_AUDIT_LOGS_PAGE + 1}`,
      ),
    );
    expect(overMaxPageRes.status).toBe(400);

    const badLimitRes = await getAuditLogsRoute(
      new NextRequest("http://localhost:3000/api/audit-logs?limit=101"),
    );
    expect(badLimitRes.status).toBe(400);

    const badDateRes = await getAuditLogsRoute(
      new NextRequest("http://localhost:3000/api/audit-logs?dateFrom=2026-02-30"),
    );
    expect(badDateRes.status).toBe(400);

    const okAuditRes = await getAuditLogsRoute(
      new NextRequest(
        "http://localhost:3000/api/audit-logs?action=shift.closed&page=1&limit=10",
      ),
    );
    expect(okAuditRes.status).toBe(200);
    const okAuditBody = (await okAuditRes.json()) as {
      auditLogs: { items: { action: string }[]; pagination: { total: number } };
    };
    expect(okAuditBody.auditLogs.pagination.total).toBe(1);
    expect(okAuditBody.auditLogs.items[0].action).toBe("shift.closed");
  });

  it("records shift_closed buckets exact and short accurately", async () => {
    const fixture = await createTenantFixture("shift-buckets", "Asia/Jakarta");

    await openShift(fixture.ctx, {
      outletId: fixture.outletId,
      openingCash: 100000,
    });
    await closeShift(fixture.ctx, {
      outletId: fixture.outletId,
      actualCash: 100000,
    });

    await openShift(fixture.ctx, {
      outletId: fixture.outletId,
      openingCash: 100000,
    });
    await closeShift(fixture.ctx, {
      outletId: fixture.outletId,
      actualCash: 90000,
      note: "Selisih kurang",
    });

    const events = await db
      .select({ properties: analyticsEvents.properties })
      .from(analyticsEvents)
      .where(
        and(
          eq(analyticsEvents.tenantId, fixture.ctx.tenantId),
          eq(analyticsEvents.eventName, "shift_closed"),
        ),
      );
    const buckets = events
      .map((row) => (row.properties as { differenceBucket?: string })?.differenceBucket)
      .sort();
    expect(buckets).toEqual(["exact", "short"]);
  });

  it("does not emit first_transaction_by_new_cashier for owner role", async () => {
    const fixture = await createTenantFixture("owner-no-first-tx", "Asia/Jakarta");
    const itemId = uuidv7();
    await db.insert(items).values({
      id: itemId,
      tenantId: fixture.ctx.tenantId,
      unitId: fixture.unitPcsId,
      type: "barang",
      name: "Roti",
      price: 10000,
      trackStock: false,
      isActive: true,
    });
    await openShift(fixture.ctx, {
      outletId: fixture.outletId,
      openingCash: 50000,
    });
    await createSale(
      fixture.ctx,
      createSaleSchema.parse({
        idempotencyKey: `m5-${runId}-owner-sale`,
        clientTotal: 10000,
        items: [{ itemId, quantity: "1" }],
        payment: { methodId: fixture.cashMethodId, cashReceived: 10000 },
      }),
    );

    const events = await db
      .select({ id: analyticsEvents.id })
      .from(analyticsEvents)
      .where(
        and(
          eq(analyticsEvents.tenantId, fixture.ctx.tenantId),
          eq(analyticsEvents.eventName, "first_transaction_by_new_cashier"),
        ),
      );
    expect(events).toHaveLength(0);
  });

  it("returns exact empty report with zero totals when range has no sales", async () => {
    const fixture = await createTenantFixture("empty-range", "Asia/Makassar");
    const report = await getBusinessReport(fixture.ctx, {
      dateFrom: "2025-01-01",
      dateTo: "2025-01-03",
    });

    expect(report.summary).toEqual({
      completedRevenue: 0,
      completedCount: 0,
      averageTicket: 0,
      voidedCount: 0,
      voidedTotal: 0,
    });
    expect(report.dailyTrend).toEqual([
      { date: "2025-01-01", revenue: 0, transactionCount: 0 },
      { date: "2025-01-02", revenue: 0, transactionCount: 0 },
      { date: "2025-01-03", revenue: 0, transactionCount: 0 },
    ]);
    expect(report.byPaymentMethod).toEqual([]);
    expect(report.byItem).toEqual([]);
    expect(report.byCategory).toEqual([]);
    expect(report.shifts).toEqual([]);
  });
});