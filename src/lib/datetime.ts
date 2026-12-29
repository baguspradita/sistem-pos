/**
 * Utilitas tanggal dan waktu bisnis untuk aplikasi POS UMKM multi-zona waktu.
 *
 * Mengapa modul ini penting bagi pemula:
 * 1. Waktu transaksi disimpan dalam UTC di database, sedangkan laporan dan
 *    nomor struk harus mengikuti tanggal lokal toko (WIB, WITA, atau WIT).
 *    Misalnya, transaksi pukul 06.00 WIB tanggal 11 Desember masih bernilai
 *    10 Desember pukul 23.00 di UTC.
 * 2. Rentang tanggal filter dikonversi menjadi interval UTC setengah terbuka
 *    [startUtc, endExclusiveUtc) agar query MySQL tetap sargable (bisa
 *    memanfaatkan indeks tanpa memanggil fungsi DATE() pada kolom tanggal).
 */

import type { TenantTimezone } from "@/db/schema.mysql";
import { ValidationError } from "@/lib/auth/errors";

/**
 * Pemetaan zona waktu usaha di Indonesia ke offset UTC tetap (tanpa DST).
 */
export const TIMEZONE_UTC_OFFSETS: Record<TenantTimezone, string> = {
  "Asia/Jakarta": "+07:00",
  "Asia/Makassar": "+08:00",
  "Asia/Jayapura": "+09:00",
};

/**
 * Batas maksimum rentang tanggal laporan/filter dalam hari (1 tahun kabisat).
 */
export const MAX_BUSINESS_DATE_RANGE_DAYS = 366;

/**
 * Pola regex ketat untuk tanggal tanpa jam berformat YYYY-MM-DD.
 * Grup tangkap: [1] tahun 4 digit, [2] bulan 2 digit, [3] hari 2 digit.
 */
export const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
// Dibatasi 1001..9998 agar pergeseran offset UTC dan +1 hari tetap aman di tipe DATETIME MySQL.
const MIN_MYSQL_YEAR = 1001;
const MAX_MYSQL_YEAR = 9998;

// Cache formatter Intl per zona waktu supaya tidak dibuat ulang di setiap panggilan.
const dateKeyFormatter = new Map<TenantTimezone, Intl.DateTimeFormat>();

/**
 * Hasil konversi rentang tanggal bisnis lokal ke batas waktu UTC setengah terbuka
 * [startUtc, endExclusiveUtc).
 */
export interface BusinessDateRangeUtc {
  dateFrom: string;
  dateTo: string;
  startUtc: Date;
  endExclusiveUtc: Date;
}

/**
 * Mengambil atau membuat formatter Intl.DateTimeFormat yang sudah di-cache
 * untuk satu zona waktu tenant.
 *
 * @param timeZone Zona waktu IANA milik tenant.
 * @returns Instance Intl.DateTimeFormat siap pakai.
 */
function getDateKeyFormatter(timeZone: TenantTimezone): Intl.DateTimeFormat {
  let formatter = dateKeyFormatter.get(timeZone);
  if (!formatter) {
    // Locale "en-CA" dipilih karena format angkanya stabil dalam urutan tahun-bulan-hari.
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dateKeyFormatter.set(timeZone, formatter);
  }
  return formatter;
}

/**
 * Memecah objek Date menjadi komponen tahun, bulan, dan tanggal menurut zona
 * waktu tenant menggunakan formatToParts agar tidak bergantung pada urutan string locale.
 *
 * @param date Waktu instan (Date) yang akan dibaca.
 * @param timeZone Zona waktu IANA milik tenant.
 * @returns Komponen string year, month, dan day ter-padding nol.
 */
function getBusinessDateParts(
  date: Date,
  timeZone: TenantTimezone,
): { year: string; month: string; day: string } {
  const parts = getDateKeyFormatter(timeZone).formatToParts(date);
  const values = new Map(parts.map((part) => [part.type, part.value]));

  const year = values.get("year");
  const month = values.get("month");
  const day = values.get("day");

  if (!year || !month || !day) {
    throw new RangeError("Tanggal bisnis tidak dapat dihitung");
  }

  return { year, month, day };
}

