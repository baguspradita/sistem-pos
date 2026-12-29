/**
 * @file sale.service.ts
 * Layanan pembacaan riwayat transaksi penjualan dan detail struk POS.
 *
 * Arsitektur berlapis:
 * Route/Action -> `sale.service.ts` -> Repository (`sale`, `payment`, `tenant`)
 *   -> MySQL (operasi baca murni tanpa mutasi).
 *
 * Jaminan keamanan, kinerja, dan keakuratan histori:
 * 1. RBAC: izin `sales:read` (`owner` dan `cashier`).
 * 2. Isolasi multi-tenant dan outlet: daftar transaksi memvalidasi outlet lewat `resolveOutlet`,
 *    dan seluruh query repo memfilter `tenantId`.
 * 3. Anti N+1: `listSales` memuat seluruh pembayaran untuk halaman hasil sekaligus via
 *    `listPaymentsBySaleIds`, lalu mengelompokkannya menggunakan `Map` (O(N)).
 * 4. Akurasi tanggal bisnis: filter tanggal format `YYYY-MM-DD` diterjemahkan ke batas UTC
 *    setengah terbuka `[00:00:00, besok 00:00:00)` mengikuti zona waktu tenant, sedangkan
 *    input ISO 8601 dipakai langsung sebagai batas inklusif.
 * 5. Snapshot historis: detail transaksi mengembalikan snapshot item, satuan, harga,
 *    dan metode pembayaran saat checkout agar struk lama tidak berubah saat katalog diedit.
 */
import { db } from "@/db";
import type {
  PaymentMethodType,
  ReceiptWidth,
  SaleStatus,
  TenantTimezone,
} from "@/db/schema.mysql";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import { MAX_EXPORT_ROWS } from "@/lib/constants/limits";
import {
  DATE_ONLY_PATTERN,
  MAX_BUSINESS_DATE_RANGE_DAYS,
  TIMEZONE_UTC_OFFSETS,
} from "@/lib/datetime";
import { listPaymentsBySale, listPaymentsBySaleIds } from "@/repositories/payment.repository";
import {
  findSaleDetailHeader,
  listSaleItems,
  listSalesWithCashier,
} from "@/repositories/sale.repository";
import {
  findTenantBusinessSettings,
  findTenantReceiptConfig,
} from "@/repositories/tenant.repository";
import { resolveOutlet } from "./outlet-context";
import type { TenantContext } from "./tenant-context";

/** Jumlah baris default yang dikembalikan `listSales` saat `limit` tidak dikirim. */
export const DEFAULT_SALES_LIST_LIMIT = 50;
/** Batas maksimum baris per pemanggilan `listSales` untuk menjaga ukuran respons. */
export const MAX_SALES_LIST_LIMIT = 100;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
// Selaras dengan batas aman DATETIME MySQL di `src/lib/datetime.ts` (offset UTC dan +1 hari tetap valid).
const MIN_MYSQL_YEAR = 1001;
const MAX_MYSQL_YEAR = 9998;

/**
 * Ringkasan satu baris pembayaran yang melekat pada transaksi.
 */
export interface SalePaymentSummaryDto {
  /** ID unik record pembayaran (UUIDv7). */
  id: string;
  /** ID metode pembayaran master, atau `null` bila referensi master sudah tidak ada. */
  paymentMethodId: string | null;
  /** Snapshot nama metode pembayaran saat transaksi terjadi. */
  methodName: string;
  /** Jenis metode pembayaran (`cash` atau non-tunai). */
  methodType: PaymentMethodType;
  /** Nominal yang dibayarkan lewat metode ini. */
  amount: number;
  /** Uang tunai diterima; `null` untuk metode non-tunai. */
  cashReceived: number | null;
  /** Uang kembalian tunai; `null` untuk metode non-tunai. */
  changeAmount: number | null;
  /** Nomor referensi pembayaran eksternal bila ada. */
  referenceNumber: string | null;
}

/**
 * Representasi satu baris transaksi pada daftar riwayat penjualan.
 */
