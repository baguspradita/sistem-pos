/**
 * @file export-pdf.ts
 * Utilitas pembuatan dokumen PDF di sisi klien untuk halaman dashboard bagitaPOS
 * (Riwayat Transaksi, Laporan Bisnis, dan Log Audit).
 *
 * File ini dirancang untuk dimuat secara dinamis (`await import(...)`) hanya saat
 * pengguna menekan tombol "Ekspor PDF", supaya `jspdf` dan `jspdf-autotable` tidak
 * memperbesar bundle awal halaman dashboard.
 *
 * Palet warna editorial minimalis hemat tinta (berbasis `DESIGN.md`):
 * - Tinta utama & header: `#121921`
 * - Latar header tabel: `#f4f6f8`
 * - Garis aksen brand: `#1f3e5a`
 * - Metadata sekunder: `#54616e`
 * - Baris selang-seling: `#fafaf9`
 * - Garis batas horizontal halus: `#e2e6eb`
 * - Latar footer ringkasan: `#eef4f8`
 * - Garis bawah footer: `#cbd5e1`
 */
import { jsPDF } from "jspdf";
import autoTable, { type CellHookData, type RowInput } from "jspdf-autotable";
import type { SerializedAuditLogDto } from "@/components/dashboard/audit-logs-view";
import type { SerializedBusinessReportDto } from "@/components/dashboard/reports-view";
import type { SerializedSaleListItem } from "@/components/dashboard/transactions-types";
import { formatQuantityDisplay } from "@/components/pos/pos-types";
import type {
  PaymentMethodType,
  SaleStatus,
  TenantTimezone,
  UserRole,
} from "@/db/schema.mysql";
import { ROLE_LABELS } from "@/lib/auth/permissions";
import {
  formatAuditIpLabel,
  getAuditActionLabel,
  getAuditEntityLabel,
} from "@/lib/constants/audit-labels";
import { TIMEZONE_SHORT_LABELS } from "@/lib/constants/business";
import { formatRupiah } from "@/lib/money";
import {
  aggregateSalesTrend,
  getTrendGranularityMeta,
} from "@/lib/report-trend";

/** Jenis tab laporan bisnis yang didukung pada ekspor PDF. */
export type ReportExportType = "summary" | "items" | "categories" | "shifts";

/** Bentuk payload JSON dari endpoint `GET /api/sales/export`. */
export interface SalesExportPayload {
  /** Waktu pembuatan respons ekspor dalam format ISO 8601. */
  exportedAt: string;
  /** Zona waktu bisnis usaha untuk menampilkan waktu lokal. */
  timezone: TenantTimezone;
  /** Nama usaha yang dicetak pada header dokumen. */
  tenantName: string;
  /** Nama outlet hasil filter aktif. */
  outletName: string;
  /** Filter yang diterapkan saat mengambil data ekspor. */
  filters: {
    status: SaleStatus | null;
    dateFrom: string | null;
    dateTo: string | null;
  };
  /** Bernilai `true` bila hasil dipotong di batas maksimum 5.000 baris terbaru. */
  truncated: boolean;
  /** Daftar transaksi penjualan terfilter. */
  sales: SerializedSaleListItem[];
}

/** Bentuk payload JSON dari endpoint `GET /api/reports/export` beserta metadata opsional UI. */
export interface ReportsExportPayload {
  /** Waktu pembuatan respons ekspor dalam format ISO 8601. */
  exportedAt: string;
  /** Nama usaha yang dicetak pada header dokumen. */
  tenantName: string;
  /** Data agregasi laporan bisnis lengkap dari server. */
  report: SerializedBusinessReportDto;
  /** Jenis tab laporan yang sedang diekspor (default `"summary"` jika tidak dikirim). */
  reportType?: ReportExportType;
  /** Nama outlet ramah pengguna bila laporan difilter ke satu cabang tertentu. */
  outletName?: string | null;
}

/** Bentuk payload JSON dari endpoint `GET /api/audit-logs/export` beserta label pelaku opsional. */
export interface AuditLogsExportPayload {
  /** Waktu pembuatan respons ekspor dalam format ISO 8601. */
  exportedAt: string;
  /** Zona waktu bisnis usaha untuk menampilkan waktu kejadian. */
  timezone: TenantTimezone;
  /** Nama usaha yang dicetak pada header dokumen. */
  tenantName: string;
  /** Filter yang diterapkan saat mengambil log audit. */
  filters: {
    action: string | null;
    entityType: string | null;
    actorId: string | null;
    dateFrom: string | null;
    dateTo: string | null;
  };
  /** Bernilai `true` bila hasil dipotong di batas maksimum 5.000 baris terbaru. */
  truncated: boolean;
  /** Daftar entri log audit terfilter. */
  logs: SerializedAuditLogDto[];
  /** Label nama pelaku dari dropdown UI agar filter tidak hanya menampilkan UUID mentah. */
  actorLabel?: string | null;
}

/** Parameter pembuatan header dokumen PDF dasar. */
interface BaseDocumentOptions {
  orientation: "portrait" | "landscape";
  title: string;
  tenantName: string;
  subtitle?: string;
  metadataLines: string[];
  exportedAt: string;
  timezone: TenantTimezone;
  logoDataUrl?: string | null;
}

type RgbColor = [number, number, number];

const PDF_COLORS = {
  inkPrimary: [18, 25, 33] as RgbColor,
  headerBg: [244, 246, 248] as RgbColor,
  headerText: [18, 25, 33] as RgbColor,
  accent: [31, 62, 90] as RgbColor,
  accentRule: [31, 62, 90] as RgbColor,
  muted: [84, 97, 110] as RgbColor,
  zebra: [250, 250, 249] as RgbColor,
  border: [226, 230, 235] as RgbColor,
  footBorderBottom: [203, 213, 225] as RgbColor,
  accentSoft: [238, 244, 248] as RgbColor,
  dangerText: [190, 18, 60] as RgbColor,
  white: [255, 255, 255] as RgbColor,
};

const PDF_MARGIN = {
  left: 12,
  right: 12,
  top: 14,
  bottom: 16,
};

const HEAD_BOTTOM_LINE_WIDTH_MM = 0.45;
const BODY_BOTTOM_LINE_WIDTH_MM = 0.15;
const FOOT_TOP_LINE_WIDTH_MM = 0.35;
const FOOT_BOTTOM_LINE_WIDTH_MM = 0.2;

const METADATA_COL_GAP_MM = 6;
const METADATA_FONT_SIZE = 8;
const METADATA_LINE_HEIGHT_MM = 4.1;

const KPI_CARD_COUNT = 4;
const KPI_CARD_GAP_MM = 3;
const KPI_CARD_HEIGHT_MM = 17;
const KPI_CARD_RADIUS_MM = 1.5;
const KPI_CARD_BORDER_WIDTH_MM = 0.2;
const KPI_CARD_PADDING_X_MM = 3;
const KPI_LABEL_FONT_SIZE = 6.5;
const KPI_VALUE_FONT_SIZE = 10.5;
const KPI_VALUE_MIN_FONT_SIZE = 8;
const KPI_SUB_FONT_SIZE = 6.5;

const WORDMARK_RESERVE_MM = 36;
const BRAND_LOGO_PATH = "/logo-bagita-pos.png";
const BRAND_LOGO_PIXEL_WIDTH = 550;
const BRAND_LOGO_PIXEL_HEIGHT = 128;
const BRAND_LOGO_WIDTH_MM = 32;
const BRAND_LOGO_HEIGHT_MM =
  (BRAND_LOGO_WIDTH_MM * BRAND_LOGO_PIXEL_HEIGHT) / BRAND_LOGO_PIXEL_WIDTH;
