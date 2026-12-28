import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  items,
  outlets,
  sales,
  shifts,
  stockLevels,
  units,
  users,
  type PaymentMethodType,
  type SaleStatus,
  type TenantTimezone,
} from "@/db/schema.mysql";
import { canAccess } from "@/lib/auth/permissions";
import { LOW_STOCK_THRESHOLD_UNITS } from "@/lib/constants/limits";
import {
  DATE_ONLY_PATTERN,
  businessDateString,
  parseBusinessDateRangeToUtc,
} from "@/lib/datetime";
import { listActiveOutletsByTenant } from "@/repositories/outlet.repository";
import { listPaymentsBySaleIds } from "@/repositories/payment.repository";
import {
  getSalesByPaymentMethodAgg,
  getSalesSummaryAgg,
  type PaymentMethodReportRow,
  type SalesSummaryAggRow,
} from "@/repositories/report.repository";
import { listUserOutlets } from "./outlet-context";
import type { BusinessReportSummaryDto } from "./report.service";
import type { TenantContext } from "./tenant-context";

const DASHBOARD_RECENT_SALES_LIMIT = 5;
const DASHBOARD_LOW_STOCK_LIMIT = 5;
const PERCENT_SCALE = 100;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface DashboardOptions {
  timezone: TenantTimezone;
  moduleStock: boolean;
  moduleShift: boolean;
}

export interface DashboardRecentSaleDto {
  id: string;
  receiptNumber: string;
  soldAt: Date;
  cashierName: string;
  paymentMethodName: string | null;
  status: SaleStatus;
  total: number;
  outletName: string;
}

export interface DashboardLowStockItemDto {
  itemId: string;
  name: string;
  unitSymbol: string;
  unitAllowDecimal: boolean;
  quantity: string;
  outletName: string;
}

export interface DashboardPaymentBreakdownItemDto {
  paymentMethodId: string | null;
  methodName: string;
  methodType: PaymentMethodType | null;
  totalAmount: number;
  transactionCount: number;
  percentage: number;
}

export interface DashboardOpenShiftDto {
  id: string;
  outletId: string;
  outletName: string;
  openingCash: number;
  openedAt: Date;
}

export interface DashboardOperationalDataDto {
  todayDateKey: string;
  todaySummary: BusinessReportSummaryDto | null;
  yesterdaySummary: BusinessReportSummaryDto | null;
  revenueDeltaPercent: number | null;
  paymentBreakdownToday: DashboardPaymentBreakdownItemDto[];
  recentSales: DashboardRecentSaleDto[];
  lowStockCount: number;
  lowStockItems: DashboardLowStockItemDto[];
  openShiftCount: number;
  myOpenShift: DashboardOpenShiftDto | null;
  scopedOutletCount: number;
}

