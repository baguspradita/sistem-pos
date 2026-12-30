/**
 * Utilitas pengelompokan (bucketing) waktu untuk grafik dan tabel tren penjualan.
 *
 * Modul ini sengaja dibuat murni tanpa impor Node.js atau database agar aman
 * dijalankan di browser (React Client Component), Node.js (export PDF), dan Vitest.
 * Seluruh perhitungan tanggal memakai UTC penuh supaya tidak pernah tergeser
 * oleh zona waktu lokal perangkat pengguna maupun server.
 */

export type TrendGranularity = "daily" | "weekly" | "monthly";

export interface RawDailyTrendPoint {
  date: string; // YYYY-MM-DD
  revenue: number;
  transactionCount: number;
}

export interface AggregatedTrendBucket {
  key: string;
  label: string;       // short X-axis label (e.g. "12 Jan", "Jan 26")
  fullLabel: string;   // full label for tooltip/table/PDF (e.g. "12 Jan 2026", "12 - 18 Jan 2026", "Januari 2026")
  startDate: string;   // YYYY-MM-DD
  endDate: string;     // YYYY-MM-DD
  revenue: number;
  transactionCount: number;
  activeDays: number;  // count of days with transactionCount > 0 || revenue > 0
  totalDays: number;   // total calendar days in this bucket within the requested range
}

export interface AggregatedSalesTrend {
  granularity: TrendGranularity;
  buckets: AggregatedTrendBucket[];
  totalRevenue: number;
  totalTransactions: number;
  activeDaysTotal: number;
  totalDays: number;
  maxRevenue: number;
  peakBucket: AggregatedTrendBucket | null;
  peakTieCount: number; // number of buckets tied for maxRevenue (> 0)
}

export interface TrendGranularityMeta {
  label: "Harian" | "Mingguan" | "Bulanan";
  sectionTitle: "Tren Harian" | "Tren Mingguan" | "Tren Bulanan";
  chartQuestion:
    | "Bagaimana tren penjualan harian pada periode ini?"
    | "Bagaimana tren penjualan mingguan pada periode ini?"
    | "Bagaimana tren penjualan bulanan pada periode ini?";
  unitNoun: "hari" | "minggu" | "bulan";
  periodColumnLabel: "Tanggal" | "Minggu" | "Bulan";
}

// Batas rentang hari untuk memilih kerapatan grafik bawaan secara otomatis.
const DAILY_MAX_DAYS = 31;
const WEEKLY_MAX_DAYS = 120;
const DEFAULT_MAX_TICKS = 12;

// Pola ketat YYYY-MM-DD: [1] tahun 4 digit, [2] bulan 2 digit, [3] hari 2 digit.
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

// Nama bulan dipakai langsung sebagai array agar tidak bergantung pada varian locale ICU/Node.
const SHORT_MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "Mei",
  "Jun",
  "Jul",
  "Agu",
  "Sep",
  "Okt",
  "Nov",
  "Des",
] as const;

const FULL_MONTH_NAMES = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
] as const;

const TREND_GRANULARITY_META: Record<TrendGranularity, TrendGranularityMeta> = {
  daily: {
    label: "Harian",
    sectionTitle: "Tren Harian",
    chartQuestion: "Bagaimana tren penjualan harian pada periode ini?",
    unitNoun: "hari",
    periodColumnLabel: "Tanggal",
  },
  weekly: {
    label: "Mingguan",
    sectionTitle: "Tren Mingguan",
    chartQuestion: "Bagaimana tren penjualan mingguan pada periode ini?",
    unitNoun: "minggu",
    periodColumnLabel: "Minggu",
  },
  monthly: {
    label: "Bulanan",
    sectionTitle: "Tren Bulanan",
    chartQuestion: "Bagaimana tren penjualan bulanan pada periode ini?",
    unitNoun: "bulan",
    periodColumnLabel: "Bulan",
  },
};

interface ParsedUtcDate {
  normalized: string;
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  utcDate: Date;
}

/**
 * Memecah dan memvalidasi string tanggal YYYY-MM-DD memakai UTC murni.
 * Melempar RangeError bila format salah atau tanggal kalender tidak nyata
 * (contoh: 2026-02-31).
 */
