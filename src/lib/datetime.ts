import type { TenantTimezone } from "@/db/schema.mysql";
import { ValidationError } from "@/lib/auth/errors";

export const TIMEZONE_UTC_OFFSETS: Record<TenantTimezone, string> = {
  "Asia/Jakarta": "+07:00",
  "Asia/Makassar": "+08:00",
  "Asia/Jayapura": "+09:00",
};

export const MAX_BUSINESS_DATE_RANGE_DAYS = 366;

export const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MIN_MYSQL_YEAR = 1001;
const MAX_MYSQL_YEAR = 9998;

const dateKeyFormatter = new Map<TenantTimezone, Intl.DateTimeFormat>();

export interface BusinessDateRangeUtc {
  dateFrom: string;
  dateTo: string;
  startUtc: Date;
  endExclusiveUtc: Date;
}

function getDateKeyFormatter(timeZone: TenantTimezone): Intl.DateTimeFormat {
  let formatter = dateKeyFormatter.get(timeZone);
  if (!formatter) {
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

  const utcMidnightMs = Date.UTC(year, month - 1, day);
  const probe = new Date(utcMidnightMs);

  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new ValidationError(`${fieldLabel} bukan tanggal kalender yang valid.`);
  }

  return { normalized: trimmed, utcMidnightMs };
}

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
 */
export function businessDateKey(date: Date, timeZone: TenantTimezone): string {
  const { year, month, day } = getBusinessDateParts(date, timeZone);
  return `${year}${month}${day}`;
}

/**
 * Tanggal bisnis dalam format YYYY-MM-DD mengikuti zona waktu tenant.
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
 */
export function parseBusinessDateRangeToUtc(
  dateFrom: string,
  dateTo: string,
  timeZone: TenantTimezone,
): BusinessDateRangeUtc {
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

  const daySpan = Math.round((to.utcMidnightMs - from.utcMidnightMs) / MS_PER_DAY) + 1;
  if (daySpan > MAX_BUSINESS_DATE_RANGE_DAYS) {
    throw new ValidationError(
      `Rentang tanggal maksimal ${MAX_BUSINESS_DATE_RANGE_DAYS} hari.`,
    );
  }

  const offset = TIMEZONE_UTC_OFFSETS[timeZone];
  const startUtc = new Date(`${from.normalized}T00:00:00.000${offset}`);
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
 */
export function formatReceiptNumber(
  dateKey: string,
  sequence: number,
): string {
  if (!/^\d{8}$/.test(dateKey)) {
    throw new RangeError("Tanggal struk harus berformat YYYYMMDD");
  }
  if (!Number.isSafeInteger(sequence) || sequence < 1) {
    throw new RangeError("Urutan struk harus bilangan bulat positif");
  }

  return `INV-${dateKey}-${String(sequence).padStart(4, "0")}`;
}