export interface SaleListItemDto {
  /** ID unik transaksi (UUIDv7). */
  id: string;
  /** ID outlet tempat transaksi berlangsung. */
  outletId: string;
  /** ID shift kasir saat transaksi dibuat, atau `null` bila tanpa shift. */
  shiftId: string | null;
  /** ID pengguna kasir pembuat transaksi. */
  cashierId: string;
  /** Nama kasir hasil join dengan tabel `users`. */
  cashierName: string;
  /** Nomor struk harian unik per outlet. */
  receiptNumber: string;
  /** Subtotal sebelum penyesuaian. */
  subtotal: number;
  /** Total akhir transaksi versi server. */
  total: number;
  /** Total yang dikirim klien saat checkout untuk rekonsiliasi. */
  clientTotal: number;
  /** Bernilai `true` bila `clientTotal !== total` saat transaksi terjadi. */
  hasPriceDiscrepancy: boolean;
  /** Status transaksi (`completed` atau `voided`). */
  status: SaleStatus;
  /** Alasan pembatalan jika berstatus `voided`. */
  voidReason: string | null;
  /** ID pengguna yang membatalkan transaksi, atau `null`. */
  voidedBy: string | null;
  /** Waktu transaksi dibatalkan, atau `null`. */
  voidedAt: Date | null;
  /** Waktu transaksi tercatat resmi di server. */
  soldAt: Date;
  /** Waktu baris record dibuat di database. */
  createdAt: Date;
  /** Nama metode pembayaran pertama (terlama) untuk ditampilkan ringkas di tabel. */
  paymentMethodName: string | null;
  /** Tipe metode pembayaran pertama (terlama). */
  paymentMethodType: PaymentMethodType | null;
  /** Daftar lengkap seluruh baris pembayaran pada transaksi ini. */
  payments: SalePaymentSummaryDto[];
}

/**
 * Hasil daftar riwayat transaksi untuk satu outlet aktif.
 */
export interface SaleListResultDto {
  /** ID outlet hasil resolusi yang menjadi filter daftar transaksi. */
  outletId: string;
  /** Daftar transaksi terurut dari yang paling baru. */
  sales: SaleListItemDto[];
}

/**
 * Detail lengkap satu transaksi termasuk item, pembayaran, dan pengaturan struk tenant.
 */
export interface SaleDetailResultDto {
  /** Informasi header transaksi beserta nama outlet, kasir, dan pembatal (jika void). */
  sale: {
    id: string;
    tenantId: string;
    outletId: string;
    outletName: string;
    shiftId: string | null;
    cashierId: string;
    cashierName: string;
    idempotencyKey: string;
    receiptNumber: string;
    subtotal: number;
    total: number;
    clientTotal: number;
    hasPriceDiscrepancy: boolean;
    status: SaleStatus;
    voidReason: string | null;
    voidedBy: string | null;
    voidedByName: string | null;
    voidedAt: Date | null;
    soldAt: Date;
    createdAt: Date;
  };
  /** Daftar snapshot item yang dijual pada transaksi ini. */
  items: {
    id: string;
    itemId: string | null;
    name: string;
    unitName: string;
    unitAllowDecimal: boolean;
    unitPrice: number;
    quantity: string;
    subtotal: number;
  }[];
  /** Daftar snapshot pembayaran beserta waktu pembuatan masing-masing baris. */
  payments: (SalePaymentSummaryDto & { createdAt: Date })[];
  /** Konfigurasi profil dan header/footer toko untuk kebutuhan cetak ulang struk. */
  tenant: {
    name: string;
    address: string | null;
    phone: string | null;
    logoUrl: string | null;
    receiptWidth: ReceiptWidth;
    receiptHeader: string | null;
    receiptFooter: string | null;
  };
}

/**
 * Mem-parse dan memvalidasi tanggal kalender format `YYYY-MM-DD`.
 * Pengecekan ulang via `Date.UTC` mencegah tanggal palsu seperti `2026-02-31`
 * diam-diam bergeser menjadi bulan berikutnya oleh JavaScript.
 *
 * @param raw String tanggal format `YYYY-MM-DD`.
 * @returns Komponen tahun, bulan (1-12), dan tanggal yang sah.
 * @throws {ValidationError} Jika pola atau tanggal kalender tidak valid.
 */