// Menyejajarkan baseline teks "bagita POS" di dalam aset 550x128 dengan baseline judul 15pt.
const BRAND_LOGO_TOP_OFFSET_MM = 5.5;
const FOOTER_LINE_OFFSET_MM = 12;
const FOOTER_TEXT_OFFSET_MM = 8;
const SECTION_GAP_MM = 7;
const MIN_SECTION_HEIGHT_MM = 26;
const BRAND_WORDMARK = "bagitaPOS";
const ALL_OUTLETS_LABEL = "Semua outlet";
const DEFAULT_FOOTER_TEXT = "Dokumen dihasilkan oleh bagitaPOS";
const TRUNCATED_WARNING_TEXT =
  "Menampilkan 5.000 baris terbaru. Persempit filter tanggal untuk data lebih spesifik.";

const REPORT_TYPE_LABELS: Record<ReportExportType, string> = {
  summary: "Ringkasan & Metode Bayar",
  items: "Penjualan Per Item",
  categories: "Penjualan Per Kategori",
  shifts: "Laporan Shift Kasir",
};

const REPORT_FILENAME_SLUGS: Record<ReportExportType, string> = {
  summary: "Ringkasan-Laporan-Bisnis",
  items: "Laporan-Penjualan-Item",
  categories: "Laporan-Penjualan-Kategori",
  shifts: "Laporan-Rekap-Shift",
};

const ISO_DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const PAYMENT_TYPE_LABELS: Record<PaymentMethodType, string> = {
  cash: "Tunai",
  non_cash: "Non-tunai",
};

const SALE_STATUS_LABELS: Record<SaleStatus, string> = {
  completed: "Selesai",
  voided: "Dibatalkan",
};

const INTEGER_FORMATTER = new Intl.NumberFormat("id-ID", {
  maximumFractionDigits: 0,
});

// Cache formatter per zona waktu agar tidak dibuat ulang untuk ribuan baris ekspor.
const dateTimeFormatterCache = new Map<TenantTimezone, Intl.DateTimeFormat>();

// Memoize hanya pembacaan logo yang berhasil agar kegagalan sementara bisa dicoba ulang.
let cachedBrandLogoPromise: Promise<string | null> | null = null;

/**
 * Memuat logo brand `bagitaPOS` dari `public/logo-bagita-pos.png` sebagai Data URL PNG.
 *
 * @returns Data URL PNG (`data:image/png;base64,...`) atau `null` bila gagal atau di luar browser.
 */
function loadBrandLogoDataUrl(): Promise<string | null> {
  if (
    typeof window === "undefined" ||
    typeof fetch !== "function" ||
    typeof FileReader === "undefined"
  ) {
    return Promise.resolve(null);
  }

  if (!cachedBrandLogoPromise) {
    const requestPromise = (async (): Promise<string | null> => {
      try {
        const response = await fetch(BRAND_LOGO_PATH, {
          cache: "force-cache",
        });
        const contentType = response.headers.get("content-type") ?? "";
        if (!response.ok || !contentType.toLowerCase().includes("image/png")) {
          return null;
        }

        const blob = await response.blob();
        return await new Promise<string | null>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => {
            resolve(
              typeof reader.result === "string" &&
                reader.result.startsWith("data:image/png;base64,")
                ? reader.result
                : null,
            );
          };
          reader.onerror = () => resolve(null);
          reader.onabort = () => resolve(null);
          reader.readAsDataURL(blob);
        });
      } catch {
        return null;
      }
    })().then((result) => {
      if (result === null && cachedBrandLogoPromise === requestPromise) {
        cachedBrandLogoPromise = null;
      }
      return result;
    });

    cachedBrandLogoPromise = requestPromise;
  }

  return cachedBrandLogoPromise;
}

/**
 * Mengambil formatter `Intl.DateTimeFormat("en-CA", { hourCycle: "h23" })` per zona waktu tenant.
 *
 * @param timezone Zona waktu IANA milik usaha.
 * @returns Instance formatter 24 jam stabil lintas browser.
 */
function getPdfDateTimeFormatter(timezone: TenantTimezone): Intl.DateTimeFormat {
  let formatter = dateTimeFormatterCache.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    dateTimeFormatterCache.set(timezone, formatter);
  }
  return formatter;
}

/**
 * Memecah stempel waktu ISO menjadi komponen `YYYY-MM-DD HH:mm:ss` pada zona waktu usaha.
 *
 * @param isoString Stempel waktu ISO 8601 dari server.
 * @param timezone Zona waktu IANA milik usaha.
 * @returns Komponen tanggal-jam ter-padding nol, atau `null` bila string tanggal tidak valid.
 */
function getDateTimeParts(
  isoString: string,
  timezone: TenantTimezone,
): {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
} | null {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const parts = getPdfDateTimeFormatter(timezone).formatToParts(date);
  const byType = new Map(parts.map((part) => [part.type, part.value]));
  return {
    year: byType.get("year") ?? "0000",
    month: byType.get("month") ?? "00",
    day: byType.get("day") ?? "00",
    hour: byType.get("hour") ?? "00",
    minute: byType.get("minute") ?? "00",
    second: byType.get("second") ?? "00",
  };
}

/**
 * Memformat waktu ISO menjadi string `YYYY-MM-DD HH:mm:ss WIB/WITA/WIT`.
 *
 * @param isoString Stempel waktu ISO 8601 dari server.
 * @param timezone Zona waktu IANA milik usaha.
 * @returns Teks waktu siap cetak di dalam sel PDF.
 */