function shiftBusinessDateKey(dateKey: string, deltaDays: number): string {
  const match = DATE_ONLY_PATTERN.exec(dateKey);
  if (!match) {
    throw new RangeError(`Format tanggal bisnis tidak valid: ${dateKey}`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  // Gunakan aritmatika UTC murni agar bebas pergeseran jam lokal/DST.
  const shifted = new Date(
    Date.UTC(year, month - 1, day) + deltaDays * MS_PER_DAY,
  );
  const shiftedYear = String(shifted.getUTCFullYear()).padStart(4, "0");
  const shiftedMonth = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const shiftedDay = String(shifted.getUTCDate()).padStart(2, "0");

  return `${shiftedYear}-${shiftedMonth}-${shiftedDay}`;
}

function createEmptySummary(): BusinessReportSummaryDto {
  return {
    completedRevenue: 0,
    completedCount: 0,
    voidedCount: 0,
    voidedTotal: 0,
    averageTicket: 0,
  };
}

function toBusinessReportSummary(
  row: SalesSummaryAggRow,
): BusinessReportSummaryDto {
  return {
    ...row,
    averageTicket:
      row.completedCount > 0
        ? Math.round(row.completedRevenue / row.completedCount)
        : 0,
  };
}

function calculateRevenueDeltaPercent(
  todaySummary: BusinessReportSummaryDto | null,
  yesterdaySummary: BusinessReportSummaryDto | null,
): number | null {
  if (!todaySummary || !yesterdaySummary) {
    return null;
  }
  if (yesterdaySummary.completedRevenue <= 0) {
    return null;
  }

  return Math.round(
    ((todaySummary.completedRevenue - yesterdaySummary.completedRevenue) /
      yesterdaySummary.completedRevenue) *
      PERCENT_SCALE,
  );
}

function buildPaymentBreakdown(
  rows: PaymentMethodReportRow[],
): DashboardPaymentBreakdownItemDto[] {
  const breakdownTotal = rows.reduce((sum, row) => sum + row.totalAmount, 0);

  return rows.map((row) => ({
    // Repository laporan mengelompokkan berdasarkan snapshot nama + tipe.
    paymentMethodId: null,
    methodName: row.methodName,
    methodType: row.methodType,
    totalAmount: row.totalAmount,
    transactionCount: row.transactionCount,
    percentage:
      breakdownTotal > 0
        ? Math.round((row.totalAmount / breakdownTotal) * PERCENT_SCALE)
        : 0,
  }));
}

async function resolveScopedOutletIds(ctx: TenantContext): Promise<string[]> {
  if (ctx.role === "owner") {
    const activeOutlets = await listActiveOutletsByTenant(db, ctx.tenantId);
    return activeOutlets.map((outlet) => outlet.id);
  }

  const assignedOutlets = await listUserOutlets(ctx);
  return assignedOutlets.map((outlet) => outlet.id);
}

async function fetchRecentSales(
  ctx: TenantContext,
  outletIds: string[],
): Promise<DashboardRecentSaleDto[]> {
  const saleRows = await db
    .select({
      id: sales.id,
      receiptNumber: sales.receiptNumber,
      soldAt: sales.soldAt,
      status: sales.status,
      total: sales.total,
      cashierName: users.name,
      outletName: outlets.name,
    })
    .from(sales)
    .innerJoin(
      users,
      and(eq(users.id, sales.cashierId), eq(users.tenantId, sales.tenantId)),
    )
    .innerJoin(
      outlets,
      and(eq(outlets.id, sales.outletId), eq(outlets.tenantId, sales.tenantId)),
    )
    .where(
      and(eq(sales.tenantId, ctx.tenantId), inArray(sales.outletId, outletIds)),
    )
    .orderBy(desc(sales.soldAt), desc(sales.id))
    .limit(DASHBOARD_RECENT_SALES_LIMIT);

  if (saleRows.length === 0) {
    return [];
  }

  const paymentRows = await listPaymentsBySaleIds(
    db,
    ctx.tenantId,
    saleRows.map((row) => row.id),
  );

  // listPaymentsBySaleIds terurut asc(createdAt), sehingga baris pertama adalah metode utama.
  const primaryMethodBySaleId = new Map<string, string>();
  for (const payment of paymentRows) {
    if (!primaryMethodBySaleId.has(payment.saleId)) {
      primaryMethodBySaleId.set(payment.saleId, payment.methodNameSnapshot);
    }
  }

  return saleRows.map((row) => ({
    id: row.id,
    receiptNumber: row.receiptNumber,
    soldAt: row.soldAt,
    cashierName: row.cashierName,
    paymentMethodName: primaryMethodBySaleId.get(row.id) ?? null,
    status: row.status,
    total: row.total,
    outletName: row.outletName,
  }));
}

function buildLowStockOutletJoin(tenantId: string, outletIds: string[]) {
  return and(
    eq(outlets.tenantId, tenantId),
    eq(outlets.isActive, true),
    inArray(outlets.id, outletIds),
  );
}

function buildLowStockWhereClause(tenantId: string) {
  return and(
    eq(items.tenantId, tenantId),
    eq(items.isActive, true),
    eq(items.type, "barang"),
    eq(items.trackStock, true),
    sql`COALESCE(${stockLevels.quantity}, 0) <= ${LOW_STOCK_THRESHOLD_UNITS}`,
  );
}

// Memakai ambang global LOW_STOCK_THRESHOLD_UNITS karena tabel items belum memiliki ambang per item.
async function countLowStockItems(
  ctx: TenantContext,
  outletIds: string[],
): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`COUNT(DISTINCT ${items.id})` })
    .from(items)
    .innerJoin(outlets, buildLowStockOutletJoin(ctx.tenantId, outletIds))
    .leftJoin(
      stockLevels,
      and(
        eq(stockLevels.tenantId, items.tenantId),
        eq(stockLevels.outletId, outlets.id),
        eq(stockLevels.itemId, items.id),
      ),
    )
    .where(buildLowStockWhereClause(ctx.tenantId));

  return Number(row?.total ?? 0);
}

