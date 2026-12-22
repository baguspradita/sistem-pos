import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import {
  categories,
  items,
  outlets,
  payments,
  saleItems,
  sales,
  shifts,
  users,
  type PaymentMethodType,
  type ShiftStatus,
  type TenantTimezone,
} from "@/db/schema.mysql";
import { MAX_BUSINESS_DATE_RANGE_DAYS } from "@/lib/datetime";
import type { DbExecutor } from "./types";

export const MAX_SHIFTS_REPORT_LIMIT = 100;
export const MAX_REPORT_GROUP_ROWS = 500;

const TIMEZONE_OFFSET_MINUTES: Record<TenantTimezone, number> = {
  "Asia/Jakarta": 420,
  "Asia/Makassar": 480,
  "Asia/Jayapura": 540,
};

export interface ReportQueryFilter {
  tenantId: string;
  outletIds: string[];
  startUtc: Date;
  endExclusiveUtc: Date;
}

export interface SalesSummaryAggRow {
  completedRevenue: number;
  completedCount: number;
  voidedCount: number;
  voidedTotal: number;
}

export interface PaymentMethodReportRow {
  methodName: string;
  methodType: PaymentMethodType;
  transactionCount: number;
  totalAmount: number;
}

export interface DailyTrendAggRow {
  date: string;
  revenue: number;
  transactionCount: number;
}

export interface ItemReportRow {
  itemName: string;
  unitName: string;
  unitPrice: number;
  totalQuantity: string;
  totalRevenue: number;
  lineCount: number;
}

export interface CategoryReportRow {
  categoryId: string | null;
  categoryName: string;
  totalQuantity: string;
  totalRevenue: number;
  lineCount: number;
}

export interface ShiftPaymentBreakdownRow {
  methodName: string;
  methodType: PaymentMethodType;
  transactionCount: number;
  totalAmount: number;
}

export interface ShiftReportRow {
  id: string;
  outletId: string;
  outletName: string;
  cashierId: string;
  cashierName: string;
  status: ShiftStatus;
  openingCash: number;
  expectedCash: number | null;
  actualCash: number | null;
  cashDifference: number | null;
  closingNote: string | null;
  openedAt: Date;
  closedAt: Date | null;
  paymentBreakdown: ShiftPaymentBreakdownRow[];
}

function buildSalesRangeConditions(filter: ReportQueryFilter) {
  return and(
    eq(sales.tenantId, filter.tenantId),
    inArray(sales.outletId, filter.outletIds),
    gte(sales.soldAt, filter.startUtc),
    lt(sales.soldAt, filter.endExclusiveUtc),
  );
}

/**
 * Ringkasan penjualan selesai dan void dalam satu query agregasi kondisional.
 */
export async function getSalesSummaryAgg(
  exec: DbExecutor,
  filter: ReportQueryFilter,
): Promise<SalesSummaryAggRow> {
  if (filter.outletIds.length === 0) {
    return {
      completedRevenue: 0,
      completedCount: 0,
      voidedCount: 0,
      voidedTotal: 0,
    };
  }

  const [row] = await exec
    .select({
      completedRevenue: sql<string | null>`COALESCE(SUM(CASE WHEN ${sales.status} = 'completed' THEN ${sales.total} ELSE 0 END), 0)`,
      completedCount: sql<string | null>`COALESCE(SUM(CASE WHEN ${sales.status} = 'completed' THEN 1 ELSE 0 END), 0)`,
      voidedCount: sql<string | null>`COALESCE(SUM(CASE WHEN ${sales.status} = 'voided' THEN 1 ELSE 0 END), 0)`,
      voidedTotal: sql<string | null>`COALESCE(SUM(CASE WHEN ${sales.status} = 'voided' THEN ${sales.total} ELSE 0 END), 0)`,
    })
    .from(sales)
    .where(buildSalesRangeConditions(filter));

  return {
    completedRevenue: Number(row?.completedRevenue ?? 0),
    completedCount: Number(row?.completedCount ?? 0),
    voidedCount: Number(row?.voidedCount ?? 0),
    voidedTotal: Number(row?.voidedTotal ?? 0),
  };
}

export async function getSalesByPaymentMethodAgg(
  exec: DbExecutor,
  filter: ReportQueryFilter,
): Promise<PaymentMethodReportRow[]> {
  if (filter.outletIds.length === 0) {
    return [];
  }

  const totalAmountExpr = sql<string | null>`COALESCE(SUM(${payments.amount}), 0)`;

  const rows = await exec
    .select({
      methodName: payments.methodNameSnapshot,
      methodType: payments.methodType,
      transactionCount: sql<string>`COUNT(DISTINCT ${payments.saleId})`,
      totalAmount: totalAmountExpr,
    })
    .from(payments)
    .innerJoin(
      sales,
      and(eq(sales.id, payments.saleId), eq(sales.tenantId, filter.tenantId)),
    )
    .where(
      and(
        eq(payments.tenantId, filter.tenantId),
        eq(sales.status, "completed"),
        buildSalesRangeConditions(filter),
      ),
    )
    .groupBy(payments.methodNameSnapshot, payments.methodType)
    .orderBy(desc(totalAmountExpr), asc(payments.methodNameSnapshot));

  return rows.map((row) => ({
    methodName: row.methodName,
    methodType: row.methodType,
    transactionCount: Number(row.transactionCount),
    totalAmount: Number(row.totalAmount ?? 0),
  }));
}

