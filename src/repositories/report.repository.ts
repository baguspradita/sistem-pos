/**
 * @file report.repository.ts
 * Repository untuk seluruh query agregasi dan laporan penjualan serta shift kasir.
 *
 * Perhitungan berat (SUM, COUNT, GROUP BY, dan konversi tanggal bisnis) dikerjakan
 * langsung di MySQL agar aplikasi Node.js tidak perlu memuat ribuan baris transaksi
 * ke memori. Seluruh query menjaga kompatibilitas mode `ONLY_FULL_GROUP_BY`, memakai
 * rentang tanggal sargable agar indeks database tetap terpakai, serta dibatasi tenant
 * dan daftar outlet yang boleh dilihat pengguna.
 */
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

/** Batas maksimum baris shift yang diambil dalam satu permintaan laporan shift. */
export const MAX_SHIFTS_REPORT_LIMIT = 100;
/** Batas maksimum baris hasil pengelompokan item atau kategori pada laporan. */
export const MAX_REPORT_GROUP_ROWS = 500;

// Peta offset statis (dalam menit dari UTC) untuk tiga zona waktu Indonesia:
// WIB (+7 jam = 420 menit), WITA (+8 jam = 480 menit), dan WIT (+9 jam = 540 menit).
const TIMEZONE_OFFSET_MINUTES: Record<TenantTimezone, number> = {
  "Asia/Jakarta": 420,
  "Asia/Makassar": 480,
  "Asia/Jayapura": 540,
};

/** Parameter filter dasar yang dipakai bersama oleh seluruh query laporan. */
export interface ReportQueryFilter {
  /** ID tenant pemilik data laporan. */
  tenantId: string;
  /** Daftar ID outlet yang masuk cakupan laporan. */
  outletIds: string[];
  /** Batas awal rentang waktu dalam UTC (inklusif: `>= startUtc`). */
  startUtc: Date;
  /** Batas akhir rentang waktu dalam UTC (eksklusif: `< endExclusiveUtc`). */
  endExclusiveUtc: Date;
}

/** Ringkasan metrik utama penjualan selesai dan penjualan dibatalkan (void). */
export interface SalesSummaryAggRow {
  /** Total omzet dari penjualan berstatus `completed`. */
  completedRevenue: number;
  /** Jumlah transaksi penjualan berstatus `completed`. */
  completedCount: number;
  /** Jumlah transaksi penjualan berstatus `voided`. */
  voidedCount: number;
  /** Total nilai nominal dari penjualan yang dibatalkan. */
  voidedTotal: number;
}

/** Baris agregasi penjualan berdasarkan metode pembayaran. */
export interface PaymentMethodReportRow {
  /** Nama snapshot metode pembayaran saat transaksi terjadi. */
  methodName: string;
  /** Tipe metode pembayaran (tunai atau non-tunai). */
  methodType: PaymentMethodType;
  /** Jumlah transaksi unik yang menggunakan metode ini. */
  transactionCount: number;
  /** Total nominal pembayaran yang terkumpul melalui metode ini. */
  totalAmount: number;
}

/** Baris tren omzet dan jumlah transaksi per tanggal bisnis lokal tenant. */
export interface DailyTrendAggRow {
  /** Tanggal bisnis dalam format `YYYY-MM-DD`. */
  date: string;
  /** Total omzet pada tanggal tersebut. */
  revenue: number;
  /** Jumlah transaksi selesai pada tanggal tersebut. */
  transactionCount: number;
}

/** Baris agregasi penjualan per item berdasarkan snapshot saat transaksi. */
export interface ItemReportRow {
  /** Nama snapshot item pada saat dijual. */
  itemName: string;
  /** Nama snapshot satuan pada saat dijual. */
  unitName: string;
  /** Harga snapshot satuan pada saat dijual. */
  unitPrice: number;
  /** Total kuantitas terjual dalam format string desimal presisi tinggi. */
  totalQuantity: string;
  /** Total omzet (subtotal) yang dihasilkan item ini. */
  totalRevenue: number;
  /** Jumlah baris `sale_items` yang tercakup. */
  lineCount: number;
}

/** Baris agregasi penjualan per kategori katalog saat ini. */
export interface CategoryReportRow {
  /** ID kategori, atau `null` bila item tidak berkategori atau sudah dihapus. */
  categoryId: string | null;
  /** Nama kategori, atau `"Tanpa Kategori"` sebagai label fallback. */
  categoryName: string;
  /** Total kuantitas terjual dalam format string desimal. */
  totalQuantity: string;
  /** Total omzet (subtotal) pada kategori ini. */
  totalRevenue: number;
  /** Jumlah baris `sale_items` dalam kategori ini. */
  lineCount: number;
}