function formatPdfDateTime(
  isoString: string,
  timezone: TenantTimezone,
): string {
  const parts = getDateTimeParts(isoString, timezone);
  if (!parts) {
    return isoString;
  }
  const tzLabel = TIMEZONE_SHORT_LABELS[timezone];
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second} ${tzLabel}`;
}

/**
 * Menghasilkan tanggal lokal `YYYY-MM-DD` untuk nama file PDF sesuai zona waktu usaha.
 *
 * @param isoString Waktu cetak dari server (`exportedAt`).
 * @param timezone Zona waktu IANA milik usaha.
 * @returns Tanggal berformat `YYYY-MM-DD`.
 */
function getFilenameIsoDate(
  isoString: string,
  timezone: TenantTimezone,
): string {
  const parts =
    getDateTimeParts(isoString, timezone) ??
    getDateTimeParts(new Date().toISOString(), timezone);
  if (!parts) {
    return "0000-00-00";
  }
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/**
 * Memvalidasi apakah string merupakan tanggal kalender nyata berformat `YYYY-MM-DD`.
 *
 * @param value String tanggal yang akan diperiksa.
 * @returns `true` bila format dan tanggal kalender valid.
 */
function isValidIsoDate(value: string | null | undefined): value is string {
  if (!value) {
    return false;
  }
  const match = ISO_DATE_ONLY_PATTERN.exec(value.trim());
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  return (
    utcDate.getUTCFullYear() === year &&
    utcDate.getUTCMonth() === month - 1 &&
    utcDate.getUTCDate() === day
  );
}

/**
 * Membentuk segmen periode yang rapi dan deskriptif untuk nama file PDF.
 *
 * @param dateFrom Tanggal awal opsional (`YYYY-MM-DD`).
 * @param dateTo Tanggal akhir opsional (`YYYY-MM-DD`).
 * @param fallbackDate Tanggal cadangan (`YYYY-MM-DD`) saat filter tanggal kosong atau tidak valid.
 * @returns Segmen periode ASCII aman tanpa spasi.
 */
function formatPeriodFileSegment(
  dateFrom?: string | null,
  dateTo?: string | null,
  fallbackDate?: string,
): string {
  const validFrom = isValidIsoDate(dateFrom) ? dateFrom.trim() : null;
  const validTo = isValidIsoDate(dateTo) ? dateTo.trim() : null;

  if (validFrom && validTo) {
    return validFrom === validTo ? validFrom : `${validFrom}_sd_${validTo}`;
  }
  if (validFrom) {
    return `mulai_${validFrom}`;
  }
  if (validTo) {
    return `sd_${validTo}`;
  }
  return fallbackDate ?? "0000-00-00";
}

/**
 * Memformat nominal Rupiah bulat dengan guard aman agar tidak melempar error jika
 * ada nilai desimal atau non-finite.
 *
 * @param amount Nominal uang dalam Rupiah.
 * @returns String Rupiah terformat seperti `"Rp 15.000"`.
 */
function formatMoneySafe(amount: number): string {
  const safeAmount = Number.isFinite(amount)
    ? Number.isSafeInteger(amount)
      ? amount
      : Math.round(amount)
    : 0;
  return formatRupiah(safeAmount);
}

/**
 * Memformat angka bulat memakai pemisah ribuan titik khas Indonesia tanpa awalan `"Rp"`.
 *
 * @param value Bilangan bulat yang akan diformat.
 * @returns String angka terformat seperti `"15.000"`.
 */
function formatIntegerId(value: number): string {
  const safeValue = Number.isFinite(value) ? Math.round(value) : 0;
  return INTEGER_FORMATTER.format(safeValue);
}

/**
 * Menghitung persentase porsi terhadap total dalam format koma Indonesia.
 *
 * @param value Nilai bagian.
 * @param total Nilai keseluruhan.
 * @returns Teks persentase satu desimal seperti `"42,5%"`.
 */
function formatSharePercent(value: number, total: number): string {
  if (total <= 0) {
    return "0,0%";
  }
  return `${((value / total) * 100).toFixed(1).replace(".", ",")}%`;
}

/**
 * Merapikan nilai teks opsional untuk sel tabel PDF agar seragam.
 *
 * @param value Teks mentah yang mungkin kosong, `null`, atau `undefined`.
 * @returns Teks ter-trim dengan newline seragam, atau `"-"` bila kosong.
 */
function sanitizeCellText(value: string | null | undefined): string {
  if (value === null || value === undefined) {
    return "-";
  }
  const normalized = value.replace(/\r\n/g, "\n").trim();
  return normalized.length > 0 ? normalized : "-";
}

/**
 * Membentuk label rentang tanggal ramah baca untuk metadata header PDF.
 *
 * @param dateFrom Tanggal awal opsional (`YYYY-MM-DD`).
 * @param dateTo Tanggal akhir opsional (`YYYY-MM-DD`).
 * @returns Teks periode yang siap ditampilkan pada metadata dokumen.
 */
function formatDateRangeLabel(
  dateFrom: string | null,
  dateTo: string | null,
): string {
  if (dateFrom && dateTo) {
    return `${dateFrom} s.d. ${dateTo}`;
  }
  if (dateFrom) {
    return `Mulai ${dateFrom}`;
  }
  if (dateTo) {
    return `Sampai ${dateTo}`;
  }
  return "Semua tanggal";
}

/**
 * Membentuk baris metadata outlet untuk header PDF bila merujuk ke satu cabang spesifik.
 * Mengembalikan `null` saat nilai kosong atau bernilai `"Semua outlet"` agar baris tersebut
 * tidak dicetak pada dokumen ekspor.
 *
 * @param outletName Nama outlet opsional dari payload ekspor atau laporan.
 * @returns Teks `"Outlet: <nama>"` atau `null` bila harus disembunyikan.
 */
function formatOutletMetadataLine(
  outletName: string | null | undefined,
): string | null {
  const normalized = outletName?.replace(/\r\n/g, "\n").trim() ?? "";
  if (
    normalized.length === 0 ||
    normalized.toLowerCase() === ALL_OUTLETS_LABEL.toLowerCase()
  ) {
    return null;
  }
  return `Outlet: ${normalized}`;
}

/**
 * Mengubah kode peran menjadi label Bahasa Indonesia untuk kolom Peran log audit.
 *
 * @param role Kode peran mentah dari log audit.
 * @param actorId ID aktor; `null` menandakan aksi otomatis oleh sistem.
 * @returns Label peran siap cetak.
 */
function formatAuditRole(role: string | null, actorId: string | null): string {
  if (actorId === null && !role) {
    return "Sistem";
  }
  if (!role) {
    return "-";
  }
  if (Object.hasOwn(ROLE_LABELS, role)) {
    return ROLE_LABELS[role as UserRole];
  }
  return role;
}

/**
 * Membersihkan nama file dari karakter terlarang sistem operasi dan memastikan ekstensi `.pdf`.
 *
 * @param filename Nama file target.
 * @returns Nama file aman untuk diunduh browser.
 */
function sanitizePdfFilename(filename: string): string {
  const cleaned = filename
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
    .replace(/\s+/g, "-");
  const base = cleaned.length > 0 ? cleaned : "dokumen-bagitapos.pdf";
  return base.toLowerCase().endsWith(".pdf") ? base : `${base}.pdf`;
}

/**
 * Mengambil posisi vertikal akhir tabel terakhir yang digambar oleh `jspdf-autotable`.
 *
 * @param doc Instance `jsPDF` aktif.
 * @param fallbackY Posisi cadangan bila metadata `lastAutoTable` belum tersedia.
 * @returns Koordinat `y` (mm) tepat di bawah tabel terakhir.
 */
function getLastTableFinalY(doc: jsPDF, fallbackY: number): number {
  const lastTable = (doc as jsPDF & { lastAutoTable?: { finalY?: number } })
    .lastAutoTable;
  return typeof lastTable?.finalY === "number" ? lastTable.finalY : fallbackY;
}

/**
 * Memeriksa apakah sel mentah `autoTable` secara eksplisit menetapkan `styles.halign`.
 *
 * @param rawCell Input sel mentah dari konfigurasi baris `head`/`foot`.
 * @returns `true` jika perataan horizontal ditentukan langsung pada objek sel.
 */
function hasExplicitCellHalign(rawCell: unknown): boolean {
  if (
    rawCell !== null &&
    typeof rawCell === "object" &&
    !Array.isArray(rawCell) &&
    "styles" in rawCell
  ) {
    const cellStyles = (rawCell as { styles?: unknown }).styles;
    return (
      cellStyles !== null &&
      cellStyles !== undefined &&
      typeof cellStyles === "object" &&
      "halign" in cellStyles &&
      (cellStyles as { halign?: unknown }).halign !== undefined
    );
  }
  return false;
}

/**
 * Mengembalikan opsi gaya dasar `autoTable` bergaya editorial minimalis tanpa garis
 * vertikal: header abu-abu lembut dengan aksen bawah navy, garis horizontal tipis
 * antar baris, footer berlatar lembut, dan perataan kanan otomatis untuk kolom angka.
 *
 * @returns Konfigurasi gaya tabel `autoTable` yang konsisten di seluruh ekspor PDF.
 */
function buildTableStyleDefaults() {
  return {
    theme: "plain" as const,
    margin: PDF_MARGIN,
    tableLineWidth: 0,
    styles: {
      font: "helvetica",
      fontSize: 8,
      textColor: PDF_COLORS.inkPrimary,
      cellPadding: 2.2,
      lineWidth: 0,
      valign: "middle" as const,
      overflow: "linebreak" as const,
    },
    bodyStyles: {
      fillColor: PDF_COLORS.white,
    },
    headStyles: {
      fillColor: PDF_COLORS.headerBg,
      textColor: PDF_COLORS.headerText,
      fontStyle: "bold" as const,
      fontSize: 7.5,
      cellPadding: 2.3,
      lineWidth: 0,
    },
    alternateRowStyles: {
      fillColor: PDF_COLORS.zebra,
    },
    footStyles: {
      fillColor: PDF_COLORS.accentSoft,
      textColor: PDF_COLORS.inkPrimary,
      fontStyle: "bold" as const,
      fontSize: 8,
      cellPadding: 2.3,
      lineWidth: 0,
    },
    didParseCell: (data: CellHookData) => {
      // `jspdf-autotable` hanya menerapkan `columnStyles` ke bagian `body`,
      // sehingga header dan footer numerik diselaraskan ke kanan secara eksplisit di sini.
      if (data.section !== "head" && data.section !== "foot") {
        return;
      }
      if (data.cell.colSpan > 1 || hasExplicitCellHalign(data.cell.raw)) {
        return;
      }
      const columnStyle =
        data.table.styles.columnStyles[data.column.index] ??
        data.table.styles.columnStyles[data.column.dataKey];
      if (columnStyle?.halign === "right") {
        data.cell.styles.halign = "right";
      }
    },
    didDrawCell: (data: CellHookData) => {
      const { x, y, width, height } = data.cell;
      const bottomY = y + height;

      if (data.section === "head") {
        data.doc.setDrawColor(...PDF_COLORS.accentRule);
        data.doc.setLineWidth(HEAD_BOTTOM_LINE_WIDTH_MM);
        data.doc.line(x, bottomY, x + width, bottomY);
        return;
      }

      if (data.section === "body") {
        data.doc.setDrawColor(...PDF_COLORS.border);
        data.doc.setLineWidth(BODY_BOTTOM_LINE_WIDTH_MM);
        data.doc.line(x, bottomY, x + width, bottomY);
        return;
      }

      if (data.section === "foot") {
        data.doc.setDrawColor(...PDF_COLORS.accentRule);
        data.doc.setLineWidth(FOOT_TOP_LINE_WIDTH_MM);
        data.doc.line(x, y, x + width, y);

        data.doc.setDrawColor(...PDF_COLORS.footBorderBottom);
        data.doc.setLineWidth(FOOT_BOTTOM_LINE_WIDTH_MM);
        data.doc.line(x, bottomY, x + width, bottomY);
      }
    },
  };
}

/**
 * Menggambar satu entri metadata `"Label: Nilai"` dengan label tebal redup dan nilai
 * tinta gelap yang terbungkus rapi di dalam lebar kolom tertentu.
 *
 * @param doc Instance `jsPDF` aktif.
 * @param line Baris metadata mentah.
 * @param x Posisi horizontal kiri kolom (mm).
 * @param y Posisi baseline vertikal baris (mm).
 * @param columnWidth Lebar maksimum kolom metadata (mm).
 * @returns Jumlah baris teks yang dirender.
 */
function drawMetadataEntry(
  doc: jsPDF,
  line: string,
  x: number,
  y: number,
  columnWidth: number,
): number {
  doc.setFontSize(METADATA_FONT_SIZE);
  const separatorIndex = line.indexOf(": ");

  if (separatorIndex <= 0) {
    doc.setFont("helvetica", "normal");
    doc.setTextColor(...PDF_COLORS.muted);
    const wrapped = doc.splitTextToSize(line, columnWidth) as string[];
    doc.text(wrapped, x, y);
    return Math.max(wrapped.length, 1);
  }

  const label = line.slice(0, separatorIndex + 1);
  const value = line.slice(separatorIndex + 2);

  doc.setFont("helvetica", "bold");
  doc.setTextColor(...PDF_COLORS.muted);
  const labelWidth = doc.getTextWidth(`${label} `);

  const availableValueWidth = columnWidth - labelWidth;
  if (availableValueWidth < 18) {
    doc.text(label, x, y);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(...PDF_COLORS.inkPrimary);
    const wrapped = doc.splitTextToSize(value, columnWidth) as string[];
    doc.text(wrapped, x, y + METADATA_LINE_HEIGHT_MM);
    return 1 + Math.max(wrapped.length, 1);
  }

  doc.text(label, x, y);
  doc.setFont("helvetica", "normal");
  doc.setTextColor(...PDF_COLORS.inkPrimary);
  const wrappedValue = doc.splitTextToSize(
    value,
    availableValueWidth,
  ) as string[];
  doc.text(wrappedValue, x + labelWidth, y);
  return Math.max(wrappedValue.length, 1);
}

/**
 * Mengecilkan ukuran font bertahap bila teks melebihi lebar maksimum wadah.
 *
 * @param doc Instance `jsPDF` aktif.
 * @param text Teks yang akan diukur.
 * @param maxWidth Lebar maksimum yang tersedia (mm).
 * @param baseSize Ukuran font awal (pt).
 * @param minSize Batas bawah ukuran font (pt).
 * @returns Ukuran font akhir yang muat di dalam `maxWidth`.
 */
function fitFontSize(
  doc: jsPDF,
  text: string,
  maxWidth: number,
  baseSize: number,
  minSize: number,
): number {
  let size = baseSize;
  doc.setFontSize(size);
  while (size > minSize && doc.getTextWidth(text) > maxWidth) {
    size -= 0.5;
    doc.setFontSize(size);
  }
  return size;
}

/**
 * Membuat dokumen PDF A4 dasar lengkap dengan header judul, wordmark `bagitaPOS`,
 * nama usaha, garis pemisah navy, dan baris metadata filter serta waktu cetak.
 *
 * @param options Konfigurasi orientasi halaman, judul, tenant, dan metadata header.
 * @returns Instance `jsPDF` dan koordinat `startY` aman untuk tabel pertama.
 */
function createBaseDocument(options: BaseDocumentOptions): {
  doc: jsPDF;
  startY: number;
} {
  const doc = new jsPDF({
    orientation: options.orientation,
    unit: "mm",
    format: "a4",
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const contentWidth = pageWidth - PDF_MARGIN.left - PDF_MARGIN.right;
  const maxTitleWidth = contentWidth - WORDMARK_RESERVE_MM;
  let cursorY = PDF_MARGIN.top;

  // Judul utama kiri dan wordmark kanan pada baris pertama header.
  doc.setFont("helvetica", "bold");
  doc.setFontSize(15);
  doc.setTextColor(...PDF_COLORS.inkPrimary);
  const titleLines = doc.splitTextToSize(
    options.title,
    maxTitleWidth,
  ) as string[];
  doc.text(titleLines, PDF_MARGIN.left, cursorY);

  let logoRendered = false;
  if (options.logoDataUrl) {
    try {
      const headerLogoX = pageWidth - PDF_MARGIN.right - BRAND_LOGO_WIDTH_MM;
      const headerLogoY = cursorY - BRAND_LOGO_TOP_OFFSET_MM;
      doc.addImage(
        options.logoDataUrl,
        "PNG",
        headerLogoX,
        headerLogoY,
        BRAND_LOGO_WIDTH_MM,
        BRAND_LOGO_HEIGHT_MM,
        undefined,
        "FAST",
      );
      logoRendered = true;
    } catch {
      logoRendered = false;
    }
  }

  if (!logoRendered) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(...PDF_COLORS.accent);
    doc.text(BRAND_WORDMARK, pageWidth - PDF_MARGIN.right, cursorY, {
      align: "right",
    });
  }

  cursorY += Math.max(titleLines.length, 1) * 5.8 + 0.5;

  // Nama usaha dan subjudul opsional tepat di bawah judul dokumen.
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(...PDF_COLORS.inkPrimary);
  const tenantLines = doc.splitTextToSize(
    sanitizeCellText(options.tenantName),
    contentWidth,
  ) as string[];
  doc.text(tenantLines, PDF_MARGIN.left, cursorY);
  cursorY += tenantLines.length * 4.4;

  if (options.subtitle) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.setTextColor(...PDF_COLORS.muted);
    const subtitleLines = doc.splitTextToSize(
      options.subtitle,
      contentWidth,
    ) as string[];
    doc.text(subtitleLines, PDF_MARGIN.left, cursorY);
    cursorY += subtitleLines.length * 4.0;
  }

  // Garis pemisah tipis berwarna aksen brand (`#1f3e5a`).
  cursorY += 1.2;
  doc.setDrawColor(...PDF_COLORS.accent);
  doc.setLineWidth(0.5);
  doc.line(PDF_MARGIN.left, cursorY, pageWidth - PDF_MARGIN.right, cursorY);
  cursorY += 4.5;

  // Metadata filter dan waktu cetak ditata dalam grid 2 kolom ringkas.
  const allMetadataLines = [
    ...options.metadataLines,
    `Waktu Cetak: ${formatPdfDateTime(options.exportedAt, options.timezone)}`,
  ];
  const splitIndex = Math.ceil(allMetadataLines.length / 2);
  const leftMetadata = allMetadataLines.slice(0, splitIndex);
  const rightMetadata = allMetadataLines.slice(splitIndex);
  const metadataColumnWidth = (contentWidth - METADATA_COL_GAP_MM) / 2;
  const rightColumnX = PDF_MARGIN.left + metadataColumnWidth + METADATA_COL_GAP_MM;
  const rowCount = Math.max(leftMetadata.length, rightMetadata.length);

  for (let rowIndex = 0; rowIndex < rowCount; rowIndex += 1) {
    const leftEntry = leftMetadata[rowIndex];
    const rightEntry = rightMetadata[rowIndex];
    const leftLineCount = leftEntry
      ? drawMetadataEntry(
          doc,
          leftEntry,
          PDF_MARGIN.left,
          cursorY,
          metadataColumnWidth,
        )
      : 0;
    const rightLineCount = rightEntry
      ? drawMetadataEntry(
          doc,
          rightEntry,
          rightColumnX,
          cursorY,
          metadataColumnWidth,
        )
      : 0;
    cursorY += Math.max(leftLineCount, rightLineCount, 1) * METADATA_LINE_HEIGHT_MM;
  }

  return { doc, startY: cursorY + 4.5 };
}