/**
 * Agregasi tren harian langsung di SQL menggunakan offset menit statis tenant
 * agar tetap patuh ONLY_FULL_GROUP_BY tanpa bergantung tabel timezone MySQL.
 */
export async function getDailyTrendAgg(
  exec: DbExecutor,
  filter: ReportQueryFilter,
  timezone: TenantTimezone,
): Promise<DailyTrendAggRow[]> {
  if (filter.outletIds.length === 0) {
    return [];
  }

  const offsetMinutes = TIMEZONE_OFFSET_MINUTES[timezone];
  if (!Object.hasOwn(TIMEZONE_OFFSET_MINUTES, timezone)) {
    throw new RangeError(`Zona waktu laporan tidak valid: ${timezone}`);
  }
  const businessDateExpr = sql<string>`DATE_FORMAT(TIMESTAMPADD(MINUTE, ${sql.raw(String(offsetMinutes))}, ${sales.soldAt}), '%Y-%m-%d')`;

  const rows = await exec
    .select({
      date: businessDateExpr,
      revenue: sql<string | null>`COALESCE(SUM(${sales.total}), 0)`,
      transactionCount: sql<string>`COUNT(*)`,
    })
    .from(sales)
    .where(and(eq(sales.status, "completed"), buildSalesRangeConditions(filter)))
    .groupBy(businessDateExpr)
    .orderBy(asc(businessDateExpr))
    .limit(MAX_BUSINESS_DATE_RANGE_DAYS);

  return rows.map((row) => ({
    date: row.date,
    revenue: Number(row.revenue ?? 0),
    transactionCount: Number(row.transactionCount),
  }));
}

/**
 * Agregasi penjualan per item menggunakan snapshot nama, satuan, dan harga
 * saat transaksi terjadi sehingga perubahan katalog tidak merusak histori (US-11).
 */
export async function getSalesByItemAgg(
  exec: DbExecutor,
  filter: ReportQueryFilter,
): Promise<ItemReportRow[]> {
  if (filter.outletIds.length === 0) {
    return [];
  }

  const totalRevenueExpr = sql<string | null>`COALESCE(SUM(${saleItems.subtotal}), 0)`;

  const rows = await exec
    .select({
      itemName: saleItems.itemNameSnapshot,
      unitName: saleItems.unitNameSnapshot,
      unitPrice: saleItems.priceSnapshot,
      totalQuantity: sql<string>`COALESCE(SUM(${saleItems.quantity}), 0)`,
      totalRevenue: totalRevenueExpr,
      lineCount: sql<string>`COUNT(*)`,
    })
    .from(saleItems)
    .innerJoin(
      sales,
      and(eq(sales.id, saleItems.saleId), eq(sales.tenantId, filter.tenantId)),
    )
    .where(
      and(
        eq(saleItems.tenantId, filter.tenantId),
        eq(sales.status, "completed"),
        buildSalesRangeConditions(filter),
      ),
    )
    .groupBy(
      saleItems.itemNameSnapshot,
      saleItems.unitNameSnapshot,
      saleItems.priceSnapshot,
    )
    .orderBy(desc(totalRevenueExpr), asc(saleItems.itemNameSnapshot))
    .limit(MAX_REPORT_GROUP_ROWS);

  return rows.map((row) => ({
    itemName: row.itemName,
    unitName: row.unitName,
    unitPrice: row.unitPrice,
    totalQuantity: String(row.totalQuantity ?? "0.000"),
    totalRevenue: Number(row.totalRevenue ?? 0),
    lineCount: Number(row.lineCount),
  }));
}