/** Rincian total pembayaran per metode di dalam satu shift kasir. */
export interface ShiftPaymentBreakdownRow {
  /** Nama snapshot metode pembayaran. */
  methodName: string;
  /** Tipe metode pembayaran. */
  methodType: PaymentMethodType;
  /** Jumlah transaksi unik pada shift yang memakai metode ini. */
  transactionCount: number;
  /** Total nominal pembayaran pada metode ini. */
  totalAmount: number;
}

/** Baris laporan satu shift lengkap dengan informasi outlet, kasir, dan rincian pembayaran. */
export interface ShiftReportRow {
  /** ID unik shift. */
  id: string;
  /** ID outlet tempat shift dibuka. */
  outletId: string;
  /** Nama outlet. */
  outletName: string;
  /** ID kasir yang membuka shift. */
  cashierId: string;
  /** Nama kasir. */
  cashierName: string;
  /** Status shift saat ini (`open` atau `closed`). */
  status: ShiftStatus;
  /** Kas modal awal saat shift dibuka. */
  openingCash: number;
  /** Kas seharusnya hasil hitungan sistem saat shift ditutup (`null` bila masih terbuka). */
  expectedCash: number | null;
  /** Kas fisik aktual yang dihitung kasir saat tutup shift (`null` bila masih terbuka). */
  actualCash: number | null;
  /** Selisih `actualCash - expectedCash` (`null` bila masih terbuka). */
  cashDifference: number | null;
  /** Catatan penutupan shift dari kasir (opsional). */
  closingNote: string | null;
  /** Waktu shift dibuka (UTC). */
  openedAt: Date;
  /** Waktu shift ditutup (UTC), atau `null` bila masih terbuka. */
  closedAt: Date | null;
  /** Daftar rincian pembayaran per metode untuk shift ini. */
  paymentBreakdown: ShiftPaymentBreakdownRow[];
}

/**
 * Membangun kondisi filter tenant, outlet, dan rentang tanggal `sales.soldAt`.
 * Menggunakan rentang setengah terbuka (`>= startUtc` dan `< endExclusiveUtc`) tanpa
 * membungkus kolom `soldAt` di dalam fungsi SQL (pola sargable), sehingga MySQL
 * tetap dapat memanfaatkan indeks pada kolom tanggal.
 *
 * @param filter Kriteria tenant, daftar outlet, dan rentang waktu UTC.
 * @returns Ekspresi `AND` Drizzle siap dipakai di klausa `.where(...)`.
 */
function buildSalesRangeConditions(filter: ReportQueryFilter) {
  return and(
    eq(sales.tenantId, filter.tenantId),
    inArray(sales.outletId, filter.outletIds),
    gte(sales.soldAt, filter.startUtc),
    lt(sales.soldAt, filter.endExclusiveUtc),
  );
}

/**
 * Menghitung ringkasan penjualan selesai dan void dalam satu query agregasi kondisional.
 * Teknik `SUM(CASE WHEN ...)` jauh lebih efisien daripada menjalankan empat query
 * terpisah untuk tiap metrik karena database cukup memindai rentang baris sekali saja.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param filter Kriteria tenant, daftar outlet, dan rentang waktu UTC.
 * @returns Ringkasan omzet dan jumlah transaksi completed maupun voided.
 */
