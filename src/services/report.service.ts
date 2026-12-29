/**
 * @file report.service.ts
 * Layanan pelaporan penjualan, tren harian, performa item/kategori, metode bayar, dan shift.
 *
 * Arsitektur berlapis:
 * Route/Action -> `report.service.ts` -> Repository (`@/repositories/report.repository`)
 *   -> Query agregasi SQL di MySQL (aman `ONLY_FULL_GROUP_BY`), ditambah pencatatan
 *   event analytics `report_viewed` untuk laporan penuh.
 *
 * Jaminan keamanan, kinerja, dan akurasi laporan:
 * 1. RBAC: khusus pemegang izin `reports:view` (`owner`).
 * 2. Cakupan outlet: bila `outletId` diminta, divalidasi lewat `resolveOutlet`; jika tidak,
 *    memakai seluruh outlet aktif yang ditugaskan kepada pengguna (atau seluruh outlet aktif
 *    tenant bagi `owner` yang belum punya penugasan spesifik).
 * 3. Zona waktu bisnis: rentang tanggal bisnis lokal tenant dikonversi ke rentang UTC
 *    setengah terbuka `[startUtc, endExclusiveUtc)` agar filter memakai indeks `soldAt`
 *    tanpa fungsi anti-index seperti `DATE(sold_at)`.
 * 4. Efisiensi query: dashboard memakai `getTodaySalesSummary` (1 query agregasi saja),
 *    sedangkan `getBusinessReport` menjalankan 6 query agregasi secara paralel (`Promise.all`)
 *    dan laporan shift memuat rincian metode bayar secara batch (tanpa N+1).
 * 5. Integritas histori: tren harian, item, dan metode bayar memakai data snapshot transaksi
 *    dan hanya menghitung penjualan berstatus `completed` (kecuali metrik void di ringkasan).
 */
import { db } from "@/db";
import type { TenantTimezone } from "@/db/schema.mysql";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import {
  businessDateString,
  listBusinessDatesInRange,
  parseBusinessDateRangeToUtc,
} from "@/lib/datetime";
import { listActiveOutletsByTenant } from "@/repositories/outlet.repository";
import {
  getDailyTrendAgg,
  getSalesByCategoryAgg,
  getSalesByItemAgg,
  getSalesByPaymentMethodAgg,
  getSalesSummaryAgg,
  listShiftsReport,
  type CategoryReportRow,
  type DailyTrendAggRow,
  type ItemReportRow,
  type PaymentMethodReportRow,
  type SalesSummaryAggRow,
  type ShiftReportRow,
} from "@/repositories/report.repository";
import { findTenantBusinessSettings } from "@/repositories/tenant.repository";
import { recordAnalyticsEvent } from "./analytics.service";
import { listUserOutlets, resolveOutlet } from "./outlet-context";
import type { TenantContext } from "./tenant-context";

/** Daftar nilai `reportType` yang diizinkan pada parameter laporan. */
export const ALLOWED_REPORT_TYPES = [
  "summary",
  "items",
  "categories",
  "shifts",
] as const;

/** Tipe union untuk jenis tampilan laporan bisnis. */
export type ReportType = (typeof ALLOWED_REPORT_TYPES)[number];

// Disimpan sebagai ReadonlySet agar validasi whitelist berjalan O(1).
const ALLOWED_REPORT_TYPE_SET: ReadonlySet<string> = new Set(
  ALLOWED_REPORT_TYPES,
);

/**
 * Memvalidasi parameter `reportType` mentah terhadap daftar whitelist yang didukung.
 * String kosong atau `undefined` diperlakukan sebagai tidak diisi agar pemanggil memakai default.
 *
 * @param raw Nilai parameter `reportType` dari query string/request.
 * @returns Nilai `ReportType` yang sudah dinormalisasi huruf kecil, atau `undefined`.
 * @throws {ValidationError} Jika nilai berada di luar `ALLOWED_REPORT_TYPES`.
 */