export async function getSalesByCategoryAgg(
  exec: DbExecutor,
  filter: ReportQueryFilter,
): Promise<CategoryReportRow[]> {
  if (filter.outletIds.length === 0) {
    return [];
  }

  const totalRevenueExpr = sql<string | null>`COALESCE(SUM(${saleItems.subtotal}), 0)`;
  const categoryLabelExpr = sql<string>`COALESCE(${categories.name}, 'Tanpa Kategori')`;

  const rows = await exec
    .select({
      categoryId: categories.id,
      categoryName: categories.name,
      totalQuantity: sql<string>`COALESCE(SUM(${saleItems.quantity}), 0)`,
      totalRevenue: totalRevenueExpr,
      lineCount: sql<string>`COUNT(*)`,
    })
    .from(saleItems)
    .innerJoin(
      sales,
      and(eq(sales.id, saleItems.saleId), eq(sales.tenantId, filter.tenantId)),
    )
    .leftJoin(
      items,
      and(eq(items.id, saleItems.itemId), eq(items.tenantId, filter.tenantId)),
    )
    .leftJoin(
      categories,
      and(
        eq(categories.id, items.categoryId),
        eq(categories.tenantId, filter.tenantId),
      ),
    )
    .where(
      and(
        eq(saleItems.tenantId, filter.tenantId),
        eq(sales.status, "completed"),
        buildSalesRangeConditions(filter),
      ),
    )
    .groupBy(categories.id, categories.name)
    .orderBy(desc(totalRevenueExpr), asc(categoryLabelExpr))
    .limit(MAX_REPORT_GROUP_ROWS);

  return rows.map((row) => ({
    categoryId: row.categoryId ?? null,
    categoryName: row.categoryName ?? "Tanpa Kategori",
    totalQuantity: String(row.totalQuantity ?? "0.000"),
    totalRevenue: Number(row.totalRevenue ?? 0),
    lineCount: Number(row.lineCount),
  }));
}

/**
 * Mengambil daftar shift beserta rincian metode pembayaran dalam satu batch
 * query tambahan (tanpa N+1) untuk memenuhi FR-SHF-03.
 */
export async function listShiftsReport(
  exec: DbExecutor,
  filter: ReportQueryFilter,
): Promise<ShiftReportRow[]> {
  if (filter.outletIds.length === 0) {
    return [];
  }

  const shiftRows = await exec
    .select({
      id: shifts.id,
      outletId: shifts.outletId,
      outletName: outlets.name,
      cashierId: shifts.cashierId,
      cashierName: users.name,
      status: shifts.status,
      openingCash: shifts.openingCash,
      expectedCash: shifts.expectedCash,
      actualCash: shifts.actualCash,
      cashDifference: shifts.cashDifference,
      closingNote: shifts.closingNote,
      openedAt: shifts.openedAt,
      closedAt: shifts.closedAt,
    })
    .from(shifts)
    .innerJoin(
      users,
      and(eq(users.id, shifts.cashierId), eq(users.tenantId, filter.tenantId)),
    )
    .innerJoin(
      outlets,
      and(
        eq(outlets.id, shifts.outletId),
        eq(outlets.tenantId, filter.tenantId),
      ),
    )
    .where(
      and(
        eq(shifts.tenantId, filter.tenantId),
        inArray(shifts.outletId, filter.outletIds),
        gte(shifts.openedAt, filter.startUtc),
        lt(shifts.openedAt, filter.endExclusiveUtc),
      ),
    )
    .orderBy(desc(shifts.openedAt), desc(shifts.id))
    .limit(MAX_SHIFTS_REPORT_LIMIT);

  if (shiftRows.length === 0) {
    return [];
  }

  const shiftIds = shiftRows.map((row) => row.id);
  const totalAmountExpr = sql<string | null>`COALESCE(SUM(${payments.amount}), 0)`;

  const breakdownRows = await exec
    .select({
      shiftId: sales.shiftId,
      methodName: payments.methodNameSnapshot,
      methodType: payments.methodType,
      transactionCount: sql<string>`COUNT(DISTINCT ${payments.saleId})`,
      totalAmount: totalAmountExpr,
    })
    .from(payments)
    .innerJoin(
      sales,
      and(eq(sales.id, payments.saleId), eq(sales.tenantId, filter.tenantId)),
    )
    .where(
      and(
        eq(payments.tenantId, filter.tenantId),
        inArray(sales.shiftId, shiftIds),
        eq(sales.status, "completed"),
      ),
    )
    .groupBy(sales.shiftId, payments.methodNameSnapshot, payments.methodType)
    .orderBy(desc(totalAmountExpr), asc(payments.methodNameSnapshot));

  const breakdownByShift = new Map<string, ShiftPaymentBreakdownRow[]>();
  for (const row of breakdownRows) {
    if (!row.shiftId) continue;
    let bucket = breakdownByShift.get(row.shiftId);
    if (!bucket) {
      bucket = [];
      breakdownByShift.set(row.shiftId, bucket);
    }
    bucket.push({
      methodName: row.methodName,
      methodType: row.methodType,
      transactionCount: Number(row.transactionCount),
      totalAmount: Number(row.totalAmount ?? 0),
    });
  }

  return shiftRows.map((shift) => ({
    ...shift,
    paymentBreakdown: breakdownByShift.get(shift.id) ?? [],
  }));
}