/**
 * Memvalidasi string tanggal YYYY-MM-DD secara ketat, termasuk menolak tanggal
 * kalender fiktif seperti 2026-02-31.
 *
 * @param raw Input string tanggal dari pengguna/query.
 * @param fieldLabel Label kolom untuk pesan error berbahasa Indonesia.
 * @returns String tanggal yang sudah di-trim beserta timestamp tengah malam UTC-nya.
 */
function parseStrictDateOnly(raw: string, fieldLabel: string): {
  normalized: string;
  utcMidnightMs: number;
} {
  const trimmed = raw.trim();
  const match = DATE_ONLY_PATTERN.exec(trimmed);
  if (!match) {
    throw new ValidationError(
      `Format ${fieldLabel} harus YYYY-MM-DD.`,
    );
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < MIN_MYSQL_YEAR || year > MAX_MYSQL_YEAR) {
    throw new ValidationError(`${fieldLabel} tidak valid.`);
  }

  // Bulan di Date.UTC berbasis 0 (Januari = 0, Desember = 11).
  const utcMidnightMs = Date.UTC(year, month - 1, day);
  const probe = new Date(utcMidnightMs);

  // JavaScript menggeser tanggal tak valid (mis. 31 Feb -> 3 Mar); perbandingan ini mendeteksinya.
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new ValidationError(`${fieldLabel} bukan tanggal kalender yang valid.`);
  }

  return { normalized: trimmed, utcMidnightMs };
}

/**
 * Memformat timestamp milidetik UTC menjadi string kalender YYYY-MM-DD.
 * Memakai getter UTC agar tidak tergeser zona waktu mesin server.
 *
 * @param utcMs Timestamp milidetik (umumnya tengah malam UTC).
 * @returns String tanggal berformat YYYY-MM-DD.
 */
