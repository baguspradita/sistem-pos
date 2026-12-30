/**
 * @file Komponen halaman Laporan Penjualan (`/dashboard/reports`).
 *
 * File ini adalah **Client Component** (`"use client"`) yang menyajikan ringkasan KPI,
 * filter preset/rentang tanggal dan outlet, serta 4 tab analisis:
 * - **Ringkasan & Metode Bayar**: rincian metode bayar dan grafik batang tren penjualan harian.
 * - **Per Item**: agregasi item terjual berdasarkan snapshot harga saat transaksi terjadi.
 * - **Per Kategori**: ringkasan kuantitas dan omzet per kategori barang.
 * - **Laporan Shift**: rekonsiliasi modal awal, kas diharapkan, kas fisik, selisih, dan metode bayar.
 *
 * Endpoint API yang digunakan:
 * - `GET /api/reports?dateFrom=...&dateTo=...&reportType=...&outletId=...`: memuat ulang laporan
 *   setiap kali pengguna menekan preset tanggal atau tombol "Terapkan".
 *
 * Konvensi umpan balik pengguna:
 * - Error validasi rentang tanggal dan kegagalan fetch ditampilkan sebagai `<Alert variant="destructive">`
 *   di dalam kartu filter agar tetap terlihat selama laporan lama masih tampil.
 */
"use client";

import {
  AlertCircle,
  AlertTriangle,
  Ban,
  Banknote,
  BarChart3,
  Check,
  Clock,
  CreditCard,
  Download,
  Info,
  Loader2,
  MinusCircle,
  Package,
  Receipt,
  RefreshCw,
  Tag,
  TrendingUp,
  Wallet,
  XCircle,
} from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  formatQuantityDisplay,
  formatReceiptDateTime,
  type ApiErrorPayload,
} from "@/components/pos/pos-types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type {
  PaymentMethodType,
  ShiftStatus,
  TenantTimezone,
} from "@/db/schema.mysql";
import { TIMEZONE_SHORT_LABELS } from "@/lib/constants/business";
import {
  businessDateString,
  DATE_ONLY_PATTERN,
  MAX_BUSINESS_DATE_RANGE_DAYS,
} from "@/lib/datetime";
import { formatRupiah } from "@/lib/money";
import type { ReportsExportPayload } from "@/lib/pdf/export-pdf";
import {
  aggregateSalesTrend,
  getTrendGranularityMeta,
  resolveDefaultTrendGranularity,
  shouldShowXAxisTick,
  type TrendGranularity,
} from "@/lib/report-trend";

/**
 * Opsi outlet untuk dropdown filter cabang pada halaman Laporan Penjualan.
 */
export interface ReportOutletOption {
  /** ID unik outlet. */
  id: string;
  /** Nama outlet yang ditampilkan. */
  name: string;
}

/**
 * Satu baris data laporan shift kasir termasuk rincian penerimaan per metode bayar.
 */
export interface SerializedShiftReportRow {
  /** ID unik shift. */
  id: string;
  /** ID outlet tempat shift berjalan. */
  outletId: string;
  /** Nama outlet tempat shift berjalan. */
  outletName: string;
  /** ID akun kasir pemegang shift. */
  cashierId: string;
  /** Nama kasir pemegang shift. */
  cashierName: string;
  /** Status shift (`open` atau `closed`). */
  status: ShiftStatus;
  /** Modal uang tunai awal saat shift dibuka. */
  openingCash: number;
  /** Estimasi kas fisik yang seharusnya ada di laci (null bila shift masih buka). */
  expectedCash: number | null;
  /** Kas fisik aktual yang dihitung saat tutup shift. */
  actualCash: number | null;
  /** Selisih `actualCash - expectedCash` (negatif = kurang, positif = lebih, 0 = pas). */
  cashDifference: number | null;
  /** Catatan kasir saat menutup shift, bila diisi. */
  closingNote: string | null;
  /** Waktu buka shift (string ISO). */
  openedAt: string;
  /** Waktu tutup shift (string ISO), atau `null` jika masih terbuka. */
  closedAt: string | null;
  /** Agregasi transaksi selesai berdasarkan metode bayar selama shift ini. */
  paymentBreakdown: {
    methodName: string;
    methodType: PaymentMethodType;
    transactionCount: number;
    totalAmount: number;
  }[];
}

/**
 * DTO lengkap respons laporan penjualan dari server maupun `GET /api/reports`.
 */
export interface SerializedBusinessReportDto {
  /** Rentang tanggal bisnis aktif (`YYYY-MM-DD`). */
  range: {
    dateFrom: string;
    dateTo: string;
  };
  /** Zona waktu usaha yang dipakai untuk mengelompokkan tanggal transaksi. */
  timezone: TenantTimezone;
  /** ID outlet terfilter, atau `null` bila mencakup semua outlet. */
  outletId: string | null;
  /** Angka ringkasan KPI utama untuk periode terpilih. */
  summary: {
    completedRevenue: number;
    completedCount: number;
    voidedCount: number;
    voidedTotal: number;
    averageTicket: number;
  };
  /** Titik data omzet dan jumlah transaksi per hari untuk grafik batang dan tabel rincian. */
  dailyTrend: {
    date: string;
    revenue: number;
    transactionCount: number;
  }[];
  /** Ringkasan penerimaan per metode pembayaran. */
  byPaymentMethod: {
    methodName: string;
    methodType: PaymentMethodType;
    transactionCount: number;
    totalAmount: number;
  }[];
  /** Ringkasan penjualan per item (mengikuti snapshot transaksi, bukan harga katalog terbaru). */
  byItem: {
    itemName: string;
    unitName: string;
    unitPrice: number;
    totalQuantity: string;
    totalRevenue: number;
    lineCount: number;
  }[];
  /** Ringkasan penjualan per kategori barang. */
  byCategory: {
    categoryId: string | null;
    categoryName: string;
    totalQuantity: string;
    totalRevenue: number;
    lineCount: number;
  }[];
  /** Daftar shift kasir yang termasuk dalam rentang laporan. */
  shifts: SerializedShiftReportRow[];
}

/**
 * Props awal untuk komponen `ReportsView` dari Server Component.
 */
interface ReportsViewProps {
  /** Daftar outlet yang dapat dipilih pada filter. */
  outlets: ReportOutletOption[];
  /** Data laporan awal hasil render server agar halaman tampil instan tanpa skeleton. */
  initialReport: SerializedBusinessReportDto;
}

type ReportTabKey = "summary" | "items" | "categories" | "shifts";
type PresetKey = "today" | "yesterday" | "last7" | "last30";

// Nilai sentinel dropdown ketika pengguna memilih agregasi seluruh outlet.
const ALL_OUTLETS_VALUE = "__all__";
const MS_PER_DAY = 24 * 60 * 60 * 1000;
// Offset maksimal `dateTo` dari `dateFrom` karena rentang dihitung inklusif (366 hari => +365).
const MAX_DATE_RANGE_OFFSET_DAYS = MAX_BUSINESS_DATE_RANGE_DAYS - 1;
// Selaras dengan batas tahun di `src/lib/datetime.ts` agar aman untuk tipe DATETIME MySQL.
const MIN_DATE_YEAR = 1001;
const MAX_DATE_YEAR = 9998;

const PAYMENT_TYPE_LABELS: Record<PaymentMethodType, string> = {
  cash: "Tunai",
  non_cash: "Non-tunai",
};

