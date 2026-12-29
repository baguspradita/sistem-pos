/**
 * @file dashboard.service.ts
 * Layanan agregasi KPI dan ringkasan operasional halaman dashboard secara paralel.
 *
 * Prinsip kinerja dan keamanan yang diterapkan:
 * 1. Isolasi multi-tenant dan cakupan outlet: `owner` melihat seluruh outlet aktif
 *    milik usaha, sedangkan kasir hanya melihat outlet tempat ia ditugaskan.
 * 2. RBAC dan feature flag modul: metrik laporan (`todaySummary`, `yesterdaySummary`,
 *    `paymentBreakdownToday`, `lowStock`) hanya dimuat bila user memiliki izin
 *    `reports:view` (dan `moduleStock` aktif untuk stok); transaksi terbaru memerlukan
 *    `sales:read`; data shift memerlukan `moduleShift`.
 * 3. Bebas N+1: seluruh bagian dashboard dieksekusi paralel dengan `Promise.all`,
 *    dan metode pembayaran transaksi terbaru diambil sekaligus (batch) lalu dipetakan
 *    memakai `Map`.
 * 4. Akurasi tanggal bisnis: perhitungan hari kemarin memakai aritmatika UTC murni
 *    lalu dikonversi ke rentang waktu UTC sesuai `options.timezone`.
 */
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

/** Jumlah maksimum transaksi terbaru yang ditampilkan pada widget dashboard. */
const DASHBOARD_RECENT_SALES_LIMIT = 5;
/** Jumlah maksimum item stok menipis yang ditampilkan pada widget dashboard. */
const DASHBOARD_LOW_STOCK_LIMIT = 5;
/** Pengali skala persen (0-100). */
const PERCENT_SCALE = 100;
/** Jumlah milidetik dalam satu hari kalender UTC. */
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Pengaturan tenant yang memengaruhi perhitungan dan visibilitas widget dashboard.
 */
export interface DashboardOptions {
  /** Zona waktu bisnis usaha (mis. `Asia/Jakarta`). */
  timezone: TenantTimezone;
  /** Penanda apakah modul inventaris/stok sedang diaktifkan. */
  moduleStock: boolean;
  /** Penanda apakah modul manajemen shift kasir sedang diaktifkan. */
  moduleShift: boolean;
}

/**
 * Ringkasan satu transaksi terbaru untuk daftar aktivitas dashboard.
 */
export interface DashboardRecentSaleDto {
  /** ID unik transaksi penjualan (UUIDv7). */
  id: string;
  /** Nomor struk yang tercetak. */
  receiptNumber: string;
  /** Waktu transaksi selesai (UTC). */
  soldAt: Date;
  /** Nama kasir yang melayani transaksi. */
  cashierName: string;
  /** Nama metode pembayaran utama (pertama dibuat), atau `null` bila belum ada. */
  paymentMethodName: string | null;
  /** Status transaksi (`completed`, `voided`, dll.). */
  status: SaleStatus;
  /** Total nominal transaksi (dalam rupiah integer). */
  total: number;
  /** Nama outlet tempat transaksi terjadi. */
  outletName: string;
}

/**
 * Ringkasan satu item barang yang stoknya mencapai atau di bawah ambang batas minimum.
 */
export interface DashboardLowStockItemDto {
  /** ID unik item katalog. */
  itemId: string;
  /** Nama item barang. */
  name: string;
  /** Simbol satuan (mis. `pcs`, `kg`). */
  unitSymbol: string;
  /** Penanda apakah satuan item mendukung kuantitas pecahan/desimal. */
  unitAllowDecimal: boolean;
  /** Sisa stok terformat string desimal 3 angka di belakang koma (mis. `"2.000"`). */
  quantity: string;
  /** Nama outlet pemilik stok tersebut. */
  outletName: string;
}

/**
 * Rincian porsi omzet hari ini berdasarkan metode pembayaran.
 */