export function assertValidReportType(
  raw: string | undefined,
): ReportType | undefined {
  if (raw === undefined || raw.trim() === "") {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (!ALLOWED_REPORT_TYPE_SET.has(normalized)) {
    throw new ValidationError("Parameter reportType tidak valid.");
  }
  return normalized as ReportType;
}

/**
 * Parameter filter untuk memuat laporan bisnis.
 */
export interface BusinessReportInput {
  /** Tanggal mulai bisnis (`YYYY-MM-DD`); default ke hari ini di zona waktu tenant. */
  dateFrom?: string;
  /** Tanggal akhir bisnis (`YYYY-MM-DD`); default ke hari ini di zona waktu tenant. */
  dateTo?: string;
  /** Filter satu outlet tertentu; jika kosong, mencakup seluruh outlet dalam cakupan pengguna. */
  outletId?: string;
  /** Tab/jenis laporan yang dibuka (untuk validasi dan metadata analytics). */
  reportType?: string;
  /** Set `false` bila pemanggilan tidak perlu mencatat event `report_viewed` (mis. prefetch/export). */
  recordViewEvent?: boolean;
}

/**
 * Satu titik data harian pada grafik tren penjualan.
 */
export interface DailyTrendPointDto {
  /** Tanggal bisnis dalam format `YYYY-MM-DD`. */
  date: string;
  /** Total omzet penjualan `completed` pada tanggal tersebut. */
  revenue: number;
  /** Jumlah transaksi `completed` pada tanggal tersebut. */
  transactionCount: number;
}

/**
 * Ringkasan performa penjualan dengan tambahan rata-rata nilai per transaksi.
 */
export interface BusinessReportSummaryDto extends SalesSummaryAggRow {
  /** Rata-rata omzet per transaksi selesai (`completedRevenue / completedCount`, dibulatkan). */
  averageTicket: number;
}

/**
 * Payload lengkap laporan bisnis untuk rentang tanggal dan cakupan outlet terpilih.
 */
export interface BusinessReportDto {
  /** Rentang tanggal bisnis yang benar-benar dipakai setelah normalisasi default. */
  range: {
    dateFrom: string;
    dateTo: string;
  };
  /** Zona waktu bisnis tenant yang menjadi acuan pemotongan hari. */
  timezone: TenantTimezone;
  /** ID outlet bila laporan difilter ke satu outlet, atau `null` bila gabungan lintas outlet. */
  outletId: string | null;
  /** Ringkasan omzet, jumlah transaksi selesai/void, dan rata-rata nilai belanja. */
  summary: BusinessReportSummaryDto;
  /** Deret tren harian lengkap tanpa tanggal bolong (hari tanpa transaksi bernilai 0). */
  dailyTrend: DailyTrendPointDto[];
  /** Agregasi penjualan selesai per metode pembayaran. */
  byPaymentMethod: PaymentMethodReportRow[];
  /** Agregasi penjualan selesai per item menggunakan snapshot nama/satuan/harga. */
  byItem: ItemReportRow[];
  /** Agregasi penjualan selesai per kategori (item tanpa kategori masuk "Tanpa Kategori"). */
  byCategory: CategoryReportRow[];
  /** Daftar shift dalam rentang tanggal beserta rincian metode pembayaran per shift. */
  shifts: ShiftReportRow[];
}

/**
 * Mengisi seluruh tanggal dalam rentang agar grafik tren tidak melompati hari tanpa transaksi.
 * Memakai `Map` untuk lookup O(1) sehingga pembentukan array tetap O(N + M), bukan O(N * M).
 *
 * @param dateKeys Daftar lengkap tanggal bisnis (`YYYY-MM-DD`) dalam rentang.
 * @param trendRows Baris hasil agregasi SQL (hanya berisi tanggal yang punya transaksi).
 * @returns Array titik data harian terurut sesuai `dateKeys` dengan nilai `0` untuk hari kosong.
 */
function buildDailyTrend(
  dateKeys: string[],
  trendRows: DailyTrendAggRow[],
): DailyTrendPointDto[] {
  const rowByDate = new Map<string, DailyTrendAggRow>();
  for (const row of trendRows) {
    rowByDate.set(row.date, row);
  }

  return dateKeys.map((dateKey) => {
    const row = rowByDate.get(dateKey);
    return {
      date: dateKey,
      revenue: row?.revenue ?? 0,
      transactionCount: row?.transactionCount ?? 0,
    };
  });
}

/**
 * Menentukan daftar ID outlet yang boleh dibaca pada query laporan.
 *
 * Prioritas cakupan:
 * 1. Jika klien meminta `requestedOutletId`, validasi keanggotaan dan status aktif via `resolveOutlet`.
 * 2. Jika tidak diminta, gunakan semua outlet aktif yang ditugaskan kepada pengguna.
 * 3. Khusus `owner` tanpa penugasan outlet di `user_outlets`, fallback ke semua outlet aktif tenant.
 *
 * @param ctx Konteks tenant dan peran pengguna.
 * @param requestedOutletId ID outlet opsional yang diminta oleh klien.
 * @returns Daftar `outletIds` untuk klausa `IN (...)` dan `scopedOutletId` bila terfilter satu outlet.
 */
async function resolveReportOutletScope(
  ctx: TenantContext,
  requestedOutletId?: string,
): Promise<{ outletIds: string[]; scopedOutletId: string | null }> {
  if (requestedOutletId) {
    const resolvedOutletId = await resolveOutlet(ctx, requestedOutletId);
    return { outletIds: [resolvedOutletId], scopedOutletId: resolvedOutletId };
  }

  const assignedOutlets = await listUserOutlets(ctx);
  if (assignedOutlets.length > 0) {
    return {
      outletIds: assignedOutlets.map((outlet) => outlet.id),
      scopedOutletId: null,
    };
  }

  if (ctx.role === "owner") {
    const tenantOutlets = await listActiveOutletsByTenant(db, ctx.tenantId);
    return {
      outletIds: tenantOutlets.map((outlet) => outlet.id),
      scopedOutletId: null,
    };
  }

  return { outletIds: [], scopedOutletId: null };
}

/**
 * Mengambil ringkasan penjualan hari ini khusus halaman dashboard agar tidak memicu
 * lima query agregasi tambahan (item, kategori, metode bayar, tren, shift).
 *
 * @param ctx Konteks tenant dan peran pengguna (`owner`).
 * @returns Ringkasan penjualan hari ini sesuai zona waktu bisnis tenant beserta `averageTicket`.
 * @throws {ForbiddenError} Jika peran tidak memiliki izin `reports:view`.
 * @throws {NotFoundError} Jika pengaturan usaha tenant tidak ditemukan.
 */
export async function getTodaySalesSummary(
  ctx: TenantContext,
): Promise<BusinessReportSummaryDto> {
  if (!canAccess(ctx.role, "reports:view")) {
    throw new ForbiddenError("Anda tidak memiliki izin melihat laporan.");
  }

  const tenant = await findTenantBusinessSettings(db, ctx.tenantId);
  if (!tenant) {
    throw new NotFoundError("Pengaturan usaha tidak ditemukan.");
  }

  const { outletIds } = await resolveReportOutletScope(ctx);
  const todayBusinessDate = businessDateString(new Date(), tenant.timezone);
  const range = parseBusinessDateRangeToUtc(
    todayBusinessDate,
    todayBusinessDate,
    tenant.timezone,
  );

  const summaryAgg = await getSalesSummaryAgg(db, {
    tenantId: ctx.tenantId,
    outletIds,
    startUtc: range.startUtc,
    endExclusiveUtc: range.endExclusiveUtc,
  });

  const averageTicket =
    // Hindari pembagian nol bila belum ada transaksi selesai pada rentang hari ini.
    summaryAgg.completedCount > 0
      ? Math.round(summaryAgg.completedRevenue / summaryAgg.completedCount)
      : 0;

  return {
    ...summaryAgg,
    averageTicket,
  };
}

/**
 * Memuat laporan bisnis lengkap untuk satu rentang tanggal dan cakupan outlet.
 * Keenam agregasi SQL (ringkasan kondisional, metode bayar, tren harian, item,
 * kategori, dan shift beserta rincian bayar batch) dijalankan paralel via `Promise.all`.
 *
 * @param ctx Konteks tenant dan peran pengguna (`owner`).
 * @param input Filter tanggal, outlet, jenis laporan, dan opsi pencatatan event analytics.
 * @returns Payload lengkap `BusinessReportDto` siap dirender UI atau diekspor.
 * @throws {ForbiddenError} Jika peran tidak memiliki izin `reports:view`.
 * @throws {ValidationError} Jika `reportType` atau rentang tanggal tidak valid.
 * @throws {NotFoundError} Jika pengaturan tenant atau outlet yang diminta tidak ditemukan.
 */
export async function getBusinessReport(
  ctx: TenantContext,
  input: BusinessReportInput = {},
): Promise<BusinessReportDto> {
  if (!canAccess(ctx.role, "reports:view")) {
    throw new ForbiddenError("Anda tidak memiliki izin melihat laporan.");
  }

  const reportType = assertValidReportType(input.reportType) ?? "summary";

  const tenant = await findTenantBusinessSettings(db, ctx.tenantId);
  if (!tenant) {
    throw new NotFoundError("Pengaturan usaha tidak ditemukan.");
  }

  const { outletIds, scopedOutletId } = await resolveReportOutletScope(
    ctx,
    input.outletId,
  );

  const todayBusinessDate = businessDateString(new Date(), tenant.timezone);
  const rawDateFrom = input.dateFrom?.trim() || todayBusinessDate;
  const rawDateTo = input.dateTo?.trim() || todayBusinessDate;
  const range = parseBusinessDateRangeToUtc(
    rawDateFrom,
    rawDateTo,
    tenant.timezone,
  );
  const dateKeys = listBusinessDatesInRange(range.dateFrom, range.dateTo);

  const filter = {
    tenantId: ctx.tenantId,
    outletIds,
    startUtc: range.startUtc,
    endExclusiveUtc: range.endExclusiveUtc,
  };

  // Jalankan seluruh agregasi SQL secara paralel untuk menekan latensi total laporan.
  const [
    summaryAgg,
    byPaymentMethod,
    dailyTrendAgg,
    byItem,
    byCategory,
    shifts,
  ] = await Promise.all([
    getSalesSummaryAgg(db, filter),
    getSalesByPaymentMethodAgg(db, filter),
    getDailyTrendAgg(db, filter, tenant.timezone),
    getSalesByItemAgg(db, filter),
    getSalesByCategoryAgg(db, filter),
    listShiftsReport(db, filter),
  ]);

  // Konversi hasil agregasi tren ke deret tanggal penuh agar hari sepi tetap tampil bernilai 0.
  const dailyTrend = buildDailyTrend(dateKeys, dailyTrendAgg);
  const averageTicket =
    // Hindari pembagian nol bila belum ada transaksi selesai pada rentang tanggal terpilih.
    summaryAgg.completedCount > 0
      ? Math.round(summaryAgg.completedRevenue / summaryAgg.completedCount)
      : 0;

  // Catat telemetry keterbacaan laporan secara default, namun dapat dimatikan untuk panggilan internal/export.
  if (input.recordViewEvent !== false) {
    await recordAnalyticsEvent(db, {
      tenantId: ctx.tenantId,
      eventName: "report_viewed",
      properties: {
        reportType,
        daySpan: dateKeys.length,
      },
    });
  }

  return {
    range: {
      dateFrom: range.dateFrom,
      dateTo: range.dateTo,
    },
    timezone: tenant.timezone,
    outletId: scopedOutletId,
    summary: {
      ...summaryAgg,
      averageTicket,
    },
    dailyTrend,
    byPaymentMethod,
    byItem,
    byCategory,
    shifts,
  };
}