const TAB_TRIGGER_ACTIVE_CLASS =
  "data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm";

// Gunakan `timeZone: "UTC"` saat memformat tanggal `YYYY-MM-DD` agar tidak tergeser satu hari
// akibat perbedaan zona waktu lokal browser pengguna.
const DATE_ONLY_DISPLAY_FORMATTER = new Intl.DateTimeFormat("id-ID", {
  timeZone: "UTC",
  day: "2-digit",
  month: "short",
  year: "numeric",
});

const MAX_BAR_VALUES_VISIBLE = 7;
const SCROLLABLE_CHART_THRESHOLD = 18;
const COMPACT_BAR_THRESHOLD = 31;
const MONTHLY_OPTION_THRESHOLD = 120;
const MAX_CHART_X_TICKS = 12;

const MILLION = 1_000_000;
const BILLION = 1_000_000_000;
const THOUSAND = 1_000;

/**
 * Memformat angka desimal ringkas dengan pemisah koma gaya Indonesia (menghapus akhiran `,0`).
 *
 * @param value Angka yang akan disingkat (mis. hasil bagi juta/miliar).
 * @returns String angka ringkas.
 */
function formatCompactDecimal(value: number): string {
  const fixed = value >= 100 ? value.toFixed(0) : value.toFixed(1);
  return fixed.replace(/\.0$/, "").replace(".", ",");
}

/**
 * Menyingkat nominal Rupiah untuk label sumbu Y dan puncak batang grafik (`rb`, `jt`, `M`).
 * Pengecekan ambang `999.95` mencegah hasil pembulatan aneh seperti `"1000 jt"` alih-alih `"1 M"`.
 *
 * @param amount Nominal dalam Rupiah.
 * @returns Label Rupiah ringkas yang mudah dibaca di ruang sempit grafik.
 */
function formatCompactRupiah(amount: number): string {
  if (amount <= 0) {
    return "Rp 0";
  }
  if (amount >= BILLION) {
    return `Rp ${formatCompactDecimal(amount / BILLION)} M`;
  }
  if (amount >= MILLION) {
    const millions = amount / MILLION;
    if (millions >= 999.95) {
      return `Rp ${formatCompactDecimal(amount / BILLION)} M`;
    }
    return `Rp ${formatCompactDecimal(millions)} jt`;
  }
  if (amount >= THOUSAND) {
    const thousands = amount / THOUSAND;
    if (thousands >= 999.95) {
      return `Rp ${formatCompactDecimal(amount / MILLION)} jt`;
    }
    return `Rp ${formatCompactDecimal(thousands)} rb`;
  }
  return formatMoneySafe(amount);
}

/**
 * Memformat nominal ke format Rupiah dengan pembulatan pengaman jika bukan safe integer.
 *
 * @param amount Nominal uang dalam Rupiah.
 * @returns String Rupiah terformat.
 */
function formatMoneySafe(amount: number): string {
  return formatRupiah(Number.isSafeInteger(amount) ? amount : Math.round(amount));
}

/**
 * Menghitung persentase porsi satu metode pembayaran terhadap total pembayaran.
 *
 * @param value Nominal metode pembayaran tertentu.
 * @param total Total seluruh pembayaran pada periode terpilih.
 * @returns String persentase satu desimal dengan koma (mis. `"42,5%"`).
 */
function formatSharePercent(value: number, total: number): string {
  if (total <= 0) {
    return "0,0%";
  }
  const pct = (value / total) * 100;
  return `${pct.toFixed(1).replace(".", ",")}%`;
}

/**
 * Memformat string tanggal `YYYY-MM-DD` menjadi format tanggal lengkap Indonesia (mis. `12 Jan 2026`).
 *
 * @param dateStr String tanggal kalender `YYYY-MM-DD`.
 * @returns Tanggal terformat di UTC agar bebas pergeseran hari.
 */
function formatDateOnlyId(dateStr: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    return dateStr;
  }
  const utcDate = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  );
  return DATE_ONLY_DISPLAY_FORMATTER.format(utcDate);
}

/**
 * Memvalidasi string tanggal `YYYY-MM-DD` secara ketat dan mengembalikan
 * timestamp tengah malam UTC, atau `null` bila format/tahun/kalender tidak valid.
 *
 * @param value String tanggal yang akan divalidasi.
 * @returns Timestamp milidetik tengah malam UTC, atau `null` jika tidak valid.
 */
function parseIsoDateUtcMs(value: string): number | null {
  const match = DATE_ONLY_PATTERN.exec(value);
  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < MIN_DATE_YEAR || year > MAX_DATE_YEAR) {
    return null;
  }

  // Bulan di Date.UTC berbasis 0 (Januari = 0, Desember = 11).
  const utcMidnightMs = Date.UTC(year, month - 1, day);
  const probe = new Date(utcMidnightMs);

  // Deteksi tanggal fiktif yang digeser otomatis oleh JS (mis. 2026-02-31 -> 2026-03-03).
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }

  return utcMidnightMs;
}

/**
 * Menghitung jumlah hari inklusif antara dua tanggal `YYYY-MM-DD` dengan
 * aritmatika UTC agar bebas pergeseran zona waktu lokal browser.
 *
 * @param from Tanggal awal berformat `YYYY-MM-DD`.
 * @param to Tanggal akhir berformat `YYYY-MM-DD`.
 * @returns Jumlah hari inklusif (bisa <= 0 jika `from > to`), atau `null` bila tidak valid.
 */
function getInclusiveDateSpanDays(from: string, to: string): number | null {
  const fromMs = parseIsoDateUtcMs(from);
  const toMs = parseIsoDateUtcMs(to);
  if (fromMs === null || toMs === null) {
    return null;
  }

  // Ditambah 1 karena tanggal awal dan akhir sama-sama masuk rentang laporan.
  return Math.round((toMs - fromMs) / MS_PER_DAY) + 1;
}

/**
 * Menggeser tanggal bisnis `YYYY-MM-DD` sebanyak `deltaDays` hari secara aman.
 * Mengembalikan `undefined` bila input atau hasil berada di luar tahun `1001..9998`.
 *
 * @param value Tanggal awal berformat `YYYY-MM-DD`.
 * @param deltaDays Jumlah hari pergeseran (negatif untuk mundur ke tanggal sebelumnya).
 * @returns Tanggal hasil `YYYY-MM-DD`, atau `undefined` jika tidak valid.
 */
function shiftBusinessDateSafe(
  value: string,
  deltaDays: number,
): string | undefined {
  if (parseIsoDateUtcMs(value) === null || !Number.isSafeInteger(deltaDays)) {
    return undefined;
  }

  const shifted = shiftBusinessDate(value, deltaDays);
  return parseIsoDateUtcMs(shifted) !== null ? shifted : undefined;
}

/**
 * Memvalidasi pasangan rentang tanggal filter laporan dan mengembalikan pesan
 * kesalahan berbahasa Indonesia, atau `null` bila rentang sudah valid.
 *
 * @param from Tanggal awal berformat `YYYY-MM-DD`.
 * @param to Tanggal akhir berformat `YYYY-MM-DD`.
 * @returns Pesan kesalahan validasi, atau `null` jika valid.
 */