export interface DashboardPaymentBreakdownItemDto {
  /** Bernilai `null` karena agregasi dikelompokkan berdasarkan snapshot nama + tipe. */
  paymentMethodId: string | null;
  /** Nama metode pembayaran hasil snapshot transaksi. */
  methodName: string;
  /** Tipe metode (`cash` atau `non_cash`), atau `null` jika tidak tercatat. */
  methodType: PaymentMethodType | null;
  /** Total nominal pembayaran dari transaksi selesai. */
  totalAmount: number;
  /** Jumlah transaksi yang memakai metode ini. */
  transactionCount: number;
  /** Persentase porsi omzet terhadap total pembayaran hari ini (0-100). */
  percentage: number;
}

/**
 * Ringkasan shift kasir milik pengguna saat ini yang masih berstatus terbuka (`open`).
 */
export interface DashboardOpenShiftDto {
  /** ID unik shift (UUIDv7). */
  id: string;
  /** ID outlet tempat shift dibuka. */
  outletId: string;
  /** Nama outlet tempat shift dibuka. */
  outletName: string;
  /** Modal kas awal saat membuka shift. */
  openingCash: number;
  /** Waktu shift dibuka (UTC). */
  openedAt: Date;
}

/**
 * Kumpulan lengkap metrik dan daftar ringkas yang ditampilkan di halaman dashboard.
 */
export interface DashboardOperationalDataDto {
  /** Kunci tanggal bisnis hari ini (`YYYY-MM-DD`) sesuai zona waktu usaha. */
  todayDateKey: string;
  /** Ringkasan penjualan hari ini, atau `null` bila user tidak punya izin `reports:view`. */
  todaySummary: BusinessReportSummaryDto | null;
  /** Ringkasan penjualan kemarin sebagai pembanding tren, atau `null`. */
  yesterdaySummary: BusinessReportSummaryDto | null;
  /** Persentase perubahan omzet dibanding kemarin, atau `null` jika kemarin 0 / tak berizin. */
  revenueDeltaPercent: number | null;
  /** Distribusi pembayaran hari ini per nama + tipe metode. */
  paymentBreakdownToday: DashboardPaymentBreakdownItemDto[];
  /** Daftar maksimal 5 transaksi terbaru di cakupan outlet pengguna. */
  recentSales: DashboardRecentSaleDto[];
  /** Jumlah unik item barang aktif yang stoknya berada pada atau di bawah ambang minimum. */
  lowStockCount: number;
  /** Daftar maksimal 5 kombinasi item-outlet dengan sisa stok paling kritis. */
  lowStockItems: DashboardLowStockItemDto[];
  /** Total shift yang sedang terbuka di seluruh outlet cakupan pengguna. */
  openShiftCount: number;
  /** Shift terbuka paling baru milik pengguna saat ini, atau `null` bila tidak ada. */
  myOpenShift: DashboardOpenShiftDto | null;
  /** Banyaknya outlet aktif yang masuk dalam cakupan data dashboard pengguna. */
  scopedOutletCount: number;
}

/**
 * Menggeser tanggal bisnis berformat `YYYY-MM-DD` sebanyak `deltaDays` hari.
 *
 * @param dateKey Tanggal awal berformat `YYYY-MM-DD`.
 * @param deltaDays Selisih hari (negatif untuk mundur, mis. `-1` untuk kemarin).
 * @returns Tanggal hasil geser berformat `YYYY-MM-DD`.
 * @throws {RangeError} Bila format `dateKey` tidak sesuai pola tanggal.
 */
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

/**
 * Membuat ringkasan KPI bernilai nol ketika pengguna belum memiliki outlet aktif.
 */
function createEmptySummary(): BusinessReportSummaryDto {
  return {
    completedRevenue: 0,
    completedCount: 0,
    voidedCount: 0,
    voidedTotal: 0,
    averageTicket: 0,
  };
}

/**
 * Mengubah baris agregasi mentah repository menjadi DTO ringkasan lengkap
 * dengan tambahan nilai rata-rata belanja per transaksi (`averageTicket`).
 */
function toBusinessReportSummary(
  row: SalesSummaryAggRow,
): BusinessReportSummaryDto {
  return {
    ...row,
    // Cegah pembagian dengan nol ketika belum ada transaksi selesai.
    averageTicket:
      row.completedCount > 0
        ? Math.round(row.completedRevenue / row.completedCount)
        : 0,
  };
}