async function fetchLowStockItems(
  ctx: TenantContext,
  outletIds: string[],
): Promise<DashboardLowStockItemDto[]> {
  const quantityDecimalExpr = sql<string>`CAST(COALESCE(${stockLevels.quantity}, 0) AS DECIMAL(12,3))`;

  const rows = await db
    .select({
      itemId: items.id,
      name: items.name,
      unitSymbol: units.symbol,
      unitAllowDecimal: units.allowDecimal,
      quantity: quantityDecimalExpr,
      outletName: outlets.name,
    })
    .from(items)
    .innerJoin(
      units,
      and(eq(units.id, items.unitId), eq(units.tenantId, items.tenantId)),
    )
    .innerJoin(outlets, buildLowStockOutletJoin(ctx.tenantId, outletIds))
    .leftJoin(
      stockLevels,
      and(
        eq(stockLevels.tenantId, items.tenantId),
        eq(stockLevels.outletId, outlets.id),
        eq(stockLevels.itemId, items.id),
      ),
    )
    .where(buildLowStockWhereClause(ctx.tenantId))
    .orderBy(asc(quantityDecimalExpr), asc(items.name), asc(outlets.name))
    .limit(DASHBOARD_LOW_STOCK_LIMIT);

  return rows.map((row) => ({
    itemId: row.itemId,
    name: row.name,
    unitSymbol: row.unitSymbol,
    unitAllowDecimal: row.unitAllowDecimal,
    quantity: String(row.quantity ?? "0.000"),
    outletName: row.outletName,
  }));
}

async function countOpenShifts(
  ctx: TenantContext,
  outletIds: string[],
): Promise<number> {
  const [row] = await db
    .select({ total: count() })
    .from(shifts)
    .where(
      and(
        eq(shifts.tenantId, ctx.tenantId),
        eq(shifts.status, "open"),
        inArray(shifts.outletId, outletIds),
      ),
    );

  return Number(row?.total ?? 0);
}

async function findMyOpenShift(
  ctx: TenantContext,
  outletIds: string[],
): Promise<DashboardOpenShiftDto | null> {
  // Kolom kepemilikan pembuka shift pada skema MySQL adalah cashier_id.
  const [row] = await db
    .select({
      id: shifts.id,
      outletId: shifts.outletId,
      outletName: outlets.name,
      openingCash: shifts.openingCash,
      openedAt: shifts.openedAt,
    })
    .from(shifts)
    .innerJoin(
      outlets,
      and(
        eq(outlets.id, shifts.outletId),
        eq(outlets.tenantId, shifts.tenantId),
      ),
    )
    .where(
      and(
        eq(shifts.tenantId, ctx.tenantId),
        eq(shifts.status, "open"),
        eq(shifts.cashierId, ctx.userId),
        inArray(shifts.outletId, outletIds),
      ),
    )
    .orderBy(desc(shifts.openedAt), desc(shifts.id))
    .limit(1);

  return row ?? null;
}