/**
 * Menambahkan garis footer tipis, teks kiri (peringatan batas 5.000 baris atau label
 * default), serta nomor halaman pada seluruh halaman lalu memicu unduhan file PDF.
 *
 * @param doc Instance `jsPDF` yang sudah selesai diisi tabel.
 * @param filename Nama file tujuan unduhan.
 * @param truncated `true` jika data dipotong pada batas 5.000 baris terbaru.
 * @returns Nama file aman yang diunduh.
 */
function addFootersAndSave(
  doc: jsPDF,
  filename: string,
  truncated = false,
): string {
  const safeFilename = sanitizePdfFilename(filename);
  const totalPages = doc.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const lineY = pageHeight - FOOTER_LINE_OFFSET_MM;
  const textY = pageHeight - FOOTER_TEXT_OFFSET_MM;
  const leftText = truncated ? TRUNCATED_WARNING_TEXT : DEFAULT_FOOTER_TEXT;

  for (let pageNumber = 1; pageNumber <= totalPages; pageNumber += 1) {
    doc.setPage(pageNumber);

    doc.setDrawColor(...PDF_COLORS.border);
    doc.setLineWidth(0.25);
    doc.line(PDF_MARGIN.left, lineY, pageWidth - PDF_MARGIN.right, lineY);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(
      ...(truncated ? PDF_COLORS.dangerText : PDF_COLORS.muted),
    );
    doc.text(leftText, PDF_MARGIN.left, textY);

    doc.setTextColor(...PDF_COLORS.muted);
    doc.text(
      `Halaman ${pageNumber} dari ${totalPages}`,
      pageWidth - PDF_MARGIN.right,
      textY,
      { align: "right" },
    );
  }

  doc.save(safeFilename);
  return safeFilename;
}

