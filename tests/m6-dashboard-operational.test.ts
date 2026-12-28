import { and, eq, inArray } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
import { businessDateString } from "@/lib/datetime";
import { listActivePaymentMethods } from "@/repositories/payment-method.repository";
import { registerOwnerAndTenant, type AuthResult } from "@/services/auth.service";
import { createItem, updateItem } from "@/services/catalog.service";
import { createSale, type CheckoutSaleDto } from "@/services/checkout.service";
import { getDashboardOperationalData } from "@/services/dashboard.service";
import { openShift, type ShiftDto } from "@/services/shift.service";
import { adjustStock } from "@/services/stock.service";
import type { TenantContext } from "@/services/tenant-context";
import { createUser } from "@/services/user.service";

const TIMEZONE = "Asia/Jakarta" as const;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const PERCENT_SCALE = 100;
const MAX_RECENT_SALES = 5;

const TEST_PASSWORD = "Password123!";
const CASHIER_NAME = "Kasir Dashboard A";
const OPENING_CASH = 150_000;

const PRICE_HABIS = 10_000;
const PRICE_MENIPIS = 20_000;
const PRICE_AMAN = 30_000;
const PRICE_NONAKTIF = 15_000;

const INITIAL_STOCK_MENIPIS = "5.000";
const INITIAL_STOCK_AMAN = "24.000";
const INITIAL_STOCK_NONAKTIF = "1.000";

const QTY_MENIPIS_TODAY = "2.000";
const QTY_AMAN_TODAY = "2.000";
const QTY_AMAN_YESTERDAY = "2.000";

const TODAY_CASH_TOTAL = PRICE_MENIPIS * 2;
const TODAY_QRIS_TOTAL = PRICE_AMAN * 2;
const TODAY_REVENUE = TODAY_CASH_TOTAL + TODAY_QRIS_TOTAL;
const TODAY_COMPLETED_COUNT = 2;
const TODAY_AVERAGE_TICKET = Math.round(TODAY_REVENUE / TODAY_COMPLETED_COUNT);

const YESTERDAY_CASH_TOTAL = PRICE_AMAN * 2;
const YESTERDAY_COMPLETED_COUNT = 1;
const EXPECTED_DELTA_PERCENT = Math.round(
  ((TODAY_REVENUE - YESTERDAY_CASH_TOTAL) / YESTERDAY_CASH_TOTAL) *
    PERCENT_SCALE,
);

const DEFAULT_DASHBOARD_OPTIONS = {
  timezone: TIMEZONE,
  moduleStock: true,
  moduleShift: true,
};

const runId = uuidv7();
const trackedEmails = new Set<string>();
const trackedTenantIds = new Set<string>();

function makeTestEmail(label: string): string {
  const email = `m6-dash-${runId}-${label}@example.test`.toLowerCase();
  trackedEmails.add(email);
  return email;
}

function makeIdempotencyKey(label: string): string {
  return `dash-${label}-${runId.slice(0, 18)}`;
}

function toTenantContext(auth: AuthResult): TenantContext {
  return {
    tenantId: auth.user.tenantId,
    userId: auth.user.id,
    role: auth.user.role,
  };
}

function getYesterdayNoonJakartaUtc(referenceDate: Date): Date {
  const todayKey = businessDateString(referenceDate, TIMEZONE);
  const [year, month, day] = todayKey.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day) - MS_PER_DAY);
  const yesterdayKey = [
    String(shifted.getUTCFullYear()).padStart(4, "0"),
    String(shifted.getUTCMonth() + 1).padStart(2, "0"),
    String(shifted.getUTCDate()).padStart(2, "0"),
  ].join("-");

  return new Date(`${yesterdayKey}T12:00:00.000+07:00`);
}