/**
 * Mengambil seluruh data operasional dashboard secara paralel dengan isolasi
 * tenant dan cakupan outlet tunggal tanpa query N+1.
 */
export async function getDashboardOperationalData(
  ctx: TenantContext,
  options: DashboardOptions,
): Promise<DashboardOperationalDataDto> {
  const canViewReports = canAccess(ctx.role, "reports:view");
  const canReadSales = canAccess(ctx.role, "sales:read");
  const todayDateKey = businessDateString(new Date(), options.timezone);
  const yesterdayDateKey = shiftBusinessDateKey(todayDateKey, -1);

  const outletIds = await resolveScopedOutletIds(ctx);
  if (outletIds.length === 0) {
    return {
      todayDateKey,
      todaySummary: canViewReports ? createEmptySummary() : null,
      yesterdaySummary: canViewReports ? createEmptySummary() : null,
      revenueDeltaPercent: null,
      paymentBreakdownToday: [],
      recentSales: [],
      lowStockCount: 0,
      lowStockItems: [],
      openShiftCount: 0,
      myOpenShift: null,
      scopedOutletCount: 0,
    };
  }

  const todayRange = parseBusinessDateRangeToUtc(
    todayDateKey,
    todayDateKey,
    options.timezone,
  );
  const yesterdayRange = parseBusinessDateRangeToUtc(
    yesterdayDateKey,
    yesterdayDateKey,
    options.timezone,
  );

  const todayFilter = {
    tenantId: ctx.tenantId,
    outletIds,
    startUtc: todayRange.startUtc,
    endExclusiveUtc: todayRange.endExclusiveUtc,
  };
  const yesterdayFilter = {
    tenantId: ctx.tenantId,
    outletIds,
    startUtc: yesterdayRange.startUtc,
    endExclusiveUtc: yesterdayRange.endExclusiveUtc,
  };

  const shouldLoadLowStock = canViewReports && options.moduleStock;

  const [
    todaySummaryAgg,
    yesterdaySummaryAgg,
    paymentRows,
    recentSales,
    lowStockCount,
    lowStockItems,
    openShiftCount,
    myOpenShift,
  ] = await Promise.all([
    canViewReports
      ? getSalesSummaryAgg(db, todayFilter)
      : Promise.resolve<SalesSummaryAggRow | null>(null),
    canViewReports
      ? getSalesSummaryAgg(db, yesterdayFilter)
      : Promise.resolve<SalesSummaryAggRow | null>(null),
    canViewReports
      ? getSalesByPaymentMethodAgg(db, todayFilter)
      : Promise.resolve<PaymentMethodReportRow[]>([]),
    canReadSales
      ? fetchRecentSales(ctx, outletIds)
      : Promise.resolve<DashboardRecentSaleDto[]>([]),
    shouldLoadLowStock
      ? countLowStockItems(ctx, outletIds)
      : Promise.resolve(0),
    shouldLoadLowStock
      ? fetchLowStockItems(ctx, outletIds)
      : Promise.resolve<DashboardLowStockItemDto[]>([]),
    options.moduleShift
      ? countOpenShifts(ctx, outletIds)
      : Promise.resolve(0),
    options.moduleShift
      ? findMyOpenShift(ctx, outletIds)
      : Promise.resolve<DashboardOpenShiftDto | null>(null),
  ]);

  const todaySummary = todaySummaryAgg
    ? toBusinessReportSummary(todaySummaryAgg)
    : null;
  const yesterdaySummary = yesterdaySummaryAgg
    ? toBusinessReportSummary(yesterdaySummaryAgg)
    : null;

  return {
    todayDateKey,
    todaySummary,
    yesterdaySummary,
    revenueDeltaPercent: calculateRevenueDeltaPercent(
      todaySummary,
      yesterdaySummary,
    ),
    paymentBreakdownToday: buildPaymentBreakdown(paymentRows),
    recentSales,
    lowStockCount,
    lowStockItems,
    openShiftCount,
    myOpenShift,
    scopedOutletCount: outletIds.length,
  };
}