/**
 * Menuliskan judul bagian sebelum tabel berikutnya pada laporan ringkasan dan
 * berpindah halaman bila sisa ruang vertikal tidak memadai agar judul tidak terpisah.
 *
 * @param doc Instance `jsPDF` aktif.
 * @param title Judul bagian tabel.
 * @param currentY Koordinat `y` saat ini setelah elemen sebelumnya.
 * @returns Koordinat `y` awal untuk tabel bagian tersebut.
 */
function drawSectionHeading(
  doc: jsPDF,
  title: string,
  currentY: number,
): number {
  const pageHeight = doc.internal.pageSize.getHeight();
  let targetY = currentY + SECTION_GAP_MM;
  if (targetY > pageHeight - PDF_MARGIN.bottom - MIN_SECTION_HEIGHT_MM) {
    doc.addPage();
    targetY = PDF_MARGIN.top + 2;
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10.5);
  doc.setTextColor(...PDF_COLORS.accent);
  doc.text(title, PDF_MARGIN.left, targetY);
  return targetY + 3;
}

/**
 * Mengambil payload JSON dari endpoint ekspor backend dengan penanganan error
 * berbahasa Indonesia yang ramah pengguna.
 *
 * @param url Endpoint ekspor lengkap dengan query parameter filter aktif.
 * @returns Data JSON bertipe generik `T`.
 * @throws {Error} Jika respons HTTP gagal atau body bukan JSON valid.
 */
export async function fetchExportJson<T>(url: string): Promise<T> {
  const response = await fetch(url, {
    method: "GET",
    cache: "no-store",
  });

  const payload = (await response.json().catch(() => null)) as
    | (T & { error?: unknown })
    | null;

  if (!response.ok) {
    const serverMessage =
      payload && typeof payload.error === "string" && payload.error.trim()
        ? payload.error.trim()
        : null;
    throw new Error(
      serverMessage ?? "Gagal mengambil data ekspor dari server.",
    );
  }

  if (payload === null) {
    throw new Error("Respons data ekspor tidak valid.");
  }

  return payload as T;
}

/**
 * Membuat dan mengunduh PDF Riwayat Transaksi dalam orientasi A4 Landscape.
 *
 * @param payload Respons JSON dari `GET /api/sales/export`.
 * @param logoDataUrl Data URL PNG opsional untuk menimpa pemuatan logo otomatis.
 * @returns Nama file PDF yang berhasil disimpan browser.
 */
export async function exportSalesPdf(
  payload: SalesExportPayload,
  logoDataUrl?: string | null,
): Promise<string> {
  const resolvedLogoDataUrl =
    logoDataUrl === undefined ? await loadBrandLogoDataUrl() : logoDataUrl;
  const statusLabel =
    payload.filters.status === "completed"
      ? "Selesai"
      : payload.filters.status === "voided"
        ? "Dibatalkan"
        : "Semua status";

  const outletMetadataLine = formatOutletMetadataLine(payload.outletName);
  const { doc, startY } = createBaseDocument({
    orientation: "landscape",
    title: "Riwayat Transaksi Penjualan",
    tenantName: payload.tenantName,
    metadataLines: [
      `Periode: ${formatDateRangeLabel(payload.filters.dateFrom, payload.filters.dateTo)}`,
      ...(outletMetadataLine ? [outletMetadataLine] : []),
      `Status: ${statusLabel} | Total Data: ${formatIntegerId(payload.sales.length)} transaksi`,
    ],
    exportedAt: payload.exportedAt,
    timezone: payload.timezone,
    logoDataUrl: resolvedLogoDataUrl,
  });

  let completedCount = 0;
  let completedTotal = 0;
  let voidedCount = 0;

  const body: RowInput[] =
    payload.sales.length === 0
      ? [
          [
            {
              content: "Tidak ada transaksi yang sesuai dengan filter saat ini.",
              colSpan: 9,
              styles: { halign: "center", textColor: PDF_COLORS.muted },
            },
          ],
        ]
      : payload.sales.map((sale) => {
          if (sale.status === "completed") {
            completedCount += 1;
            completedTotal += sale.total;
          } else {
            voidedCount += 1;
          }

          const methodNames =
            sale.payments.length > 0
              ? Array.from(
                  new Set(sale.payments.map((payment) => payment.methodName)),
                ).join(", ")
              : sanitizeCellText(sale.paymentMethodName);

          const references = sale.payments
            .map((payment) => payment.referenceNumber?.trim())
            .filter((value): value is string => Boolean(value));

          return [
            sale.receiptNumber,
            formatPdfDateTime(sale.soldAt, payload.timezone),
            sanitizeCellText(payload.outletName),
            sanitizeCellText(sale.cashierName),
            methodNames || "-",
            references.length > 0 ? references.join(", ") : "-",
            SALE_STATUS_LABELS[sale.status],
            formatMoneySafe(sale.total),
            sale.status === "voided" ? sanitizeCellText(sale.voidReason) : "-",
          ];
        });

  const summaryLabel =
    voidedCount > 0
      ? `Ringkasan: ${formatIntegerId(completedCount)} selesai, ${formatIntegerId(voidedCount)} dibatalkan (Total Omzet Selesai)`
      : `Ringkasan: ${formatIntegerId(completedCount)} selesai (Total Omzet Selesai)`;

  autoTable(doc, {
    ...buildTableStyleDefaults(),
    startY,
    head: [
      [
        "No Struk",
        "Tanggal",
        "Outlet",
        "Kasir",
        "Metode Bayar",
        "Referensi",
        "Status",
        "Total",
        "Alasan Void",
      ],
    ],
    body,
    foot: [
      [
        {
          content: summaryLabel,
          colSpan: 7,
          styles: { halign: "right" },
        },
        {
          content: formatMoneySafe(completedTotal),
          styles: { halign: "right" },
        },
        "",
      ],
    ],
    showFoot: "lastPage",
    columnStyles: {
      0: { cellWidth: 34, fontSize: 7.5 },
      1: { cellWidth: 39, fontSize: 7.5 },
      2: { cellWidth: 27 },
      3: { cellWidth: 26 },
      4: { cellWidth: 26 },
      5: { cellWidth: 26 },
      6: { cellWidth: 21 },
      7: { cellWidth: 28, halign: "right" },
      8: { cellWidth: 46 },
    },
  });

  const period = formatPeriodFileSegment(
    payload.filters.dateFrom,
    payload.filters.dateTo,
    getFilenameIsoDate(payload.exportedAt, payload.timezone),
  );
  return addFootersAndSave(
    doc,
    `bagitaPOS_Riwayat-Transaksi_${period}.pdf`,
    payload.truncated,
  );
}