function getDateRangeValidationError(from: string, to: string): string | null {
  if (!from || !to) {
    return "Tanggal awal dan tanggal akhir wajib diisi.";
  }

  const spanDays = getInclusiveDateSpanDays(from, to);
  if (spanDays === null) {
    return "Format tanggal tidak valid.";
  }

  if (spanDays <= 0) {
    return "Tanggal awal tidak boleh lebih besar dari tanggal akhir.";
  }

  if (spanDays > MAX_BUSINESS_DATE_RANGE_DAYS) {
    return `Rentang tanggal maksimal ${MAX_BUSINESS_DATE_RANGE_DAYS} hari.`;
  }

  return null;
}

/**
 * Menggeser tanggal bisnis `YYYY-MM-DD` sebanyak `deltaDays` hari memakai aritmatika UTC.
 *
 * @param dateStr Tanggal awal dalam format `YYYY-MM-DD`.
 * @param deltaDays Jumlah hari pergeseran (negatif untuk mundur ke hari sebelumnya).
 * @returns Tanggal baru dalam format `YYYY-MM-DD`.
 */
function shiftBusinessDate(dateStr: string, deltaDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    return dateStr;
  }
  const shifted = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) +
      deltaDays * MS_PER_DAY,
  );
  const year = String(shifted.getUTCFullYear()).padStart(4, "0");
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Menghitung pasangan `dateFrom` dan `dateTo` untuk tombol preset rentang tanggal
 * berdasarkan hari ini pada zona waktu bisnis tenant.
 *
 * @param preset Kode preset (`today`, `yesterday`, `last7`, `last30`).
 * @param timezone Zona waktu bisnis tenant.
 * @returns Rentang tanggal `dateFrom` sampai `dateTo` (`YYYY-MM-DD`).
 */
function resolvePresetRange(
  preset: PresetKey,
  timezone: TenantTimezone,
): { dateFrom: string; dateTo: string } {
  const today = businessDateString(new Date(), timezone);
  switch (preset) {
    case "today":
      return { dateFrom: today, dateTo: today };
    case "yesterday": {
      const yesterday = shiftBusinessDate(today, -1);
      return { dateFrom: yesterday, dateTo: yesterday };
    }
    case "last7":
      return { dateFrom: shiftBusinessDate(today, -6), dateTo: today };
    case "last30":
      return { dateFrom: shiftBusinessDate(today, -29), dateTo: today };
  }
}

/**
 * Baris tabel kosong standar ketika suatu tab laporan belum memiliki data.
 *
 * @param props Jumlah kolom (`colSpan`), ikon, dan pesan kosong.
 * @returns Elemen `TableRow` yang rata tengah.
 */
function ReportEmptyRow({
  colSpan,
  icon,
  message,
}: {
  colSpan: number;
  icon: ReactNode;
  message: string;
}) {
  return (
    <TableRow>
      <TableCell colSpan={colSpan} className="py-10 text-center">
        <div className="flex flex-col items-center justify-center gap-2.5">
          <div
            aria-hidden="true"
            className="inline-flex size-10 items-center justify-center rounded-[10px] bg-secondary text-ink-secondary"
          >
            {icon}
          </div>
          <p className="text-sm text-ink-secondary">{message}</p>
        </div>
      </TableCell>
    </TableRow>
  );
}

/**
 * Merender nilai selisih kas tutup shift beserta badge status (Pas, Kurang, atau Lebih).
 *
 * @param diff Selisih kas (`actualCash - expectedCash`), atau `null` bila shift masih terbuka.
 * @returns Elemen sel tabel untuk kolom selisih.
 */