function parseValidatedDateOnly(raw: string): {
  year: number;
  month: number;
  day: number;
} {
  const match = DATE_ONLY_PATTERN.exec(raw);
  if (!match) {
    throw new ValidationError("Format tanggal harus YYYY-MM-DD atau ISO 8601.");
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < MIN_MYSQL_YEAR || year > MAX_MYSQL_YEAR) {
    throw new ValidationError("Tanggal filter tidak valid.");
  }
  const probe = new Date(Date.UTC(year, month - 1, day));

  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new ValidationError("Tanggal filter tidak valid.");
  }

  return { year, month, day };
}

/**
 * Mem-parse string tanggal ISO 8601 dan memastikan tahun UTC-nya aman untuk kolom DATETIME MySQL.
 *
 * @param raw Nilai string timestamp mentah dari parameter query.
 * @param paramName Nama parameter untuk pesan error berbahasa Indonesia.
 * @returns Objek `Date` hasil parsing yang sudah tervalidasi.
 * @throws {ValidationError} Jika format bukan tanggal valid atau tahun di luar `1001..9998`.
 */
function parseValidatedIsoDate(
  raw: string,
  paramName: "dateFrom" | "dateTo",
): Date {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError(`Format parameter ${paramName} tidak valid.`);
  }
  const year = parsed.getUTCFullYear();
  if (year < MIN_MYSQL_YEAR || year > MAX_MYSQL_YEAR) {
    throw new ValidationError(`Tanggal pada parameter ${paramName} tidak valid.`);
  }
  return parsed;
}

/**
 * Mengonversi parameter filter tanggal mentah (`dateFrom` dan `dateTo`) menjadi
 * objek `Date` UTC untuk query SQL `soldAt`.
 *
 * - Format `YYYY-MM-DD`: `dateFrom` mulai `00:00:00` lokal tenant, `dateTo` memakai batas
 *   eksklusif `00:00:00` hari berikutnya agar transaksi hingga `23:59:59.999` tetap masuk.
 * - Format ISO 8601 lengkap: dipakai langsung sebagai batas inklusif.
 *
 * @param dateFromRaw Batas awal mentah (opsional).
 * @param dateToRaw Batas akhir mentah (opsional).
 * @param timezone Zona waktu bisnis tenant untuk offset tanggal tanpa jam.
 * @returns Batas UTC `soldAtFrom`, `soldAtToExclusive`, atau `soldAtToInclusive`.
 * @throws {ValidationError} Jika format tidak valid, tahun di luar batas MySQL,
 *   tanggal mulai melebihi tanggal akhir, atau rentang melebihi `MAX_BUSINESS_DATE_RANGE_DAYS`.
 */
function resolveDateBounds(
  dateFromRaw: string | undefined,
  dateToRaw: string | undefined,
  timezone: TenantTimezone,
): {
  soldAtFrom?: Date;
  soldAtToExclusive?: Date;
  soldAtToInclusive?: Date;
} {
  const offset = TIMEZONE_UTC_OFFSETS[timezone];
  let soldAtFrom: Date | undefined;
  let soldAtToExclusive: Date | undefined;
  let soldAtToInclusive: Date | undefined;

  if (dateFromRaw) {
    if (DATE_ONLY_PATTERN.test(dateFromRaw)) {
      parseValidatedDateOnly(dateFromRaw);
      soldAtFrom = new Date(`${dateFromRaw}T00:00:00.000${offset}`);
    } else {
      soldAtFrom = parseValidatedIsoDate(dateFromRaw, "dateFrom");
    }
  }

  if (dateToRaw) {
    if (DATE_ONLY_PATTERN.test(dateToRaw)) {
      const { year, month, day } = parseValidatedDateOnly(dateToRaw);
      const nextDay = new Date(Date.UTC(year, month - 1, day + 1));
      const nextDateKey = nextDay.toISOString().slice(0, 10);
      soldAtToExclusive = new Date(`${nextDateKey}T00:00:00.000${offset}`);
    } else {
      soldAtToInclusive = parseValidatedIsoDate(dateToRaw, "dateTo");
    }
  }

  const maxRangeMs = MAX_BUSINESS_DATE_RANGE_DAYS * MS_PER_DAY;
  if (soldAtFrom && soldAtToExclusive) {
    const spanMs = soldAtToExclusive.getTime() - soldAtFrom.getTime();
    if (spanMs <= 0) {
      throw new ValidationError(
        "Tanggal mulai tidak boleh melebihi tanggal akhir.",
      );
    }
    if (spanMs > maxRangeMs) {
      throw new ValidationError(
        `Rentang tanggal maksimal ${MAX_BUSINESS_DATE_RANGE_DAYS} hari.`,
      );
    }
  } else if (soldAtFrom && soldAtToInclusive) {
    const spanMs = soldAtToInclusive.getTime() - soldAtFrom.getTime();
    if (spanMs < 0) {
      throw new ValidationError(
        "Tanggal mulai tidak boleh melebihi tanggal akhir.",
      );
    }
    if (spanMs > maxRangeMs) {
      throw new ValidationError(
        `Rentang tanggal maksimal ${MAX_BUSINESS_DATE_RANGE_DAYS} hari.`,
      );
    }
  }

  return { soldAtFrom, soldAtToExclusive, soldAtToInclusive };
}