/**
 * Menggambar strip 4 kartu KPI minimalis bergaris halus pada bagian atas laporan ringkasan.
 *
 * @param doc Instance `jsPDF` A4 Portrait.
 * @param summary Objek ringkasan KPI dari server.
 * @param startY Koordinat `y` atas deretan kartu (mm).
 * @returns Koordinat `y` bawah kartu untuk penempatan bagian berikutnya.
 */
function drawSummaryKpiStrip(
  doc: jsPDF,
  summary: SerializedBusinessReportDto["summary"],
  startY: number,
): number {
  const contentWidth =
    doc.internal.pageSize.getWidth() - PDF_MARGIN.left - PDF_MARGIN.right;
  const cardWidth =
    (contentWidth - KPI_CARD_GAP_MM * (KPI_CARD_COUNT - 1)) / KPI_CARD_COUNT;
  const maxTextWidth = cardWidth - KPI_CARD_PADDING_X_MM * 2;

  const cards: Array<{ label: string; value: string; subtext?: string }> = [
    {
      label: "OMZET SELESAI",
      value: formatMoneySafe(summary.completedRevenue),
    },
    {
      label: "TRANSAKSI SELESAI",
      value: formatIntegerId(summary.completedCount),
    },
    {
      label: "RATA-RATA TRANSAKSI",
      value: formatMoneySafe(summary.averageTicket),
    },
    {
      label: "DIBATALKAN",
      value: formatIntegerId(summary.voidedCount),
      subtext: formatMoneySafe(summary.voidedTotal),
    },
  ];

  cards.forEach((card, index) => {
    const cardX = PDF_MARGIN.left + index * (cardWidth + KPI_CARD_GAP_MM);

    doc.setFillColor(...PDF_COLORS.white);
    doc.setDrawColor(...PDF_COLORS.border);
    doc.setLineWidth(KPI_CARD_BORDER_WIDTH_MM);
    doc.roundedRect(
      cardX,
      startY,
      cardWidth,
      KPI_CARD_HEIGHT_MM,
      KPI_CARD_RADIUS_MM,
      KPI_CARD_RADIUS_MM,
      "FD",
    );

    doc.setFont("helvetica", "bold");
    doc.setFontSize(KPI_LABEL_FONT_SIZE);
    doc.setTextColor(...PDF_COLORS.muted);
    doc.text(card.label, cardX + KPI_CARD_PADDING_X_MM, startY + 5.2);

    doc.setFont("helvetica", "bold");
    doc.setTextColor(...PDF_COLORS.inkPrimary);
    const valueFontSize = fitFontSize(
      doc,
      card.value,
      maxTextWidth,
      KPI_VALUE_FONT_SIZE,
      KPI_VALUE_MIN_FONT_SIZE,
    );
    doc.setFontSize(valueFontSize);
    doc.text(card.value, cardX + KPI_CARD_PADDING_X_MM, startY + 11.4);

    if (card.subtext) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(KPI_SUB_FONT_SIZE);
      doc.setTextColor(...PDF_COLORS.muted);
      doc.text(card.subtext, cardX + KPI_CARD_PADDING_X_MM, startY + 14.8);
    }
  });

  return startY + KPI_CARD_HEIGHT_MM;
}

/**
 * Merender strip 4 kartu Ringkasan KPI serta 2 tabel (Tren Penjualan otomatis
 * harian/mingguan/bulanan dan Rincian Metode Bayar) untuk laporan tab `summary`.
 *
 * @param doc Instance `jsPDF` A4 Portrait.
 * @param report Data agregasi laporan bisnis.
 * @param startY Koordinat `y` awal setelah header dokumen.
 */