describe("M6 dashboard operational data (MySQL 8.4 integration)", () => {
  let tenantAId = "";
  let outletAId = "";
  let outletAName = "";
  let ownerACtx!: TenantContext;
  let cashierACtx!: TenantContext;
  let ownerBCtx!: TenantContext;

  let activeShift!: ShiftDto;
  let cashSaleToday!: CheckoutSaleDto;
  let qrisSaleToday!: CheckoutSaleDto;
  let cashSaleYesterday!: CheckoutSaleDto;
  let cashMethodName = "";
  let qrisMethodName = "";

  let habisItemId = "";
  let menipisItemId = "";
  let amanItemId = "";
  let nonaktifItemId = "";

  beforeAll(async () => {
    const authA = await registerOwnerAndTenant({
      businessName: "Usaha Dashboard A",
      businessType: "fnb",
      timezone: TIMEZONE,
      ownerName: "Owner Dashboard A",
      email: makeTestEmail("owner-a"),
      password: TEST_PASSWORD,
    });
    tenantAId = authA.tenant.id;
    trackedTenantIds.add(tenantAId);
    ownerACtx = toTenantContext(authA);

    const [outletA] = await db
      .select({ id: outlets.id, name: outlets.name })
      .from(outlets)
      .where(and(eq(outlets.tenantId, tenantAId), eq(outlets.isActive, true)))
      .limit(1);
    const [pcsUnit] = await db
      .select({ id: units.id })
      .from(units)
      .where(and(eq(units.tenantId, tenantAId), eq(units.name, "pcs")))
      .limit(1);
    const methods = await listActivePaymentMethods(db, tenantAId);
    const cashMethod = methods.find((method) => method.type === "cash");
    const qrisMethod = methods.find((method) => method.type === "non_cash");

    if (!outletA || !pcsUnit || !cashMethod || !qrisMethod) {
      throw new Error("Fixture awal Tenant A tidak lengkap");
    }

    outletAId = outletA.id;
    outletAName = outletA.name;
    cashMethodName = cashMethod.name;
    qrisMethodName = qrisMethod.name;

    const cashierA = await createUser(ownerACtx, {
      name: CASHIER_NAME,
      email: makeTestEmail("cashier-a"),
      password: TEST_PASSWORD,
      role: "cashier",
      outletIds: [outletAId],
    });
    cashierACtx = {
      tenantId: tenantAId,
      userId: cashierA.id,
      role: "cashier",
    };

    const habisItem = await createItem(ownerACtx, {
      type: "barang",
      name: "Habis",
      unitId: pcsUnit.id,
      price: PRICE_HABIS,
      trackStock: true,
      isFavorite: false,
    });
    const menipisItem = await createItem(ownerACtx, {
      type: "barang",
      name: "Menipis",
      unitId: pcsUnit.id,
      price: PRICE_MENIPIS,
      trackStock: true,
      isFavorite: false,
    });
    const amanItem = await createItem(ownerACtx, {
      type: "barang",
      name: "Aman",
      unitId: pcsUnit.id,
      price: PRICE_AMAN,
      trackStock: true,
      isFavorite: false,
    });
    const nonaktifItem = await createItem(ownerACtx, {
      type: "barang",
      name: "Nonaktif",
      unitId: pcsUnit.id,
      price: PRICE_NONAKTIF,
      trackStock: true,
      isFavorite: false,
    });

    habisItemId = habisItem.id;
    menipisItemId = menipisItem.id;
    amanItemId = amanItem.id;
    nonaktifItemId = nonaktifItem.id;

    // Item Habis sengaja dibiarkan tanpa baris stock_levels untuk menguji COALESCE(..., 0).
    await adjustStock(ownerACtx, {
      outletId: outletAId,
      itemId: menipisItemId,
      type: "purchase_in",
      quantityDelta: INITIAL_STOCK_MENIPIS,
      reason: "Stok awal Menipis",
    });
    await adjustStock(ownerACtx, {
      outletId: outletAId,
      itemId: amanItemId,
      type: "purchase_in",
      quantityDelta: INITIAL_STOCK_AMAN,
      reason: "Stok awal Aman",
    });
    await adjustStock(ownerACtx, {
      outletId: outletAId,
      itemId: nonaktifItemId,
      type: "purchase_in",
      quantityDelta: INITIAL_STOCK_NONAKTIF,
      reason: "Stok awal Nonaktif",
    });
    await updateItem(ownerACtx, nonaktifItemId, { isActive: false });

    activeShift = await openShift(cashierACtx, {
      outletId: outletAId,
      openingCash: OPENING_CASH,
    });

    // Penjualan kemarin dibuat lebih dulu lalu dimundurkan ke kemarin siang WIB.
    cashSaleYesterday = await createSale(cashierACtx, {
      outletId: outletAId,
      idempotencyKey: makeIdempotencyKey("yday"),
      clientTotal: YESTERDAY_CASH_TOTAL,
      items: [{ itemId: amanItemId, quantity: QTY_AMAN_YESTERDAY }],
      payment: {
        methodId: cashMethod.id,
        cashReceived: YESTERDAY_CASH_TOTAL,
      },
    });
    const yesterdayNoonUtc = getYesterdayNoonJakartaUtc(new Date());
    await db
      .update(sales)
      .set({ soldAt: yesterdayNoonUtc })
      .where(
        and(eq(sales.id, cashSaleYesterday.id), eq(sales.tenantId, tenantAId)),
      );

    cashSaleToday = await createSale(cashierACtx, {
      outletId: outletAId,
      idempotencyKey: makeIdempotencyKey("cash"),
      clientTotal: TODAY_CASH_TOTAL,
      items: [{ itemId: menipisItemId, quantity: QTY_MENIPIS_TODAY }],
      payment: {
        methodId: cashMethod.id,
        cashReceived: TODAY_CASH_TOTAL,
      },
    });

    qrisSaleToday = await createSale(cashierACtx, {
      outletId: outletAId,
      idempotencyKey: makeIdempotencyKey("qris"),
      clientTotal: TODAY_QRIS_TOTAL,
      items: [{ itemId: amanItemId, quantity: QTY_AMAN_TODAY }],
      payment: {
        methodId: qrisMethod.id,
        referenceNumber: "QRIS-DASH-0001",
      },
    });

    const authB = await registerOwnerAndTenant({
      businessName: "Usaha Dashboard B",
      businessType: "retail",
      timezone: TIMEZONE,
      ownerName: "Owner Dashboard B",
      email: makeTestEmail("owner-b"),
      password: TEST_PASSWORD,
    });
    trackedTenantIds.add(authB.tenant.id);
    ownerBCtx = toTenantContext(authB);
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
        await db
          .delete(saleItems)
          .where(inArray(saleItems.tenantId, tenantIdList));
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

  it("returns complete operational summaries, breakdown, recent sales, low stock, and shift counts for owner", async () => {
    const data = await getDashboardOperationalData(
      ownerACtx,
      DEFAULT_DASHBOARD_OPTIONS,
    );

    expect(data.todayDateKey).toBe(businessDateString(new Date(), TIMEZONE));
    expect(data.scopedOutletCount).toBe(1);

    expect(data.todaySummary).toEqual({
      completedRevenue: TODAY_REVENUE,
      completedCount: TODAY_COMPLETED_COUNT,
      voidedCount: 0,
      voidedTotal: 0,
      averageTicket: TODAY_AVERAGE_TICKET,
    });
    expect(data.yesterdaySummary).toEqual({
      completedRevenue: YESTERDAY_CASH_TOTAL,
      completedCount: YESTERDAY_COMPLETED_COUNT,
      voidedCount: 0,
      voidedTotal: 0,
      averageTicket: YESTERDAY_CASH_TOTAL,
    });
    expect(data.revenueDeltaPercent).toBe(EXPECTED_DELTA_PERCENT);

    const cashBreakdown = data.paymentBreakdownToday.find(
      (entry) => entry.methodType === "cash",
    );
    const qrisBreakdown = data.paymentBreakdownToday.find(
      (entry) => entry.methodType === "non_cash",
    );
    expect(data.paymentBreakdownToday).toHaveLength(2);
    expect(cashBreakdown).toMatchObject({
      methodName: cashMethodName,
      methodType: "cash",
      totalAmount: TODAY_CASH_TOTAL,
      transactionCount: 1,
      percentage: Math.round((TODAY_CASH_TOTAL / TODAY_REVENUE) * PERCENT_SCALE),
    });
    expect(qrisBreakdown).toMatchObject({
      methodName: qrisMethodName,
      methodType: "non_cash",
      totalAmount: TODAY_QRIS_TOTAL,
      transactionCount: 1,
      percentage: Math.round((TODAY_QRIS_TOTAL / TODAY_REVENUE) * PERCENT_SCALE),
    });
    const percentageSum = data.paymentBreakdownToday.reduce(
      (sum, entry) => sum + entry.percentage,
      0,
    );
    expect(percentageSum).toBe(PERCENT_SCALE);

    expect(data.recentSales.length).toBeLessThanOrEqual(MAX_RECENT_SALES);
    expect(data.recentSales.map((sale) => sale.id)).toEqual([
      qrisSaleToday.id,
      cashSaleToday.id,
      cashSaleYesterday.id,
    ]);
    expect(data.recentSales[0]).toMatchObject({
      cashierName: CASHIER_NAME,
      paymentMethodName: qrisMethodName,
      outletName: outletAName,
      status: "completed",
      total: TODAY_QRIS_TOTAL,
    });
    expect(data.recentSales[1]).toMatchObject({
      cashierName: CASHIER_NAME,
      paymentMethodName: cashMethodName,
      outletName: outletAName,
      status: "completed",
      total: TODAY_CASH_TOTAL,
    });
    expect(data.recentSales[2]).toMatchObject({
      cashierName: CASHIER_NAME,
      paymentMethodName: cashMethodName,
      outletName: outletAName,
      status: "completed",
      total: YESTERDAY_CASH_TOTAL,
    });

    // Hanya Habis (0.000) dan Menipis (3.000) yang boleh muncul; Aman dan Nonaktif harus dikecualikan.
    expect(data.lowStockCount).toBe(2);
    expect(data.lowStockItems).toHaveLength(2);
    expect(data.lowStockItems[0]).toMatchObject({
      itemId: habisItemId,
      name: "Habis",
      quantity: "0.000",
      outletName: outletAName,
    });
    expect(data.lowStockItems[1]).toMatchObject({
      itemId: menipisItemId,
      name: "Menipis",
      quantity: "3.000",
      outletName: outletAName,
    });
    const lowStockIds = data.lowStockItems.map((item) => item.itemId);
    expect(lowStockIds).not.toContain(amanItemId);
    expect(lowStockIds).not.toContain(nonaktifItemId);

    expect(data.openShiftCount).toBe(1);
    expect(data.myOpenShift).toBeNull();
  });

  it("hides financial and low-stock data for cashier while exposing active shift and recent sales", async () => {
    const data = await getDashboardOperationalData(
      cashierACtx,
      DEFAULT_DASHBOARD_OPTIONS,
    );

    expect(data.todaySummary).toBeNull();
    expect(data.yesterdaySummary).toBeNull();
    expect(data.revenueDeltaPercent).toBeNull();
    expect(data.paymentBreakdownToday).toEqual([]);
    expect(data.lowStockCount).toBe(0);
    expect(data.lowStockItems).toEqual([]);

    expect(data.openShiftCount).toBe(1);
    expect(data.myOpenShift).not.toBeNull();
    expect(data.myOpenShift).toMatchObject({
      id: activeShift.id,
      outletId: outletAId,
      outletName: outletAName,
      openingCash: OPENING_CASH,
    });

    expect(data.recentSales.length).toBeGreaterThanOrEqual(2);
    expect(data.recentSales[0]?.id).toBe(qrisSaleToday.id);
    expect(data.recentSales[0]?.cashierName).toBe(CASHIER_NAME);
  });

  it("respects moduleStock and moduleShift toggles", async () => {
    const noStockData = await getDashboardOperationalData(ownerACtx, {
      ...DEFAULT_DASHBOARD_OPTIONS,
      moduleStock: false,
    });
    expect(noStockData.lowStockCount).toBe(0);
    expect(noStockData.lowStockItems).toEqual([]);
    expect(noStockData.openShiftCount).toBe(1);

    const noShiftOwnerData = await getDashboardOperationalData(ownerACtx, {
      ...DEFAULT_DASHBOARD_OPTIONS,
      moduleShift: false,
    });
    expect(noShiftOwnerData.openShiftCount).toBe(0);
    expect(noShiftOwnerData.myOpenShift).toBeNull();
    expect(noShiftOwnerData.lowStockCount).toBe(2);

    const noShiftCashierData = await getDashboardOperationalData(cashierACtx, {
      ...DEFAULT_DASHBOARD_OPTIONS,
      moduleShift: false,
    });
    expect(noShiftCashierData.openShiftCount).toBe(0);
    expect(noShiftCashierData.myOpenShift).toBeNull();
  });

  it("isolates dashboard data completely across tenants", async () => {
    const data = await getDashboardOperationalData(
      ownerBCtx,
      DEFAULT_DASHBOARD_OPTIONS,
    );

    expect(data.todaySummary).toEqual({
      completedRevenue: 0,
      completedCount: 0,
      voidedCount: 0,
      voidedTotal: 0,
      averageTicket: 0,
    });
    expect(data.yesterdaySummary).toEqual({
      completedRevenue: 0,
      completedCount: 0,
      voidedCount: 0,
      voidedTotal: 0,
      averageTicket: 0,
    });
    expect(data.revenueDeltaPercent).toBeNull();
    expect(data.paymentBreakdownToday).toEqual([]);
    expect(data.recentSales).toEqual([]);
    expect(data.lowStockCount).toBe(0);
    expect(data.lowStockItems).toEqual([]);
    expect(data.openShiftCount).toBe(0);
    expect(data.myOpenShift).toBeNull();
  });
});