/** Parameter filter untuk pembacaan daftar maupun ekspor riwayat transaksi. */
export interface ListSalesOptions {
  /** ID outlet target (opsional bila pengguna hanya terdaftar di satu outlet). */
  outletId?: string;
  /** Filter opsional status transaksi (`completed` atau `voided`). */
  status?: SaleStatus;
  /** Batas awal tanggal bisnis (`YYYY-MM-DD`) atau timestamp ISO 8601. */
  dateFrom?: string;
  /** Batas akhir tanggal bisnis (`YYYY-MM-DD`) atau timestamp ISO 8601. */
  dateTo?: string;
  /** Jumlah maksimum baris yang dikembalikan (khusus `listSales`, 1..100). */
  limit?: number;
}

/**
 * Mengambil daftar transaksi beserta rincian pembayarannya secara batch (bebas N+1)
 * dengan batas baris eksplisit yang sudah divalidasi pemanggil.
 *
 * @param ctx Konteks tenant dan peran pengguna yang sudah lolos cek izin `sales:read`.
 * @param options Opsi filter outlet, status, dan rentang tanggal.
 * @param limit Batas maksimum baris hasil query SQL.
 * @returns ID outlet hasil resolusi beserta daftar transaksi dan pembayaran.
 */
async function fetchSalesWithPayments(
  ctx: TenantContext,
  options: Omit<ListSalesOptions, "limit">,
  limit: number,
): Promise<SaleListResultDto> {
  const outletId = await resolveOutlet(ctx, options.outletId);
  const dateFrom = options.dateFrom?.trim() || undefined;
  const dateTo = options.dateTo?.trim() || undefined;

  let bounds: {
    soldAtFrom?: Date;
    soldAtToExclusive?: Date;
    soldAtToInclusive?: Date;
  } = {};

  if (dateFrom || dateTo) {
    let timezone: TenantTimezone = "Asia/Jakarta";
    // Pengaturan zona waktu tenant hanya di-query bila salah satu input memakai tanggal polos YYYY-MM-DD.
    if (
      (dateFrom && DATE_ONLY_PATTERN.test(dateFrom)) ||
      (dateTo && DATE_ONLY_PATTERN.test(dateTo))
    ) {
      const tenant = await findTenantBusinessSettings(db, ctx.tenantId);
      if (!tenant) {
        throw new NotFoundError("Pengaturan usaha tidak ditemukan.");
      }
      timezone = tenant.timezone;
    }
    bounds = resolveDateBounds(dateFrom, dateTo, timezone);
  }

  const saleRows = await listSalesWithCashier(db, {
    tenantId: ctx.tenantId,
    outletId,
    status: options.status,
    ...bounds,
    limit,
  });

  if (saleRows.length === 0) {
    return { outletId, sales: [] };
  }

  // Muat seluruh pembayaran dalam satu query batch lalu indeks dengan Map agar bebas N+1.
  const paymentRows = await listPaymentsBySaleIds(
    db,
    ctx.tenantId,
    saleRows.map((row) => row.id),
  );

  const paymentsBySaleId = new Map<string, SalePaymentSummaryDto[]>();
  for (const payment of paymentRows) {
    const entry: SalePaymentSummaryDto = {
      id: payment.id,
      paymentMethodId: payment.paymentMethodId,
      methodName: payment.methodNameSnapshot,
      methodType: payment.methodType,
      amount: payment.amount,
      cashReceived: payment.cashReceived,
      changeAmount: payment.changeAmount,
      referenceNumber: payment.referenceNumber,
    };
    const existing = paymentsBySaleId.get(payment.saleId);
    if (existing) {
      existing.push(entry);
    } else {
      paymentsBySaleId.set(payment.saleId, [entry]);
    }
  }

  return {
    outletId,
    sales: saleRows.map((sale) => {
      const salePayments = paymentsBySaleId.get(sale.id) ?? [];
      // Repository mengurutkan pembayaran berdasarkan createdAt ASC, sehingga indeks 0 adalah pembayaran utama/pertama.
      const primaryPayment = salePayments[0];
      return {
        id: sale.id,
        outletId: sale.outletId,
        shiftId: sale.shiftId,
        cashierId: sale.cashierId,
        cashierName: sale.cashierName,
        receiptNumber: sale.receiptNumber,
        subtotal: sale.subtotal,
        total: sale.total,
        clientTotal: sale.clientTotal,
        hasPriceDiscrepancy: sale.hasPriceDiscrepancy,
        status: sale.status,
        voidReason: sale.voidReason,
        voidedBy: sale.voidedBy,
        voidedAt: sale.voidedAt,
        soldAt: sale.soldAt,
        createdAt: sale.createdAt,
        paymentMethodName: primaryPayment?.methodName ?? null,
        paymentMethodType: primaryPayment?.methodType ?? null,
        payments: salePayments,
      };
    }),
  };
}