function formatUtcDateParts(utcMs: number): string {
  const date = new Date(utcMs);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Tanggal bisnis dalam format YYYYMMDD mengikuti zona waktu tenant. Struk
 * pukul 06.00 WIB tanggal 11 Desember tidak boleh bertanggal 10 Desember.
 *
 * @param date Objek Date transaksi atau waktu saat ini.
 * @param timeZone Zona waktu IANA milik tenant.
 * @returns Kunci tanggal ringkas berformat YYYYMMDD.
 */
export function businessDateKey(date: Date, timeZone: TenantTimezone): string {
  const { year, month, day } = getBusinessDateParts(date, timeZone);
  return `${year}${month}${day}`;
}

/**
 * Tanggal bisnis dalam format YYYY-MM-DD mengikuti zona waktu tenant.
 *
 * @param date Objek Date yang akan dikonversi.
 * @param timeZone Zona waktu IANA milik tenant.
 * @returns String tanggal lokal berformat YYYY-MM-DD.
 */
export function businessDateString(
  date: Date,
  timeZone: TenantTimezone,
): string {
  const { year, month, day } = getBusinessDateParts(date, timeZone);
  return `${year}-${month}-${day}`;
}

/**
 * Mengonversi rentang tanggal bisnis (inklusif) ke batas UTC setengah terbuka
 * [startUtc, endExclusiveUtc) agar query MySQL tetap sargable tanpa DATE().
 *
 * @param dateFrom Tanggal awal lokal berformat YYYY-MM-DD (inklusif).
 * @param dateTo Tanggal akhir lokal berformat YYYY-MM-DD (inklusif).
 * @param timeZone Zona waktu IANA milik tenant.
 * @returns Rentang tervalidasi beserta batas startUtc dan endExclusiveUtc.
 */
export function parseBusinessDateRangeToUtc(
  dateFrom: string,
  dateTo: string,
  timeZone: TenantTimezone,
): BusinessDateRangeUtc {
  // Object.hasOwn mencegah key bawaan prototype (mis. "toString") lolos sebagai zona waktu.
  if (!Object.hasOwn(TIMEZONE_UTC_OFFSETS, timeZone)) {
    throw new ValidationError("Zona waktu usaha tidak valid.");
  }

  const from = parseStrictDateOnly(dateFrom, "tanggal awal");
  const to = parseStrictDateOnly(dateTo, "tanggal akhir");

  if (from.utcMidnightMs > to.utcMidnightMs) {
    throw new ValidationError(
      "Tanggal awal tidak boleh lebih besar dari tanggal akhir.",
    );
  }

  // Ditambah 1 karena tanggal awal dan akhir sama-sama dihitung (inklusif).
  const daySpan = Math.round((to.utcMidnightMs - from.utcMidnightMs) / MS_PER_DAY) + 1;
  if (daySpan > MAX_BUSINESS_DATE_RANGE_DAYS) {
    throw new ValidationError(
      `Rentang tanggal maksimal ${MAX_BUSINESS_DATE_RANGE_DAYS} hari.`,
    );
  }

  // Tambahkan offset lokal agar ISO string menunjuk pukul 00:00:00.000 di zona waktu tenant.
  const offset = TIMEZONE_UTC_OFFSETS[timeZone];
  const startUtc = new Date(`${from.normalized}T00:00:00.000${offset}`);
  // Batas akhir eksklusif = awal hari berikutnya, supaya seluruh detik pada dateTo ikut tercakup.
  const nextDayStr = formatUtcDateParts(to.utcMidnightMs + MS_PER_DAY);
  const endExclusiveUtc = new Date(`${nextDayStr}T00:00:00.000${offset}`);

  return {
    dateFrom: from.normalized,
    dateTo: to.normalized,
    startUtc,
    endExclusiveUtc,
  };
}

/**
 * Menghasilkan daftar seluruh tanggal kalender YYYY-MM-DD inklusif dalam
 * rentang yang sudah tervalidasi.
 *
 * @param dateFrom Tanggal awal berformat YYYY-MM-DD (inklusif).
 * @param dateTo Tanggal akhir berformat YYYY-MM-DD (inklusif).
 * @returns Array string tanggal berurutan dari dateFrom hingga dateTo.
 */
export function listBusinessDatesInRange(
  dateFrom: string,
  dateTo: string,
): string[] {
  const from = parseStrictDateOnly(dateFrom, "tanggal awal");
  const to = parseStrictDateOnly(dateTo, "tanggal akhir");

  if (from.utcMidnightMs > to.utcMidnightMs) {
    throw new ValidationError(
      "Tanggal awal tidak boleh lebih besar dari tanggal akhir.",
    );
  }

  // Ditambah 1 karena kedua tanggal batas ikut dimasukkan ke dalam daftar.
  const daySpan = Math.round((to.utcMidnightMs - from.utcMidnightMs) / MS_PER_DAY) + 1;
  if (daySpan > MAX_BUSINESS_DATE_RANGE_DAYS) {
    throw new ValidationError(
      `Rentang tanggal maksimal ${MAX_BUSINESS_DATE_RANGE_DAYS} hari.`,
    );
  }

  const dates: string[] = [];
  for (
    let currentMs = from.utcMidnightMs;
    currentMs <= to.utcMidnightMs;
    currentMs += MS_PER_DAY
  ) {
    dates.push(formatUtcDateParts(currentMs));
  }
  return dates;
}

/**
 * Nomor struk harian per outlet. Padding empat digit, dan bila urutan
 * melewati 9999 nomor bertambah panjang, bukan mengulang.
 *
 * @param dateKey Tanggal bisnis ringkas berformat YYYYMMDD.
 * @param sequence Nomor urut transaksi harian (bilangan bulat positif).
 * @returns Nomor struk seperti "INV-20261211-0001".
 */
export function formatReceiptNumber(
  dateKey: string,
  sequence: number,
): string {
  // Validasi tepat 8 digit angka (YYYYMMDD) tanpa karakter tambahan.
  if (!/^\d{8}$/.test(dateKey)) {
    throw new RangeError("Tanggal struk harus berformat YYYYMMDD");
  }
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new RangeError("Urutan struk harus bilangan bulat positif");
  }

  // Urutan 10000 menjadi "10000" (tidak dipotong kembali ke "0000").
  return `INV-${dateKey}-${String(sequence).padStart(4, "0")}`;
}