function renderSummaryReportTables(
  doc: jsPDF,
  report: SerializedBusinessReportDto,
  startY: number,
): void {
  const baseDefaults = buildTableStyleDefaults();
  // Perkecil padding vertikal sedikit khusus ringkasan agar 13 baris bulanan tetap muat 1 halaman A4.
  const defaults = {
    ...baseDefaults,
    styles: {
      ...baseDefaults.styles,
      cellPadding: { top: 1.7, right: 2.2, bottom: 1.7, left: 2.2 },
    },
  };

  // Bagian 1: Strip 4 kartu KPI utama.
  const kpiY = drawSectionHeading(doc, "Ringkasan KPI", startY - SECTION_GAP_MM);
  const kpiBottomY = drawSummaryKpiStrip(doc, report.summary, kpiY);

  // Tabel 2: Tren penjualan (otomatis harian/mingguan/bulanan sesuai rentang hari).
  const trend = aggregateSalesTrend(report.dailyTrend);
  const trendMeta = getTrendGranularityMeta(trend.granularity);
  const isDailyTrend = trend.granularity === "daily";
  const activeTrendBuckets = trend.buckets.filter(
    (bucket) => bucket.revenue > 0 || bucket.transactionCount > 0,
  );
  const peakSuffix = trend.peakBucket
    ? ` | Puncak: ${trend.peakBucket.fullLabel} (${formatMoneySafe(trend.peakBucket.revenue)})`
    : "";
  const trendSubtitle =
    activeTrendBuckets.length === 0
      ? "Tidak ada transaksi selesai pada periode ini."
      : activeTrendBuckets.length < trend.buckets.length
        ? `Menampilkan ${activeTrendBuckets.length} dari ${trend.buckets.length} ${trendMeta.unitNoun} yang memiliki transaksi (${trend.activeDaysTotal} hari aktif dari ${trend.totalDays} hari)${peakSuffix}.`
        : `${trend.activeDaysTotal} hari aktif dari ${trend.totalDays} hari${peakSuffix}.`;

  const trendHeadingY = drawSectionHeading(
    doc,
    trendMeta.sectionTitle,
    kpiBottomY,
  );
  const contentWidth =
    doc.internal.pageSize.getWidth() - PDF_MARGIN.left - PDF_MARGIN.right;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...PDF_COLORS.muted);
  const subtitleLines = doc.splitTextToSize(
    trendSubtitle,
    contentWidth,
  ) as string[];
  const subtitleY = trendHeadingY + 1;
  doc.text(subtitleLines, PDF_MARGIN.left, subtitleY);
  const trendY = subtitleY + subtitleLines.length * 3.4 + 1;

  const trendColCount = isDailyTrend ? 3 : 4;
  const trendHead: RowInput[] = isDailyTrend
    ? [["Tanggal", "Transaksi", "Omzet"]]
    : [[trendMeta.periodColumnLabel, "Hari Aktif", "Transaksi", "Omzet"]];
  const trendBody: RowInput[] =
    activeTrendBuckets.length === 0
      ? [
          [
            {
              content: "Tidak ada transaksi selesai pada periode ini.",
              colSpan: trendColCount,
              styles: { halign: "center", textColor: PDF_COLORS.muted },
            },
          ],
        ]
      : activeTrendBuckets.map((bucket) =>
          isDailyTrend
            ? [
                bucket.fullLabel,
                formatIntegerId(bucket.transactionCount),
                formatMoneySafe(bucket.revenue),
              ]
            : [
                bucket.fullLabel,
                `${bucket.activeDays}/${bucket.totalDays}`,
                formatIntegerId(bucket.transactionCount),
                formatMoneySafe(bucket.revenue),
              ],
        );
  const trendFoot: RowInput[] | undefined =
    activeTrendBuckets.length === 0
      ? undefined
      : isDailyTrend
        ? [
            [
              "Total Periode",
              {
                content: formatIntegerId(trend.totalTransactions),
                styles: { halign: "right" },
              },
              {
                content: formatMoneySafe(trend.totalRevenue),
                styles: { halign: "right" },
              },
            ],
          ]
        : [
            [
              "Total Periode",
              {
                content: `${trend.activeDaysTotal}/${trend.totalDays}`,
                styles: { halign: "right" },
              },
              {
                content: formatIntegerId(trend.totalTransactions),
                styles: { halign: "right" },
              },
              {
                content: formatMoneySafe(trend.totalRevenue),
                styles: { halign: "right" },
              },
            ],
          ];

  autoTable(doc, {
    ...defaults,
    startY: trendY,
    head: trendHead,
    body: trendBody,
    ...(trendFoot ? { foot: trendFoot, showFoot: "lastPage" as const } : {}),
    columnStyles: isDailyTrend
      ? {
          0: { cellWidth: 76 },
          1: { cellWidth: 40, halign: "right" },
          2: { cellWidth: 70, halign: "right" },
        }
      : {
          0: { cellWidth: 66 },
          1: { cellWidth: 30, halign: "right" },
          2: { cellWidth: 32, halign: "right" },
          3: { cellWidth: 58, halign: "right" },
        },
  });

  // Tabel 3: Rincian metode pembayaran.
  const paymentY = drawSectionHeading(
    doc,
    "Rincian Metode Bayar",
    getLastTableFinalY(doc, trendY + 40),
  );
  const totalPaymentAmount = report.byPaymentMethod.reduce(
    (sum, row) => sum + row.totalAmount,
    0,
  );
  const totalPaymentCount = report.byPaymentMethod.reduce(
    (sum, row) => sum + row.transactionCount,
    0,
  );
  const paymentBody: RowInput[] =
    report.byPaymentMethod.length === 0
      ? [
          [
            {
              content: "Belum ada data pembayaran pada periode ini.",
              colSpan: 5,
              styles: { halign: "center", textColor: PDF_COLORS.muted },
            },
          ],
        ]
      : report.byPaymentMethod.map((row) => [
          row.methodName,
          PAYMENT_TYPE_LABELS[row.methodType],
          formatIntegerId(row.transactionCount),
          formatMoneySafe(row.totalAmount),
          formatSharePercent(row.totalAmount, totalPaymentAmount),
        ]);

  autoTable(doc, {
    ...defaults,
    startY: paymentY,
    head: [["Metode", "Tipe", "Transaksi", "Total", "Porsi"]],
    body: paymentBody,
    foot: [
      [
        {
          content: "Total Pembayaran",
          colSpan: 2,
          styles: { halign: "right" },
        },
        {
          content: formatIntegerId(totalPaymentCount),
          styles: { halign: "right" },
        },
        {
          content: formatMoneySafe(totalPaymentAmount),
          styles: { halign: "right" },
        },
        {
          content: totalPaymentAmount > 0 ? "100,0%" : "0,0%",
          styles: { halign: "right" },
        },
      ],
    ],
    showFoot: "lastPage",
    columnStyles: {
      0: { cellWidth: 62 },
      1: { cellWidth: 28 },
      2: { cellWidth: 24, halign: "right" },
      3: { cellWidth: 48, halign: "right" },
      4: { cellWidth: 24, halign: "right" },
    },
  });
}

/**
 * Membuat dan mengunduh PDF Laporan Bisnis sesuai tab aktif (`summary`, `items`,
 * `categories` dalam A4 Portrait, atau `shifts` dalam A4 Landscape).
 *
 * @param payload Respons JSON dari `GET /api/reports/export` beserta `reportType` aktif.
 * @param logoDataUrl Data URL PNG opsional untuk menimpa pemuatan logo otomatis.
 * @returns Nama file PDF yang berhasil disimpan browser.
 */