/**
 * Mengambil daftar riwayat transaksi penjualan untuk satu outlet dengan filter status,
 * rentang tanggal, dan batas jumlah baris.
 *
 * @param ctx Konteks tenant dan peran pengguna (`owner` atau `cashier`).
 * @param options Opsi filter (`outletId`, `status`, `dateFrom`, `dateTo`, `limit`).
 * @returns ID outlet hasil resolusi beserta daftar transaksi dan ringkasan pembayarannya.
 * @throws {ForbiddenError} Jika peran tidak memiliki izin `sales:read` atau outlet bukan miliknya.
 * @throws {ValidationError} Jika `limit` di luar `1..100` atau format tanggal tidak valid.
 * @throws {NotFoundError} Jika pengaturan tenant atau outlet aktif tidak ditemukan.
 */
export async function listSales(
  ctx: TenantContext,
  options: ListSalesOptions = {},
): Promise<SaleListResultDto> {
  if (!canAccess(ctx.role, "sales:read")) {
    throw new ForbiddenError(
      "Anda tidak memiliki izin melihat riwayat transaksi.",
    );
  }

  const limit = options.limit ?? DEFAULT_SALES_LIST_LIMIT;
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_SALES_LIST_LIMIT
  ) {
    throw new ValidationError(
      `Parameter limit harus antara 1 dan ${MAX_SALES_LIST_LIMIT}.`,
    );
  }

  return fetchSalesWithPayments(ctx, options, limit);
}

/**
 * Mengambil daftar riwayat transaksi untuk kebutuhan ekspor PDF hingga
 * `MAX_EXPORT_ROWS` baris tanpa mengubah batas `MAX_SALES_LIST_LIMIT` pada
 * endpoint daftar JSON. Memakai resolusi outlet, batas tanggal, dan batch
 * pembayaran `Map` yang sama agar hasil tetap konsisten dan bebas N+1.
 *
 * @param ctx Konteks tenant dan peran pengguna (`owner` atau `cashier`).
 * @param options Opsi filter (`outletId`, `status`, `dateFrom`, `dateTo`).
 * @returns ID outlet hasil resolusi beserta maksimal `MAX_EXPORT_ROWS` transaksi.
 * @throws {ForbiddenError} Jika peran tidak memiliki izin `sales:read` atau outlet bukan miliknya.
 * @throws {ValidationError} Jika format atau rentang tanggal tidak valid.
 * @throws {NotFoundError} Jika pengaturan tenant atau outlet aktif tidak ditemukan.
 */