/**
 * Menghitung persentase pertumbuhan atau penurunan omzet hari ini dibanding kemarin.
 * Mengembalikan `null` jika salah satu ringkasan tidak tersedia atau omzet kemarin `<= 0`
 * (agar tidak memunculkan persentase tak terdefinisi / pembagian dengan nol).
 */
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

/**
 * Membentuk daftar proporsi pembayaran hari ini lengkap dengan persentase bulat.
 */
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

/**
 * Menentukan daftar ID outlet aktif yang menjadi cakupan KPI pengguna.
 * Owner mencakup semua outlet aktif tenant; kasir hanya outlet yang ditugaskan.
 */
async function resolveScopedOutletIds(ctx: TenantContext): Promise<string[]> {
  if (ctx.role === "owner") {
    const activeOutlets = await listActiveOutletsByTenant(db, ctx.tenantId);
    return activeOutlets.map((outlet) => outlet.id);
  }

  const assignedOutlets = await listUserOutlets(ctx);
  return assignedOutlets.map((outlet) => outlet.id);
}

/**
 * Mengambil maksimal `DASHBOARD_RECENT_SALES_LIMIT` transaksi terbaru beserta
 * nama metode pembayaran utamanya tanpa memicu query N+1.
 */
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

  // Ambil seluruh pembayaran dari transaksi terbaru dalam satu query batch.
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

/** Kondisi join bersama untuk membatasi pengecekan stok ke outlet aktif cakupan pengguna. */
function buildLowStockOutletJoin(tenantId: string, outletIds: string[]) {
  return and(
    eq(outlets.tenantId, tenantId),
    eq(outlets.isActive, true),
    inArray(outlets.id, outletIds),
  );
}

/**
 * Klausa WHERE bersama bagi query hitung dan daftar stok menipis.
 * Hanya mengevaluasi item barang aktif dengan `trackStock = true`, dan memakai
 * `COALESCE(..., 0)` agar item yang belum punya baris di `stock_levels` tetap terdeteksi.
 */
function buildLowStockWhereClause(tenantId: string) {
  return and(
    eq(items.tenantId, tenantId),
    eq(items.isActive, true),
    eq(items.type, "barang"),
    eq(items.trackStock, true),
    sql`COALESCE(${stockLevels.quantity}, 0) <= ${LOW_STOCK_THRESHOLD_UNITS}`,
  );
}

/**
 * Menghitung banyaknya item unik yang stoknya menipis di minimal satu outlet cakupan.
 * Memakai ambang global `LOW_STOCK_THRESHOLD_UNITS` karena tabel `items` belum memiliki ambang per item.
 */
async function countLowStockItems(
  ctx: TenantContext,
  outletIds: string[],
): Promise<number> {
  // Pakai COUNT(DISTINCT items.id) agar satu item yang menipis di dua outlet dihitung satu jenis item.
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

/**
 * Mengambil maksimal `DASHBOARD_LOW_STOCK_LIMIT` baris item-outlet dengan stok terendah.
 */
async function fetchLowStockItems(
  ctx: TenantContext,
  outletIds: string[],
): Promise<DashboardLowStockItemDto[]> {
  // Cast eksplisit ke DECIMAL(12,3) supaya pengurutan numerik dan format string konsisten.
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

/**
 * Menghitung jumlah shift berstatus `open` di seluruh outlet cakupan pengguna.
 */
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

/**
 * Mencari shift terbuka paling baru milik pengguna yang sedang login.
 */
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
 *
 * @param ctx Konteks tenant, pengguna, dan peran dari sesi aktif.
 * @param options Pengaturan zona waktu dan status modul aktif tenant (`stock`, `shift`).
 * @returns Kumpulan metrik KPI, tren harian, stok menipis, shift, dan transaksi terbaru.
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
  // Kembalikan struktur kosong lebih awal bila pengguna belum punya outlet aktif
  // (sekaligus mencegah query SQL `IN ()` yang tidak valid).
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

  // Konversi tanggal bisnis lokal menjadi rentang UTC semi-terbuka agar indeks terpakai.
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

  // Eksekusi semua query independen secara paralel; lewati query untuk fitur yang
  // tidak diizinkan oleh RBAC atau sedang dinonaktifkan pada pengaturan modul.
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