export async function getSalesSummaryAgg(
  exec: DbExecutor,
  filter: ReportQueryFilter,
): Promise<SalesSummaryAggRow> {
  // Hindari `IN ()` kosong yang menyebabkan error SQL di MySQL.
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

/**
 * Mengelompokkan total pembayaran transaksi selesai berdasarkan metode pembayaran.
 * Menggunakan snapshot nama metode sehingga riwayat tetap akurat walau nama master berubah.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param filter Kriteria tenant, daftar outlet, dan rentang waktu UTC.
 * @returns Daftar agregasi per metode pembayaran terurut dari nominal terbesar.
 */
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
      // `COUNT(DISTINCT saleId)` mencegah satu transaksi split terhitung ganda
      // apabila ada lebih dari satu baris pembayaran dengan metode yang sama.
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
    // Seluruh kolom non-agregasi masuk `groupBy` agar aman di mode `ONLY_FULL_GROUP_BY`.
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
 * Menghitung agregasi tren penjualan harian langsung di SQL menggunakan offset menit
 * statis milik tenant. Pendekatan ini tetap patuh `ONLY_FULL_GROUP_BY` dan tidak
 * bergantung pada tabel zona waktu bawaan server MySQL (yang kadang tidak terisi).
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param filter Kriteria tenant, daftar outlet, dan rentang waktu UTC.
 * @param timezone Zona waktu bisnis tenant (`Asia/Jakarta`, `Asia/Makassar`, atau `Asia/Jayapura`).
 * @returns Daftar omzet dan jumlah transaksi per tanggal bisnis, terurut kronologis.
 * @throws RangeError bila nilai `timezone` tidak ada pada peta offset resmi.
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
  // Validasi allowlist memakai `Object.hasOwn` sebelum menyisipkan angka ke `sql.raw`
  // agar tidak mungkin terjadi injeksi SQL maupun penggunaan kunci prototipe JS.
  if (!Object.hasOwn(TIMEZONE_OFFSET_MINUTES, timezone)) {
    throw new RangeError(`Zona waktu laporan tidak valid: ${timezone}`);
  }
  // Geser timestamp UTC ke jam lokal tenant sebelum diformat menjadi tanggal `YYYY-MM-DD`.
  // Ekspresi yang sama dipakai di SELECT, GROUP BY, dan ORDER BY agar lolos `ONLY_FULL_GROUP_BY`.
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
    // Batasi jumlah hari hasil query sesuai batas maksimum rentang laporan bisnis.
    .limit(MAX_BUSINESS_DATE_RANGE_DAYS);

  return rows.map((row) => ({
    date: row.date,
    revenue: Number(row.revenue ?? 0),
    transactionCount: Number(row.transactionCount),
  }));
}

/**
 * Mengelompokkan penjualan selesai per item menggunakan snapshot nama, satuan, dan
 * harga saat transaksi terjadi, sehingga perubahan katalog di masa depan tidak
 * merusak akurasi histori laporan (US-11).
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param filter Kriteria tenant, daftar outlet, dan rentang waktu UTC.
 * @returns Daftar laporan item terurut dari omzet tertinggi (dibatasi `MAX_REPORT_GROUP_ROWS`).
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
    // Kelompokkan berdasarkan ketiga snapshot agar item dengan harga berbeda tidak tercampur
    // sekaligus mematuhi aturan `ONLY_FULL_GROUP_BY`.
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

/**
 * Mengelompokkan penjualan selesai berdasarkan kategori katalog item saat ini.
 * Item yang tidak memiliki kategori atau sudah dihapus tetap ditampilkan dalam
 * grup `"Tanpa Kategori"` berkat `LEFT JOIN`.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param filter Kriteria tenant, daftar outlet, dan rentang waktu UTC.
 * @returns Daftar laporan kategori terurut dari omzet tertinggi (dibatasi `MAX_REPORT_GROUP_ROWS`).
 */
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
    // Pakai `leftJoin` agar histori item yang sudah dihapus dari katalog tidak hilang dari total laporan.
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
    // Sertakan `categories.id` bersama `categories.name` agar kategori berbeda dengan nama sama
    // tidak digabung dan query tetap valid di `ONLY_FULL_GROUP_BY`.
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
 * Mengambil daftar shift beserta rincian metode pembayaran dalam dua query terpisah
 * (satu query shift + satu batch query rincian pembayaran) untuk mencegah N+1,
 * guna memenuhi kebutuhan FR-SHF-03.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param filter Kriteria tenant, daftar outlet, dan rentang waktu UTC (`openedAt`).
 * @returns Daftar shift terbaru (maksimal `MAX_SHIFTS_REPORT_LIMIT`) lengkap dengan breakdown pembayaran.
 */
export async function listShiftsReport(
  exec: DbExecutor,
  filter: ReportQueryFilter,
): Promise<ShiftReportRow[]> {
  if (filter.outletIds.length === 0) {
    return [];
  }

  // Query 1: ambil daftar header shift menggunakan rentang tanggal sargable pada `openedAt`.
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
    // Tambahkan `desc(shifts.id)` sebagai tie-breaker agar urutan stabil bila `openedAt` identik.
    .orderBy(desc(shifts.openedAt), desc(shifts.id))
    .limit(MAX_SHIFTS_REPORT_LIMIT);

  if (shiftRows.length === 0) {
    return [];
  }

  // Query 2: ambil seluruh rincian metode pembayaran untuk semua shift sekaligus memakai `inArray`.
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

  // Kelompokkan rincian ke dalam `Map` berdasarkan `shiftId` (kompleksitas O(n))
  // agar tidak perlu mencari ulang memakai `.filter()` di dalam loop (menghindari O(n^2)).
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