export async function listSalesForExport(
  ctx: TenantContext,
  options: Omit<ListSalesOptions, "limit"> = {},
): Promise<SaleListResultDto> {
  if (!canAccess(ctx.role, "sales:read")) {
    throw new ForbiddenError(
      "Anda tidak memiliki izin mengekspor riwayat transaksi.",
    );
  }

  return fetchSalesWithPayments(ctx, options, MAX_EXPORT_ROWS);
}

/**
 * Mengambil detail lengkap satu transaksi untuk tampilan riwayat maupun cetak ulang struk.
 * Seluruh data item dan pembayaran diambil dari snapshot historis saat checkout terjadi.
 *
 * @param ctx Konteks tenant dan peran pengguna (`owner` atau `cashier`).
 * @param saleId ID transaksi yang akan dibuka.
 * @returns Header transaksi, daftar item snapshot, daftar pembayaran, dan profil struk tenant.
 * @throws {ForbiddenError} Jika peran tidak memiliki izin `sales:read`.
 * @throws {NotFoundError} Jika transaksi atau pengaturan tenant tidak ditemukan.
 */
export async function getSaleDetail(
  ctx: TenantContext,
  saleId: string,
): Promise<SaleDetailResultDto> {
  if (!canAccess(ctx.role, "sales:read")) {
    throw new ForbiddenError(
      "Anda tidak memiliki izin melihat detail transaksi.",
    );
  }

  const header = await findSaleDetailHeader(db, ctx.tenantId, saleId);
  if (!header) {
    throw new NotFoundError("Transaksi tidak ditemukan.");
  }

  // Ambil item, pembayaran, dan konfigurasi struk secara paralel karena ketiganya independen.
  const [itemRows, paymentRows, tenantConfig] = await Promise.all([
    listSaleItems(db, ctx.tenantId, saleId),
    listPaymentsBySale(db, ctx.tenantId, saleId),
    findTenantReceiptConfig(db, ctx.tenantId),
  ]);

  if (!tenantConfig) {
    throw new NotFoundError("Pengaturan usaha tidak ditemukan.");
  }

  return {
    sale: {
      id: header.id,
      tenantId: header.tenantId,
      outletId: header.outletId,
      outletName: header.outletName,
      shiftId: header.shiftId,
      cashierId: header.cashierId,
      cashierName: header.cashierName,
      idempotencyKey: header.idempotencyKey,
      receiptNumber: header.receiptNumber,
      subtotal: header.subtotal,
      total: header.total,
      clientTotal: header.clientTotal,
      hasPriceDiscrepancy: header.hasPriceDiscrepancy,
      status: header.status,
      voidReason: header.voidReason,
      voidedBy: header.voidedBy,
      voidedByName: header.voidedByName ?? null,
      voidedAt: header.voidedAt,
      soldAt: header.soldAt,
      createdAt: header.createdAt,
    },
    items: itemRows.map((item) => ({
      id: item.id,
      itemId: item.itemId,
      name: item.itemNameSnapshot,
      unitName: item.unitNameSnapshot,
      unitAllowDecimal: item.unitAllowDecimalSnapshot,
      unitPrice: item.priceSnapshot,
      quantity: item.quantity,
      subtotal: item.subtotal,
    })),
    payments: paymentRows.map((payment) => ({
      id: payment.id,
      paymentMethodId: payment.paymentMethodId,
      methodName: payment.methodNameSnapshot,
      methodType: payment.methodType,
      amount: payment.amount,
      cashReceived: payment.cashReceived,
      changeAmount: payment.changeAmount,
      referenceNumber: payment.referenceNumber,
      createdAt: payment.createdAt,
    })),
    tenant: {
      name: tenantConfig.name,
      address: tenantConfig.address,
      phone: tenantConfig.phone,
      logoUrl: tenantConfig.logoUrl,
      receiptWidth: tenantConfig.receiptWidth,
      receiptHeader: tenantConfig.receiptHeader,
      receiptFooter: tenantConfig.receiptFooter,
    },
  };
}