export async function exportReportPdf(
  payload: ReportsExportPayload,
  logoDataUrl?: string | null,
): Promise<string> {
  const resolvedLogoDataUrl =
    logoDataUrl === undefined ? await loadBrandLogoDataUrl() : logoDataUrl;
  const report = payload.report;
  const reportType: ReportExportType =
    payload.reportType && Object.hasOwn(REPORT_TYPE_LABELS, payload.reportType)
      ? payload.reportType
      : "summary";
  const orientation = reportType === "shifts" ? "landscape" : "portrait";
  const outletMetadataLine = formatOutletMetadataLine(
    payload.outletName?.trim() || report.outletId,
  );

  const documentTitle =
    reportType === "summary"
      ? "Ringkasan Laporan Bisnis"
      : `Laporan Bisnis - ${REPORT_TYPE_LABELS[reportType]}`;

  const { doc, startY } = createBaseDocument({
    orientation,
    title: documentTitle,
    tenantName: payload.tenantName,
    metadataLines: [
      `Periode: ${report.range.dateFrom} s.d. ${report.range.dateTo}`,
      ...(outletMetadataLine ? [outletMetadataLine] : []),
    ],
    exportedAt: payload.exportedAt,
    timezone: report.timezone,
    logoDataUrl: resolvedLogoDataUrl,
  });

  const defaults = buildTableStyleDefaults();

  if (reportType === "summary") {
    renderSummaryReportTables(doc, report, startY);
  } else if (reportType === "items") {
    let totalLines = 0;
    let totalRevenue = 0;
    const body: RowInput[] =
      report.byItem.length === 0
        ? [
            [
              {
                content: "Belum ada penjualan item pada periode ini.",
                colSpan: 6,
                styles: { halign: "center", textColor: PDF_COLORS.muted },
              },
            ],
          ]
        : report.byItem.map((row) => {
            totalLines += row.lineCount;
            totalRevenue += row.totalRevenue;
            return [
              row.itemName,
              row.unitName,
              formatMoneySafe(row.unitPrice),
              formatQuantityDisplay(row.totalQuantity, true),
              formatIntegerId(row.lineCount),
              formatMoneySafe(row.totalRevenue),
            ];
          });

    autoTable(doc, {
      ...defaults,
      startY,
      head: [
        [
          "Nama Produk",
          "Satuan",
          "Harga Satuan",
          "Qty Terjual",
          "Jumlah Baris",
          "Omzet",
        ],
      ],
      body,
      foot: [
        [
          {
            content: "Total",
            colSpan: 4,
            styles: { halign: "right" },
          },
          {
            content: formatIntegerId(totalLines),
            styles: { halign: "right" },
          },
          {
            content: formatMoneySafe(totalRevenue),
            styles: { halign: "right" },
          },
        ],
      ],
      showFoot: "lastPage",
      columnStyles: {
        0: { cellWidth: 59 },
        1: { cellWidth: 22 },
        2: { cellWidth: 28, halign: "right" },
        3: { cellWidth: 22, halign: "right" },
        4: { cellWidth: 23, halign: "right" },
        5: { cellWidth: 32, halign: "right" },
      },
    });
  } else if (reportType === "categories") {
    let totalLines = 0;
    let totalRevenue = 0;
    const body: RowInput[] =
      report.byCategory.length === 0
        ? [
            [
              {
                content: "Belum ada penjualan per kategori pada periode ini.",
                colSpan: 4,
                styles: { halign: "center", textColor: PDF_COLORS.muted },
              },
            ],
          ]
        : report.byCategory.map((row) => {
            totalLines += row.lineCount;
            totalRevenue += row.totalRevenue;
            return [
              row.categoryName,
              formatQuantityDisplay(row.totalQuantity, true),
              formatIntegerId(row.lineCount),
              formatMoneySafe(row.totalRevenue),
            ];
          });

    autoTable(doc, {
      ...defaults,
      startY,
      head: [["Kategori", "Qty Terjual", "Jumlah Baris", "Omzet"]],
      body,
      foot: [
        [
          {
            content: "Total",
            colSpan: 2,
            styles: { halign: "right" },
          },
          {
            content: formatIntegerId(totalLines),
            styles: { halign: "right" },
          },
          {
            content: formatMoneySafe(totalRevenue),
            styles: { halign: "right" },
          },
        ],
      ],
      showFoot: "lastPage",
      columnStyles: {
        0: { cellWidth: 88 },
        1: { cellWidth: 30, halign: "right" },
        2: { cellWidth: 28, halign: "right" },
        3: { cellWidth: 40, halign: "right" },
      },
    });
  } else {
    const body: RowInput[] =
      report.shifts.length === 0
        ? [
            [
              {
                content: "Belum ada data shift pada periode ini.",
                colSpan: 10,
                styles: { halign: "center", textColor: PDF_COLORS.muted },
              },
            ],
          ]
        : report.shifts.map((shift) => {
            const diffText =
              shift.cashDifference === null
                ? "-"
                : shift.cashDifference > 0
                  ? `+${formatMoneySafe(shift.cashDifference)}`
                  : formatMoneySafe(shift.cashDifference);

            return [
              sanitizeCellText(shift.cashierName),
              sanitizeCellText(shift.outletName),
              formatPdfDateTime(shift.openedAt, report.timezone),
              shift.closedAt
                ? formatPdfDateTime(shift.closedAt, report.timezone)
                : "Masih dibuka",
              formatMoneySafe(shift.openingCash),
              shift.expectedCash !== null
                ? formatMoneySafe(shift.expectedCash)
                : "-",
              shift.actualCash !== null
                ? formatMoneySafe(shift.actualCash)
                : "-",
              diffText,
              shift.status === "open" ? "Terbuka" : "Ditutup",
              sanitizeCellText(shift.closingNote),
            ];
          });

    autoTable(doc, {
      ...defaults,
      startY,
      head: [
        [
          "Kasir",
          "Outlet",
          "Buka",
          "Tutup",
          "Modal Awal",
          "Kas Sistem",
          "Kas Fisik",
          "Selisih",
          "Status",
          "Catatan",
        ],
      ],
      body,
      columnStyles: {
        0: { cellWidth: 23 },
        1: { cellWidth: 23 },
        2: { cellWidth: 37, fontSize: 7.2 },
        3: { cellWidth: 37, fontSize: 7.2 },
        4: { cellWidth: 24, halign: "right" },
        5: { cellWidth: 24, halign: "right" },
        6: { cellWidth: 24, halign: "right" },
        7: { cellWidth: 24, halign: "right" },
        8: { cellWidth: 17 },
        9: { cellWidth: 40 },
      },
    });
  }

  const period = formatPeriodFileSegment(
    report.range.dateFrom,
    report.range.dateTo,
    getFilenameIsoDate(payload.exportedAt, report.timezone),
  );
  return addFootersAndSave(
    doc,
    `bagitaPOS_${REPORT_FILENAME_SLUGS[reportType]}_${period}.pdf`,
    false,
  );
}

/**
 * Membuat dan mengunduh PDF Log Aktivitas (Audit Trail) dalam orientasi A4 Landscape.
 *
 * @param payload Respons JSON dari `GET /api/audit-logs/export`.
 * @param logoDataUrl Data URL PNG opsional untuk menimpa pemuatan logo otomatis.
 * @returns Nama file PDF yang berhasil disimpan browser.
 */
export async function exportAuditLogsPdf(
  payload: AuditLogsExportPayload,
  logoDataUrl?: string | null,
): Promise<string> {
  const resolvedLogoDataUrl =
    logoDataUrl === undefined ? await loadBrandLogoDataUrl() : logoDataUrl;
  const actionLabel = payload.filters.action
    ? getAuditActionLabel(payload.filters.action)
    : "Semua aksi";
  const entityLabel = payload.filters.entityType
    ? getAuditEntityLabel(payload.filters.entityType)
    : "Semua entitas";
  const actorLabel =
    payload.actorLabel ?? payload.filters.actorId ?? "Semua pelaku";

  const { doc, startY } = createBaseDocument({
    orientation: "landscape",
    title: "Log Aktivitas (Audit Trail)",
    tenantName: payload.tenantName,
    metadataLines: [
      `Periode: ${formatDateRangeLabel(payload.filters.dateFrom, payload.filters.dateTo)}`,
      `Aksi: ${actionLabel} | Entitas: ${entityLabel} | Pelaku: ${actorLabel}`,
      `Total Data: ${formatIntegerId(payload.logs.length)} catatan`,
    ],
    exportedAt: payload.exportedAt,
    timezone: payload.timezone,
    logoDataUrl: resolvedLogoDataUrl,
  });

  const body: RowInput[] =
    payload.logs.length === 0
      ? [
          [
            {
              content:
                "Tidak ada catatan log aktivitas yang sesuai dengan filter saat ini.",
              colSpan: 7,
              styles: { halign: "center", textColor: PDF_COLORS.muted },
            },
          ],
        ]
      : payload.logs.map((log) => [
          formatPdfDateTime(log.createdAt, payload.timezone),
          sanitizeCellText(log.actorNameSnapshot),
          formatAuditRole(log.actorRole, log.actorId),
          getAuditActionLabel(log.action),
          getAuditEntityLabel(log.entityType),
          sanitizeCellText(log.entityId),
          sanitizeCellText(formatAuditIpLabel(log.ipAddress)),
        ]);

  autoTable(doc, {
    ...buildTableStyleDefaults(),
    startY,
    head: [
      [
        "Waktu",
        "Aktor",
        "Peran",
        "Aktivitas",
        "Entitas",
        "ID Entitas",
        "IP Address",
      ],
    ],
    body,
    columnStyles: {
      0: { cellWidth: 39, fontSize: 7.5 },
      1: { cellWidth: 34 },
      2: { cellWidth: 20 },
      3: { cellWidth: 46 },
      4: { cellWidth: 32 },
      5: { cellWidth: 64, fontSize: 7 },
      6: { cellWidth: 38, fontSize: 7.5 },
    },
  });

  const period = formatPeriodFileSegment(
    payload.filters.dateFrom,
    payload.filters.dateTo,
    getFilenameIsoDate(payload.exportedAt, payload.timezone),
  );
  return addFootersAndSave(
    doc,
    `bagitaPOS_Log-Aktivitas_${period}.pdf`,
    payload.truncated,
  );
}