function renderCashDifference(diff: number | null) {
  if (diff === null) {
    return <span className="text-muted-foreground">-</span>;
  }

  if (diff === 0) {
    return (
      <div className="flex flex-col items-end gap-1">
        <span className="font-semibold text-foreground tabular-nums">
          {formatMoneySafe(0)}
        </span>
        <Badge variant="success">
          <Check className="size-3" strokeWidth={1.75} />
          <span>Pas</span>
        </Badge>
      </div>
    );
  }

  if (diff < 0) {
    return (
      <div className="flex flex-col items-end gap-1">
        <span className="font-semibold text-rose-700 tabular-nums">
          {formatMoneySafe(diff)}
        </span>
        <Badge variant="danger">
          <XCircle className="size-3" strokeWidth={1.75} />
          <span>Kurang</span>
        </Badge>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <span className="font-semibold text-amber-800 tabular-nums">
        +{formatMoneySafe(diff)}
      </span>
      <Badge variant="warning">
        <AlertTriangle className="size-3" strokeWidth={1.75} />
        <span>Lebih</span>
      </Badge>
    </div>
  );
}

const PRESET_OPTIONS: ReadonlyArray<{ key: PresetKey; label: string }> = [
  { key: "today", label: "Hari ini" },
  { key: "yesterday", label: "Kemarin" },
  { key: "last7", label: "7 hari" },
  { key: "last30", label: "30 hari" },
];

/**
 * Komponen utama halaman Laporan Penjualan yang mengelola filter tanggal/outlet,
 * pemanggilan ulang API `GET /api/reports`, kartu KPI, grafik batang tren harian,
 * serta empat tab analisis laporan.
 *
 * @param props Daftar outlet dan data laporan awal dari server.
 * @returns Tampilan laporan penjualan lengkap.
 */
export function ReportsView({
  outlets,
  initialReport,
}: ReportsViewProps) {
  const [report, setReport] =
    useState<SerializedBusinessReportDto>(initialReport);
  const [activeTab, setActiveTab] = useState<ReportTabKey>("summary");
  const [dateFrom, setDateFrom] = useState(initialReport.range.dateFrom);
  const [dateTo, setDateTo] = useState(initialReport.range.dateTo);
  const [outletId, setOutletId] = useState(
    initialReport.outletId ?? ALL_OUTLETS_VALUE,
  );
  const [activePreset, setActivePreset] = useState<PresetKey | null>("today");
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [trendGranularityOverride, setTrendGranularityOverride] =
    useState<TrendGranularity | null>(null);
  const [hideEmptyTrendRows, setHideEmptyTrendRows] = useState<boolean>(false);

  // Kombinasi `AbortController` dan penghitung urut `requestSeqRef` mencegah race condition:
  // respons filter lama yang datang terlambat tidak akan menimpa data filter terbaru.
  const abortControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  /**
   * Mengambil data laporan terbaru dari `GET /api/reports` setelah memvalidasi rentang tanggal.
   *
   * @param params Parameter filter tanggal, outlet, dan tab laporan aktif.
   */
  async function fetchReport(params: {
    nextDateFrom: string;
    nextDateTo: string;
    nextOutletId: string;
    reportType: ReportTabKey;
  }) {
    const validationError = getDateRangeValidationError(
      params.nextDateFrom,
      params.nextDateTo,
    );
    if (validationError) {
      setErrorMessage(validationError);
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const requestSeq = ++requestSeqRef.current;

    setIsLoading(true);
    setErrorMessage(null);

    try {
      const query = new URLSearchParams({
        dateFrom: params.nextDateFrom,
        dateTo: params.nextDateTo,
        reportType: params.reportType,
      });

      if (params.nextOutletId !== ALL_OUTLETS_VALUE) {
        query.set("outletId", params.nextOutletId);
      }

      const response = await fetch(`/api/reports?${query.toString()}`, {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      });

      // Abaikan respons jika sudah ada request yang lebih baru setelah ini.
      if (requestSeq !== requestSeqRef.current) {
        return;
      }

      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ApiErrorPayload;
        setErrorMessage(payload.error ?? "Gagal memuat laporan penjualan.");
        return;
      }

      const payload = (await response.json()) as {
        report: SerializedBusinessReportDto;
      };
      setReport(payload.report);
      setTrendGranularityOverride(null);
      setHideEmptyTrendRows(false);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      if (requestSeq === requestSeqRef.current) {
        setErrorMessage("Tidak dapat terhubung ke server.");
      }
    } finally {
      if (requestSeq === requestSeqRef.current) {
        setIsLoading(false);
      }
    }
  }

  /**
   * Menerapkan salah satu preset tanggal (Hari ini, Kemarin, 7 hari, 30 hari)
   * dan langsung memuat ulang laporan.
   *
   * @param preset Kunci preset tanggal yang diklik pengguna.
   */
  function handlePresetClick(preset: PresetKey) {
    const range = resolvePresetRange(preset, report.timezone);
    setDateFrom(range.dateFrom);
    setDateTo(range.dateTo);
    setActivePreset(preset);
    void fetchReport({
      nextDateFrom: range.dateFrom,
      nextDateTo: range.dateTo,
      nextOutletId: outletId,
      reportType: activeTab,
    });
  }

  /**
   * Memperbarui tanggal awal dan menyesuaikan tanggal akhir otomatis agar rentang
   * tetap valid (tidak terbalik dan tidak melampaui batas maksimum 366 hari).
   *
   * @param nextDateFrom Nilai tanggal awal baru dari input (`YYYY-MM-DD`).
   */
  function handleDateFromChange(nextDateFrom: string) {
    setActivePreset(null);
    setErrorMessage(null);
    setDateFrom(nextDateFrom);

    const spanDays = getInclusiveDateSpanDays(nextDateFrom, dateTo);
    if (spanDays === null) {
      return;
    }

    if (nextDateFrom > dateTo) {
      setDateTo(nextDateFrom);
      return;
    }

    if (spanDays > MAX_BUSINESS_DATE_RANGE_DAYS) {
      const clampedDateTo = shiftBusinessDateSafe(
        nextDateFrom,
        MAX_DATE_RANGE_OFFSET_DAYS,
      );
      if (clampedDateTo) {
        setDateTo(clampedDateTo);
      }
    }
  }

  /**
   * Memperbarui tanggal akhir dan menyesuaikan tanggal awal otomatis agar rentang
   * tetap valid (tidak terbalik dan tidak melampaui batas maksimum 366 hari).
   *
   * @param nextDateTo Nilai tanggal akhir baru dari input (`YYYY-MM-DD`).
   */
  function handleDateToChange(nextDateTo: string) {
    setActivePreset(null);
    setErrorMessage(null);
    setDateTo(nextDateTo);

    const spanDays = getInclusiveDateSpanDays(dateFrom, nextDateTo);
    if (spanDays === null) {
      return;
    }

    if (nextDateTo < dateFrom) {
      setDateFrom(nextDateTo);
      return;
    }

    if (spanDays > MAX_BUSINESS_DATE_RANGE_DAYS) {
      const clampedDateFrom = shiftBusinessDateSafe(
        nextDateTo,
        -MAX_DATE_RANGE_OFFSET_DAYS,
      );
      if (clampedDateFrom) {
        setDateFrom(clampedDateFrom);
      }
    }
  }

  /**
   * Menerapkan filter rentang tanggal manual dan outlet lalu memuat ulang laporan.
   */
  function handleApplyFilter() {
    setActivePreset(null);
    void fetchReport({
      nextDateFrom: dateFrom,
      nextDateTo: dateTo,
      nextOutletId: outletId,
      reportType: activeTab,
    });
  }

  /**
   * Mengambil data ekspor laporan sesuai filter laporan aktif dan tab terbuka,
   * lalu memuat generator PDF secara dinamis agar tidak membebani bundle awal.
   */
  async function handleExportPdf() {
    if (isExportingPdf) {
      return;
    }

    setIsExportingPdf(true);
    try {
      const query = new URLSearchParams({
        dateFrom: report.range.dateFrom,
        dateTo: report.range.dateTo,
        reportType: activeTab,
      });

      if (report.outletId) {
        query.set("outletId", report.outletId);
      }

      const activeOutletName = report.outletId
        ? (outlets.find((outlet) => outlet.id === report.outletId)?.name ??
          null)
        : "Semua outlet";

      const { exportReportPdf, fetchExportJson } = await import(
        "@/lib/pdf/export-pdf"
      );
      const data = await fetchExportJson<ReportsExportPayload>(
        `/api/reports/export?${query.toString()}`,
      );
      const filename = await exportReportPdf({
        ...data,
        reportType: activeTab,
        outletName: activeOutletName,
      });
      toast.success(`Berhasil mengunduh ${filename}`);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Gagal mengekspor PDF laporan penjualan.",
      );
    } finally {
      setIsExportingPdf(false);
    }
  }

  // Nilai turunan dihitung ulang saat render untuk porsi pembayaran dan skala grafik tren.
  const totalPaymentAmount = report.byPaymentMethod.reduce(
    (sum, row) => sum + row.totalAmount,
    0,
  );
  const defaultGranularity = resolveDefaultTrendGranularity(
    report.dailyTrend.length,
  );
  const activeGranularity = trendGranularityOverride ?? defaultGranularity;
  const trend = useMemo(
    () => aggregateSalesTrend(report.dailyTrend, activeGranularity),
    [report.dailyTrend, activeGranularity],
  );
  const trendMeta = getTrendGranularityMeta(trend.granularity);
  const isLongDailyMode =
    trend.granularity === "daily" &&
    report.dailyTrend.length > COMPACT_BAR_THRESHOLD;
  const chartBuckets = useMemo(
    () =>
      isLongDailyMode
        ? trend.buckets.filter(
            (bucket) => bucket.revenue > 0 || bucket.transactionCount > 0,
          )
        : trend.buckets,
    [isLongDailyMode, trend.buckets],
  );
  const showAllBarValues = chartBuckets.length <= MAX_BAR_VALUES_VISIBLE;
  const useScrollableChart =
    chartBuckets.length > SCROLLABLE_CHART_THRESHOLD;
  const useCompactBars = chartBuckets.length > COMPACT_BAR_THRESHOLD;
  const midpointTrendRevenue = Math.round(trend.maxRevenue / 2);
  const hasEmptyTrendRows = useMemo(
    () =>
      trend.buckets.some(
        (bucket) => bucket.revenue === 0 && bucket.transactionCount === 0,
      ),
    [trend.buckets],
  );
  const visibleTableBuckets = useMemo(
    () =>
      hideEmptyTrendRows
        ? trend.buckets.filter(
            (bucket) => bucket.revenue > 0 || bucket.transactionCount > 0,
          )
        : trend.buckets,
    [hideEmptyTrendRows, trend.buckets],
  );
  const granularityOptions: TrendGranularity[] =
    report.dailyTrend.length > MONTHLY_OPTION_THRESHOLD
      ? ["monthly", "weekly", "daily"]
      : ["weekly", "daily"];
  const trendUnitLabel =
    trendMeta.unitNoun.charAt(0).toUpperCase() + trendMeta.unitNoun.slice(1);
  const detailColSpan = trend.granularity === "daily" ? 4 : 5;
  const showOutletColumn = outlets.length > 1;
  const timezoneLabel = TIMEZONE_SHORT_LABELS[report.timezone];
  const dateRangeValidationError = getDateRangeValidationError(dateFrom, dateTo);
  const dateFromMax = parseIsoDateUtcMs(dateTo) !== null ? dateTo : undefined;
  const dateToMin = parseIsoDateUtcMs(dateFrom) !== null ? dateFrom : undefined;
  const dateToMax = shiftBusinessDateSafe(dateFrom, MAX_DATE_RANGE_OFFSET_DAYS);

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            Laporan Penjualan
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Ringkasan omzet, metode bayar, penjualan item, kategori, dan shift
            (zona {timezoneLabel}).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:justify-end">
          <Badge
            variant="outline"
            className="h-7 w-fit border-primary-border bg-primary-soft px-3 text-xs font-semibold text-primary tabular-nums"
          >
            {formatDateOnlyId(report.range.dateFrom)} -{" "}
            {formatDateOnlyId(report.range.dateTo)}
          </Badge>
          <Button
            type="button"
            variant="outline"
            disabled={isExportingPdf}
            onClick={() => void handleExportPdf()}
            className="min-h-11 gap-1.5 border-control-border text-foreground hover:bg-secondary"
          >
            {isExportingPdf ? (
              <Loader2
                className="size-4 animate-spin"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            ) : (
              <Download
                className="size-4"
                strokeWidth={1.75}
                aria-hidden="true"
              />
            )}
            <span>{isExportingPdf ? "Menyiapkan PDF..." : "Ekspor PDF"}</span>
          </Button>
        </div>
      </div>

      {/* Baris Filter Tanggal dan Outlet */}
      <Card className="border border-border shadow-sm">
        <CardContent className="space-y-4">
          <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label="Preset rentang tanggal"
          >
            {PRESET_OPTIONS.map((preset) => {
              const isSelected = activePreset === preset.key;
              return (
                <Button
                  key={preset.key}
                  type="button"
                  variant={isSelected ? "default" : "outline"}
                  onClick={() => handlePresetClick(preset.key)}
                  disabled={isLoading}
                  className={
                    isSelected
                      ? "min-h-11 bg-primary text-primary-foreground hover:bg-primary-hover"
                      : "min-h-11 border-control-border text-foreground hover:bg-secondary"
                  }
                >
                  {preset.label}
                </Button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="report-date-from">Dari Tanggal</Label>
              <Input
                id="report-date-from"
                type="date"
                value={dateFrom}
                max={dateFromMax}
                onChange={(event) => handleDateFromChange(event.target.value)}
                aria-invalid={Boolean(dateRangeValidationError)}
                aria-describedby="report-date-range-hint"
                className="min-h-11 border-control-border bg-card"
              />
            </div>

            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="report-date-to">Sampai Tanggal</Label>
              <Input
                id="report-date-to"
                type="date"
                value={dateTo}
                min={dateToMin}
                max={dateToMax}
                onChange={(event) => handleDateToChange(event.target.value)}
                aria-invalid={Boolean(dateRangeValidationError)}
                aria-describedby="report-date-range-hint"
                className="min-h-11 border-control-border bg-card"
              />
            </div>

            {showOutletColumn ? (
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="report-outlet">Outlet</Label>
                <Select
                  value={outletId}
                  onValueChange={(value) => setOutletId(value)}
                >
                  <SelectTrigger
                    id="report-outlet"
                    className="min-h-11 w-full border-control-border bg-card"
                  >
                    <SelectValue placeholder="Pilih outlet" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_OUTLETS_VALUE}>
                      Semua outlet
                    </SelectItem>
                    {outlets.map((outlet) => (
                      <SelectItem key={outlet.id} value={outlet.id}>
                        {outlet.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}

            <div className="flex items-end gap-2">
              <Button
                type="button"
                onClick={handleApplyFilter}
                disabled={isLoading || Boolean(dateRangeValidationError)}
                className="min-h-11 w-full bg-primary text-primary-foreground hover:bg-primary-hover sm:w-auto"
              >
                {isLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4" />
                )}
                <span>Terapkan</span>
              </Button>
            </div>
          </div>

          <p
            id="report-date-range-hint"
            className={
              dateRangeValidationError
                ? "text-xs text-destructive"
                : "text-xs text-muted-foreground"
            }
          >
            {dateRangeValidationError ??
              `Rentang tanggal maksimal ${MAX_BUSINESS_DATE_RANGE_DAYS} hari.`}
          </p>

          {errorMessage ? (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertTitle>Gagal memuat laporan</AlertTitle>
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
      </Card>

      {/* Grid KPI Utama Asimetris (kartu omzet menonjol di kiri, 3 KPI pendukung di kanan) */}
      <section aria-label="Ringkasan KPI laporan">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border-2 border-primary bg-primary-soft/50 p-5 lg:col-span-5">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-primary">
              <TrendingUp
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-primary"
                strokeWidth={1.75}
              />
              <span>Total Penjualan</span>
            </div>
            <p className="font-mono text-3xl font-bold tracking-tight text-foreground tabular-nums">
              {formatMoneySafe(report.summary.completedRevenue)}
            </p>
            <p className="text-xs text-ink-secondary">
              Hanya transaksi berstatus selesai
            </p>
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-3 lg:col-span-7">
            <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border bg-card p-5">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                <Receipt
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-primary"
                  strokeWidth={1.75}
                />
                <span>Transaksi Selesai</span>
              </div>
              <p className="text-xl font-bold text-foreground tabular-nums xl:text-2xl">
                {report.summary.completedCount}
              </p>
              <p className="text-xs text-ink-secondary">
                Dalam rentang tanggal terpilih
              </p>
            </div>

            <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border bg-card p-5">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                <Wallet
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-primary"
                  strokeWidth={1.75}
                />
                <span>Rata-Rata Transaksi</span>
              </div>
              <p className="text-xl font-bold text-foreground tabular-nums xl:text-2xl">
                {formatMoneySafe(report.summary.averageTicket)}
              </p>
              <p className="text-xs text-ink-secondary">
                Total penjualan dibagi transaksi selesai
              </p>
            </div>

            <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border bg-card p-5">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-rose-700">
                <Ban
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-rose-700"
                  strokeWidth={1.75}
                />
                <span>Transaksi Dibatalkan</span>
              </div>
              <p className="text-xl font-bold text-rose-700 tabular-nums xl:text-2xl">
                {report.summary.voidedCount}
              </p>
              <p className="text-xs text-rose-700 tabular-nums">
                Nominal: {formatMoneySafe(report.summary.voidedTotal)}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Navigasi Tab Laporan (4 tab: ringkasan, item, kategori, shift) */}
      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as ReportTabKey)}
        className="min-w-0 space-y-4"
      >
        <div className="max-w-full overflow-x-auto pb-1">
          <TabsList className="w-max min-w-full sm:w-fit sm:min-w-0">
            <TabsTrigger value="summary" className={TAB_TRIGGER_ACTIVE_CLASS}>
              Ringkasan &amp; Metode Bayar
            </TabsTrigger>
            <TabsTrigger value="items" className={TAB_TRIGGER_ACTIVE_CLASS}>
              Per Item
            </TabsTrigger>
            <TabsTrigger
              value="categories"
              className={TAB_TRIGGER_ACTIVE_CLASS}
            >
              Per Kategori
            </TabsTrigger>
            <TabsTrigger value="shifts" className={TAB_TRIGGER_ACTIVE_CLASS}>
              Laporan Shift
            </TabsTrigger>
          </TabsList>
        </div>

        {/* Tab 1: Ringkasan Metode Bayar dan Grafik Tren Harian */}
        <TabsContent value="summary" className="min-w-0 space-y-4">
          <Card className="border border-border shadow-sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base font-bold text-foreground">
                <BarChart3 className="h-4 w-4 text-primary" />
                <span>Rincian Metode Bayar</span>
              </CardTitle>
              <CardDescription>
                Distribusi penerimaan pembayaran dari transaksi selesai.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Metode</TableHead>
                    <TableHead>Tipe</TableHead>
                    <TableHead className="text-right">Transaksi</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead className="text-right">Porsi %</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.byPaymentMethod.length === 0 ? (
                    <ReportEmptyRow
                      colSpan={5}
                      icon={<CreditCard className="size-5" strokeWidth={1.75} />}
                      message="Belum ada data pembayaran pada rentang tanggal ini."
                    />
                  ) : (
                    report.byPaymentMethod.map((row) => (
                      <TableRow key={`${row.methodName}-${row.methodType}`}>
                        <TableCell className="font-semibold text-foreground">
                          {row.methodName}
                        </TableCell>
                        <TableCell>
                          {row.methodType === "cash" ? (
                            <Badge variant="success">
                              <Banknote className="size-3" strokeWidth={1.75} />
                              <span>{PAYMENT_TYPE_LABELS[row.methodType]}</span>
                            </Badge>
                          ) : (
                            <Badge variant="info">
                              <CreditCard className="size-3" strokeWidth={1.75} />
                              <span>{PAYMENT_TYPE_LABELS[row.methodType]}</span>
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {row.transactionCount}
                        </TableCell>
                        <TableCell className="text-right font-semibold text-foreground tabular-nums">
                          {formatMoneySafe(row.totalAmount)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-ink-secondary">
                          {formatSharePercent(
                            row.totalAmount,
                            totalPaymentAmount,
                          )}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card className="min-w-0 border border-border shadow-sm">
            <CardHeader className="min-w-0">
              <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-1.5">
                  <CardTitle className="text-base font-bold text-foreground">
                    {trendMeta.chartQuestion}
                  </CardTitle>
                  <CardDescription>
                    Satuan Rupiah · Batang gelap menandai puncak (zona{" "}
                    {timezoneLabel}).
                  </CardDescription>
                  {trend.peakBucket ? (
                    <p className="text-xs text-ink-secondary tabular-nums">
                      Puncak: {trend.peakBucket.fullLabel} (
                      {formatMoneySafe(trend.peakBucket.revenue)})
                      {trend.peakTieCount > 1
                        ? ` · +${trend.peakTieCount - 1} ${trendMeta.unitNoun} seri`
                        : ""}
                    </p>
                  ) : null}
                  {isLongDailyMode && chartBuckets.length > 0 ? (
                    <p className="text-xs text-ink-secondary tabular-nums">
                      Menampilkan {chartBuckets.length} hari dengan transaksi
                      dari {trend.totalDays} hari (hari kosong Rp 0
                      disembunyikan).
                    </p>
                  ) : null}
                </div>
                {report.dailyTrend.length > COMPACT_BAR_THRESHOLD ? (
                  <div
                    role="group"
                    aria-label="Skala waktu grafik"
                    className="inline-flex shrink-0 flex-wrap items-center gap-1.5"
                  >
                    {granularityOptions.map((option) => {
                      const isActive = trend.granularity === option;
                      const optionMeta = getTrendGranularityMeta(option);
                      return (
                        <button
                          key={option}
                          type="button"
                          aria-pressed={isActive}
                          onClick={() => {
                            setTrendGranularityOverride(option);
                            if (
                              option === "daily" &&
                              report.dailyTrend.length > COMPACT_BAR_THRESHOLD
                            ) {
                              setHideEmptyTrendRows(true);
                            } else {
                              setHideEmptyTrendRows(false);
                            }
                          }}
                          className={
                            isActive
                              ? "inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-3 text-xs font-semibold text-primary-foreground transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:min-h-9"
                              : "inline-flex min-h-11 items-center justify-center rounded-md border border-border bg-card px-3 text-xs font-medium text-ink-secondary transition-colors outline-none hover:bg-secondary focus-visible:ring-3 focus-visible:ring-ring/50 sm:min-h-9"
                          }
                        >
                          {optionMeta.label}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </CardHeader>
            <CardContent className="min-w-0 space-y-4">
              {chartBuckets.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2.5 py-10 text-center">
                  <div
                    aria-hidden="true"
                    className="inline-flex size-10 items-center justify-center rounded-[10px] bg-secondary text-ink-secondary"
                  >
                    <BarChart3 className="size-5" strokeWidth={1.75} />
                  </div>
                  <p className="text-sm text-ink-secondary">
                    {isLongDailyMode
                      ? "Belum ada hari dengan transaksi pada periode ini."
                      : `Belum ada data tren ${trendMeta.label.toLowerCase()}.`}
                  </p>
                </div>
              ) : (
                <>
                  <div
                    className="flex min-w-0 items-start gap-3"
                    role="region"
                    aria-label={`Grafik batang tren penjualan ${trendMeta.label.toLowerCase()}`}
                  >
                    {/* Label sumbu Y kiri disejajarkan dengan tinggi area batang 192px (h-48) */}
                    <div
                      aria-hidden="true"
                      className="mt-7 flex h-48 shrink-0 flex-col justify-between text-right font-mono text-xs leading-none text-ink-secondary tabular-nums"
                    >
                      <span>{formatCompactRupiah(trend.maxRevenue)}</span>
                      <span>{formatCompactRupiah(midpointTrendRevenue)}</span>
                      <span>Rp 0</span>
                    </div>

                    <div className="min-w-0 flex-1 overflow-x-auto pb-2">
                      <div
                        className={
                          useScrollableChart
                            ? "relative w-max min-w-full px-6 pt-7"
                            : "relative w-max min-w-full px-4 pt-7 sm:px-6"
                        }
                      >
                        {/* Garis bantu horizontal pada posisi 100%, 50%, dan 0% */}
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-x-0 top-7 flex h-48 flex-col justify-between"
                        >
                          <div className="border-t border-dashed border-border" />
                          <div className="border-t border-dashed border-border" />
                          <div className="border-b border-border" />
                        </div>

                        <div
                          className={
                            useScrollableChart
                              ? useCompactBars
                                ? "relative flex items-end justify-between gap-1"
                                : "relative flex items-end justify-between gap-2"
                              : "relative flex items-end justify-between gap-2 sm:gap-3"
                          }
                        >
                          {chartBuckets.map((bucket, index) => {
                            const isPeak =
                              trend.maxRevenue > 0 &&
                              bucket.revenue === trend.maxRevenue;
                            const isFirstPeak =
                              trend.peakBucket?.key === bucket.key;
                            const hasRevenue =
                              trend.maxRevenue > 0 && bucket.revenue > 0;
                            // Beri tinggi minimum 2% untuk omzet > 0 agar batang kecil tetap terlihat.
                            const barHeightPct = hasRevenue
                              ? Math.max(
                                  (bucket.revenue / trend.maxRevenue) * 100,
                                  2,
                                )
                              : 0;
                            const activeDaySuffix =
                              trend.granularity === "daily"
                                ? ""
                                : `, ${bucket.activeDays} hari aktif`;
                            const barAriaLabel = `${bucket.fullLabel}: ${formatMoneySafe(bucket.revenue)} (${bucket.transactionCount} transaksi${activeDaySuffix})`;
                            const showTick = shouldShowXAxisTick(
                              index,
                              chartBuckets.length,
                              useScrollableChart
                                ? MAX_CHART_X_TICKS
                                : chartBuckets.length,
                            );
                            const isLastTick =
                              index === chartBuckets.length - 1;
                            const tickPositionClass =
                              index === 0
                                ? "left-0"
                                : isLastTick
                                  ? "right-0"
                                  : "left-1/2 -translate-x-1/2";

                            return (
                              <div
                                key={bucket.key}
                                className={
                                  useScrollableChart
                                    ? useCompactBars
                                      ? "flex min-w-[10px] flex-1 flex-col items-center"
                                      : "flex min-w-[26px] flex-1 flex-col items-center"
                                    : "flex min-w-[36px] flex-1 flex-col items-center"
                                }
                              >
                                <div
                                  role="img"
                                  aria-label={barAriaLabel}
                                  title={barAriaLabel}
                                  className="relative flex h-48 w-full max-w-14 items-end justify-center"
                                >
                                  {hasRevenue ? (
                                    <div
                                      className={
                                        isPeak
                                          ? "relative w-full max-w-12 rounded-t-sm bg-primary"
                                          : "relative w-full max-w-12 rounded-t-sm bg-chart-2"
                                      }
                                      style={{ height: `${barHeightPct}%` }}
                                    >
                                      {isFirstPeak ? (
                                        <span
                                          aria-hidden="true"
                                          className="absolute -top-6 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap font-mono text-xs font-bold text-primary tabular-nums"
                                        >
                                          {formatCompactRupiah(bucket.revenue)}
                                        </span>
                                      ) : showAllBarValues ? (
                                        <span
                                          aria-hidden="true"
                                          className={
                                            isPeak
                                              ? "absolute -top-6 left-1/2 z-10 hidden -translate-x-1/2 whitespace-nowrap font-mono text-xs font-bold text-primary tabular-nums sm:block"
                                              : "absolute -top-6 left-1/2 hidden -translate-x-1/2 whitespace-nowrap font-mono text-xs font-medium text-ink-secondary tabular-nums sm:block"
                                          }
                                        >
                                          {formatCompactRupiah(bucket.revenue)}
                                        </span>
                                      ) : null}
                                    </div>
                                  ) : (
                                    <div className="h-0.5 w-full max-w-12 rounded-full bg-border" />
                                  )}
                                </div>
                                {useScrollableChart ? (
                                  <div className="relative mt-2 h-4 w-full">
                                    {showTick ? (
                                      <span
                                        className={`absolute top-0 ${tickPositionClass} whitespace-nowrap text-xs text-ink-secondary tabular-nums`}
                                      >
                                        {bucket.label}
                                      </span>
                                    ) : null}
                                  </div>
                                ) : (
                                  <span className="mt-2 whitespace-nowrap text-center text-xs text-ink-secondary tabular-nums">
                                    {bucket.label}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3 text-xs text-ink-secondary">
                    <div className="flex flex-wrap items-center gap-4">
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className="inline-block size-2.5 rounded-xs bg-primary"
                        />
                        <span>{trendUnitLabel} puncak</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className="inline-block size-2.5 rounded-xs bg-chart-2"
                        />
                        <span>{trendUnitLabel} reguler</span>
                      </span>
                    </div>
                    <p className="font-mono text-foreground tabular-nums">
                      Total periode:{" "}
                      <span className="font-bold">
                        {formatMoneySafe(trend.totalRevenue)}
                      </span>{" "}
                      ({trend.totalTransactions} transaksi)
                    </p>
                  </div>

                  {/* Tabel rincian tren dapat dibuka/tutup dengan elemen HTML native `<details>` */}
                  <details className="rounded-lg border border-border bg-secondary/40">
                    <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 px-4 py-2 text-sm font-semibold text-foreground">
                      <span>
                        Lihat tabel rincian {trendMeta.label.toLowerCase()} (
                        {trend.buckets.length} {trendMeta.unitNoun},{" "}
                        {trend.activeDaysTotal} hari aktif dari{" "}
                        {trend.totalDays} hari)
                      </span>
                    </summary>
                    <div className="border-t border-border bg-card p-3">
                      {hasEmptyTrendRows ? (
                        <div className="mb-3 flex items-center justify-end">
                          <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-secondary sm:min-h-9">
                            <input
                              type="checkbox"
                              checked={hideEmptyTrendRows}
                              onChange={(event) =>
                                setHideEmptyTrendRows(event.target.checked)
                              }
                              className="size-4 accent-primary"
                            />
                            <span>
                              Sembunyikan {trendMeta.unitNoun} kosong
                            </span>
                          </label>
                        </div>
                      ) : null}
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>
                              {trendMeta.periodColumnLabel}
                            </TableHead>
                            <TableHead className="text-right">
                              Transaksi
                            </TableHead>
                            {trend.granularity !== "daily" ? (
                              <TableHead className="text-right">
                                Hari Aktif
                              </TableHead>
                            ) : null}
                            <TableHead className="text-right">Omzet</TableHead>
                            <TableHead className="w-[220px]">
                              Proporsi
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {visibleTableBuckets.length === 0 ? (
                            <ReportEmptyRow
                              colSpan={detailColSpan}
                              icon={
                                <BarChart3
                                  className="size-5"
                                  strokeWidth={1.75}
                                />
                              }
                              message={`Tidak ada ${trendMeta.unitNoun} dengan aktivitas pada periode ini.`}
                            />
                          ) : (
                            visibleTableBuckets.map((bucket) => {
                              const barPct =
                                trend.maxRevenue > 0
                                  ? Math.round(
                                      (bucket.revenue / trend.maxRevenue) * 100,
                                    )
                                  : 0;
                              return (
                                <TableRow key={bucket.key}>
                                  <TableCell className="font-medium text-foreground">
                                    {bucket.fullLabel}
                                  </TableCell>
                                  <TableCell className="text-right tabular-nums">
                                    {bucket.transactionCount}
                                  </TableCell>
                                  {trend.granularity !== "daily" ? (
                                    <TableCell className="text-right text-ink-secondary tabular-nums">
                                      {bucket.activeDays}/{bucket.totalDays}
                                    </TableCell>
                                  ) : null}
                                  <TableCell className="text-right font-semibold text-foreground tabular-nums">
                                    {formatMoneySafe(bucket.revenue)}
                                  </TableCell>
                                  <TableCell>
                                    <div className="flex items-center gap-2">
                                      <div
                                        aria-hidden="true"
                                        className="h-2.5 flex-1 overflow-hidden rounded-full bg-secondary"
                                      >
                                        <div
                                          className={
                                            trend.maxRevenue > 0 &&
                                            bucket.revenue === trend.maxRevenue
                                              ? "h-full rounded-full bg-primary"
                                              : "h-full rounded-full bg-chart-2"
                                          }
                                          style={{ width: `${barPct}%` }}
                                        />
                                      </div>
                                      <span className="w-11 text-right text-xs text-ink-secondary tabular-nums">
                                        {barPct}%
                                      </span>
                                    </div>
                                  </TableCell>
                                </TableRow>
                              );
                            })
                          )}
                        </TableBody>
                      </Table>
                    </div>
                  </details>
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 2: Penjualan Per Item (mengikuti snapshot harga dan nama saat transaksi) */}
        <TabsContent value="items" className="min-w-0 space-y-4">
          <Alert variant="info">
            <Info className="size-4" strokeWidth={1.75} />
            <AlertTitle>Data historis mengikuti snapshot transaksi</AlertTitle>
            <AlertDescription>
              Nama item, satuan, dan harga satuan pada tabel ini mengikuti data
              saat transaksi terjadi, sehingga perubahan harga atau nama di
              katalog tidak mengubah histori penjualan.
            </AlertDescription>
          </Alert>

          <Card className="border border-border shadow-sm">
            <CardHeader>
              <CardTitle className="text-base font-bold text-foreground">
                Penjualan Per Item
              </CardTitle>
              <CardDescription>
                Diurutkan dari total penjualan tertinggi.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Nama Item</TableHead>
                    <TableHead>Satuan</TableHead>
                    <TableHead className="text-right">Harga Satuan</TableHead>
                    <TableHead className="text-right">Terjual</TableHead>
                    <TableHead className="text-right">Baris</TableHead>
                    <TableHead className="text-right">Total Penjualan</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.byItem.length === 0 ? (
                    <ReportEmptyRow
                      colSpan={6}
                      icon={<Package className="size-5" strokeWidth={1.75} />}
                      message="Belum ada penjualan item pada rentang tanggal ini."
                    />
                  ) : (
                    report.byItem.map((row) => (
                      <TableRow
                        key={`${row.itemName}-${row.unitName}-${row.unitPrice}`}
                      >
                        <TableCell className="font-semibold text-foreground">
                          {row.itemName}
                        </TableCell>
                        <TableCell className="text-ink-secondary">
                          {row.unitName}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-ink-secondary">
                          {formatMoneySafe(row.unitPrice)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatQuantityDisplay(row.totalQuantity, true)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-ink-secondary">
                          {row.lineCount}
                        </TableCell>
                        <TableCell className="text-right font-semibold text-foreground tabular-nums">
                          {formatMoneySafe(row.totalRevenue)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 3: Penjualan Per Kategori */}
        <TabsContent value="categories" className="min-w-0 space-y-4">
          <Card className="border border-border shadow-sm">
            <CardHeader>
              <CardTitle className="text-base font-bold text-foreground">
                Penjualan Per Kategori
              </CardTitle>
              <CardDescription>
                Ringkasan jumlah terjual dan nilai penjualan berdasarkan
                kategori item.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Kategori</TableHead>
                    <TableHead className="text-right">Terjual</TableHead>
                    <TableHead className="text-right">Baris</TableHead>
                    <TableHead className="text-right">Total Penjualan</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.byCategory.length === 0 ? (
                    <ReportEmptyRow
                      colSpan={4}
                      icon={<Tag className="size-5" strokeWidth={1.75} />}
                      message="Belum ada penjualan per kategori pada rentang tanggal ini."
                    />
                  ) : (
                    report.byCategory.map((row) => (
                      <TableRow key={row.categoryId ?? `none-${row.categoryName}`}>
                        <TableCell className="font-semibold text-foreground">
                          {row.categoryName}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatQuantityDisplay(row.totalQuantity, true)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-ink-secondary">
                          {row.lineCount}
                        </TableCell>
                        <TableCell className="text-right font-semibold text-foreground tabular-nums">
                          {formatMoneySafe(row.totalRevenue)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 4: Laporan Rekonsiliasi Shift Kasir */}
        <TabsContent value="shifts" className="min-w-0 space-y-4">
          <Card className="border border-border shadow-sm">
            <CardHeader>
              <CardTitle className="text-base font-bold text-foreground">
                Laporan Shift Kasir
              </CardTitle>
              <CardDescription>
                Rekonsiliasi modal awal, kas diharapkan, kas fisik, selisih, dan
                metode bayar tiap shift.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    {showOutletColumn ? <TableHead>Outlet</TableHead> : null}
                    <TableHead>Kasir</TableHead>
                    <TableHead>Waktu</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Modal Awal</TableHead>
                    <TableHead className="text-right">Kas Diharapkan</TableHead>
                    <TableHead className="text-right">Kas Fisik</TableHead>
                    <TableHead className="text-right">Selisih</TableHead>
                    <TableHead>Metode Bayar</TableHead>
                    <TableHead>Catatan</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.shifts.length === 0 ? (
                    <ReportEmptyRow
                      colSpan={showOutletColumn ? 10 : 9}
                      icon={<Clock className="size-5" strokeWidth={1.75} />}
                      message="Belum ada data shift pada rentang tanggal ini."
                    />
                  ) : (
                    report.shifts.map((shift) => (
                      <TableRow key={shift.id}>
                        {showOutletColumn ? (
                          <TableCell className="font-semibold text-foreground">
                            {shift.outletName}
                          </TableCell>
                        ) : null}
                        <TableCell className="text-foreground">
                          {shift.cashierName}
                        </TableCell>
                        <TableCell className="text-xs text-ink-secondary">
                          <div className="space-y-0.5">
                            <p>
                              Buka:{" "}
                              {formatReceiptDateTime(
                                shift.openedAt,
                                report.timezone,
                              )}
                            </p>
                            <p className="text-muted-foreground">
                              Tutup:{" "}
                              {shift.closedAt
                                ? formatReceiptDateTime(
                                    shift.closedAt,
                                    report.timezone,
                                  )
                                : "Masih dibuka"}
                            </p>
                          </div>
                        </TableCell>
                        <TableCell>
                          {shift.status === "open" ? (
                            <Badge variant="success">
                              <Check className="size-3" strokeWidth={1.75} />
                              <span>Terbuka</span>
                            </Badge>
                          ) : (
                            <Badge variant="neutral">
                              <MinusCircle
                                className="size-3"
                                strokeWidth={1.75}
                              />
                              <span>Ditutup</span>
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatMoneySafe(shift.openingCash)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {shift.expectedCash !== null
                            ? formatMoneySafe(shift.expectedCash)
                            : "-"}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {shift.actualCash !== null
                            ? formatMoneySafe(shift.actualCash)
                            : "-"}
                        </TableCell>
                        <TableCell className="text-right">
                          {renderCashDifference(shift.cashDifference)}
                        </TableCell>
                        <TableCell>
                          {shift.paymentBreakdown.length === 0 ? (
                            <span className="text-muted-foreground">-</span>
                          ) : (
                            <div className="flex max-w-[240px] flex-wrap gap-1 whitespace-normal">
                              {shift.paymentBreakdown.map((pm) => (
                                <Badge
                                  key={`${shift.id}-${pm.methodName}-${pm.methodType}`}
                                  variant="outline"
                                  className="border-border bg-secondary text-foreground tabular-nums"
                                >
                                  {pm.methodName}:{" "}
                                  {formatMoneySafe(pm.totalAmount)} (
                                  {pm.transactionCount})
                                </Badge>
                              ))}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="max-w-[200px] whitespace-normal text-xs text-ink-secondary">
                          {shift.closingNote?.trim() ? shift.closingNote : "-"}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}