function parseUtcDate(rawDate: string): ParsedUtcDate {
  const trimmed = rawDate.trim();
  const match = DATE_ONLY_PATTERN.exec(trimmed);
  if (!match) {
    throw new RangeError(
      `Format tanggal tren harus YYYY-MM-DD, diterima: "${rawDate}".`,
    );
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  // Bulan pada Date.UTC berbasis 0 (Januari = 0, Desember = 11).
  const utcDate = new Date(Date.UTC(year, month - 1, day));

  // JavaScript menggeser tanggal tak valid (mis. 31 Feb -> 3 Mar); cek ulang komponennya.
  if (
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    throw new RangeError(`Tanggal tren tidak valid: "${rawDate}".`);
  }

  return { normalized: trimmed, year, month, day, utcDate };
}

/**
 * Memformat objek Date UTC menjadi string kalender YYYY-MM-DD.
 */
function formatUtcIsoDate(utcDate: Date): string {
  const year = String(utcDate.getUTCFullYear()).padStart(4, "0");
  const month = String(utcDate.getUTCMonth() + 1).padStart(2, "0");
  const day = String(utcDate.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Menghitung kunci minggu ISO (tanggal Senin awal minggu dalam format YYYY-MM-DD).
 * Pada getUTCDay(), Minggu bernilai 0 sehingga digeser mundur 6 hari.
 */
function getIsoWeekStartKey(parsed: ParsedUtcDate): string {
  const dayOfWeek = parsed.utcDate.getUTCDay();
  const offsetToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const mondayUtc = new Date(
    Date.UTC(parsed.year, parsed.month - 1, parsed.day + offsetToMonday),
  );
  return formatUtcIsoDate(mondayUtc);
}

/**
 * Mengembalikan kunci pengelompokan bucket sesuai granularitas yang dipilih.
 */
function getBucketKey(
  parsed: ParsedUtcDate,
  granularity: TrendGranularity,
): string {
  if (granularity === "daily") {
    return parsed.normalized;
  }
  if (granularity === "weekly") {
    return getIsoWeekStartKey(parsed);
  }
  // Format kunci bulanan: YYYY-MM.
  return parsed.normalized.slice(0, 7);
}

/**
 * Membentuk label pendek (sumbu X) dan label lengkap (tooltip, tabel, PDF)
 * berdasarkan rentang tanggal aktual di dalam sebuah bucket.
 */
function buildBucketLabels(
  granularity: TrendGranularity,
  startDate: string,
  endDate: string,
): { label: string; fullLabel: string } {
  const start = parseUtcDate(startDate);
  const startShortMonth = SHORT_MONTH_NAMES[start.month - 1];

  if (granularity === "daily") {
    return {
      label: `${start.day} ${startShortMonth}`,
      fullLabel: `${start.day} ${startShortMonth} ${start.year}`,
    };
  }

  if (granularity === "monthly") {
    const shortYear = String(start.year).slice(-2).padStart(2, "0");
    const startFullMonth = FULL_MONTH_NAMES[start.month - 1];
    return {
      label: `${startShortMonth} ${shortYear}`,
      fullLabel: `${startFullMonth} ${start.year}`,
    };
  }

  // Untuk mingguan, gunakan tanggal start/end yang sudah terpotong oleh batas periode.
  const end = parseUtcDate(endDate);
  const endShortMonth = SHORT_MONTH_NAMES[end.month - 1];
  const label = `${start.day} ${startShortMonth}`;

  if (start.normalized === end.normalized) {
    return {
      label,
      fullLabel: `${start.day} ${startShortMonth} ${start.year}`,
    };
  }
  if (start.year === end.year && start.month === end.month) {
    return {
      label,
      fullLabel: `${start.day} - ${end.day} ${startShortMonth} ${start.year}`,
    };
  }
  if (start.year === end.year) {
    return {
      label,
      fullLabel: `${start.day} ${startShortMonth} - ${end.day} ${endShortMonth} ${end.year}`,
    };
  }
  return {
    label,
    fullLabel: `${start.day} ${startShortMonth} ${start.year} - ${end.day} ${endShortMonth} ${end.year}`,
  };
}

/**
 * Menentukan granularitas tren bawaan berdasarkan jumlah hari pada rentang laporan.
 *
 * - 1 s.d. 31 hari: "daily" (setiap titik mudah dibaca per hari).
 * - 32 s.d. 120 hari: "weekly" (merangkum 5 s.d. 18 minggu agar grafik tidak sesak).
 * - > 120 hari: "monthly" (merangkum hingga 12 bulan untuk laporan tahunan).
 */
export function resolveDefaultTrendGranularity(
  dayCount: number,
): TrendGranularity {
  if (dayCount <= DAILY_MAX_DAYS) {
    return "daily";
  }
  if (dayCount <= WEEKLY_MAX_DAYS) {
    return "weekly";
  }
  return "monthly";
}

/**
 * Mengambil metadata teks berbahasa Indonesia untuk judul bagian, label sumbu,
 * dan header tabel sesuai granularitas tren.
 */
export function getTrendGranularityMeta(
  granularity: TrendGranularity,
): TrendGranularityMeta {
  return TREND_GRANULARITY_META[granularity];
}

/**
 * Mengelompokkan deret harian menjadi bucket harian, mingguan (ISO Senin-Minggu),
 * atau bulanan dalam satu lintasan O(N) sambil menjaga urutan kronologis.
 *
 * Minggu pertama dan terakhir yang terpotong rentang laporan tetap memakai
 * startDate dan endDate aktual agar tooltip, tabel, serta PDF tidak menyesatkan.
 */
export function aggregateSalesTrend(
  dailyTrend: readonly RawDailyTrendPoint[],
  granularityOverride?: TrendGranularity,
): AggregatedSalesTrend {
  const granularity =
    granularityOverride ?? resolveDefaultTrendGranularity(dailyTrend.length);
  const bucketMap = new Map<string, AggregatedTrendBucket>();

  let totalRevenue = 0;
  let totalTransactions = 0;
  let activeDaysTotal = 0;
  let totalDays = 0;

  for (const point of dailyTrend) {
    const parsed = parseUtcDate(point.date);
    const key = getBucketKey(parsed, granularity);
    const isActive = point.transactionCount > 0 || point.revenue > 0;

    totalRevenue += point.revenue;
    totalTransactions += point.transactionCount;
    totalDays += 1;
    if (isActive) {
      activeDaysTotal += 1;
    }

    const existing = bucketMap.get(key);
    if (!existing) {
      bucketMap.set(key, {
        key,
        label: "",
        fullLabel: "",
        startDate: parsed.normalized,
        endDate: parsed.normalized,
        revenue: point.revenue,
        transactionCount: point.transactionCount,
        activeDays: isActive ? 1 : 0,
        totalDays: 1,
      });
      continue;
    }

    // String ISO YYYY-MM-DD aman dibandingkan secara leksikografis untuk urutan waktu.
    if (parsed.normalized < existing.startDate) {
      existing.startDate = parsed.normalized;
    }
    if (parsed.normalized > existing.endDate) {
      existing.endDate = parsed.normalized;
    }
    existing.revenue += point.revenue;
    existing.transactionCount += point.transactionCount;
    existing.totalDays += 1;
    if (isActive) {
      existing.activeDays += 1;
    }
  }

  const buckets: AggregatedTrendBucket[] = [];
  let maxRevenue = 0;
  let peakBucket: AggregatedTrendBucket | null = null;
  let peakTieCount = 0;

  for (const bucket of bucketMap.values()) {
    const { label, fullLabel } = buildBucketLabels(
      granularity,
      bucket.startDate,
      bucket.endDate,
    );
    bucket.label = label;
    bucket.fullLabel = fullLabel;
    buckets.push(bucket);

    // Puncak hanya dihitung bila ada omzet positif (> 0) agar periode kosong tidak dianggap puncak.
    if (bucket.revenue > maxRevenue) {
      maxRevenue = bucket.revenue;
      peakBucket = bucket;
      peakTieCount = 1;
    } else if (maxRevenue > 0 && bucket.revenue === maxRevenue) {
      peakTieCount += 1;
    }
  }

  return {
    granularity,
    buckets,
    totalRevenue,
    totalTransactions,
    activeDaysTotal,
    totalDays,
    maxRevenue,
    peakBucket,
    peakTieCount,
  };
}

/**
 * Menentukan apakah label sumbu X pada indeks tertentu perlu ditampilkan
 * supaya teks tidak bertumpuk pada grafik dengan banyak bucket.
 *
 * Titik pertama dan terakhir selalu tampil, lalu titik di antaranya diberi jarak
 * merata dan disembunyikan jika terlalu dekat (< step / 2) dengan titik terakhir.
 */
export function shouldShowXAxisTick(
  index: number,
  total: number,
  maxTicks = DEFAULT_MAX_TICKS,
): boolean {
  if (total <= 0 || maxTicks <= 0 || index < 0 || index >= total) {
    return false;
  }
  if (total <= maxTicks) {
    return true;
  }
  if (maxTicks === 1) {
    return index === 0;
  }

  const lastIndex = total - 1;
  if (index === 0 || index === lastIndex) {
    return true;
  }

  const step = Math.ceil(lastIndex / (maxTicks - 1));
  if (index % step !== 0) {
    return false;
  }

  return lastIndex - index >= step / 2;
}
