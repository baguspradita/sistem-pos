/**
 * @file export-pdf.ts
 * Utilitas pembuatan dokumen PDF di sisi klien untuk halaman dashboard bagitaPOS
 * (Riwayat Transaksi, Laporan Bisnis, dan Log Audit).
 *
 * File ini dirancang untuk dimuat secara dinamis (`await import(...)`) hanya saat
 * pengguna menekan tombol "Ekspor PDF", supaya `jspdf` dan `jspdf-autotable` tidak
 * memperbesar bundle awal halaman dashboard.
 *
 * Palet warna mengikuti `DESIGN.md`:
 * - Tinta header utama: `#121921`
 * - Garis aksen brand: `#1f3e5a`
 * - Metadata sekunder: `#54616e`
 * - Baris selang-seling: `#f9f9f7`
 * - Garis batas tabel: `#d5dae0`
 */
import { jsPDF } from "jspdf";
import autoTable, { type RowInput } from "jspdf-autotable";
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
  getAuditActionLabel,
  getAuditEntityLabel,
} from "@/lib/constants/audit-labels";
import { TIMEZONE_SHORT_LABELS } from "@/lib/constants/business";
import { formatRupiah } from "@/lib/money";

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
}

type RgbColor = [number, number, number];

const PDF_COLORS = {
  inkPrimary: [18, 25, 33] as RgbColor,
  accent: [31, 62, 90] as RgbColor,
  muted: [84, 97, 110] as RgbColor,
  zebra: [249, 249, 247] as RgbColor,
  border: [213, 218, 224] as RgbColor,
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

const WORDMARK_RESERVE_MM = 36;
const FOOTER_LINE_OFFSET_MM = 12;
const FOOTER_TEXT_OFFSET_MM = 8;
const SECTION_GAP_MM = 7;
const MIN_SECTION_HEIGHT_MM = 26;
const BRAND_WORDMARK = "bagitaPOS";
const DEFAULT_FOOTER_TEXT = "Dokumen dihasilkan oleh bagitaPOS";
const TRUNCATED_WARNING_TEXT =
  "Menampilkan 5.000 baris terbaru. Persempit filter tanggal untuk data lebih spesifik.";

const REPORT_TYPE_LABELS: Record<ReportExportType, string> = {
  summary: "Ringkasan & Metode Bayar",
  items: "Penjualan Per Item",
  categories: "Penjualan Per Kategori",
  shifts: "Laporan Shift Kasir",
};

const PAYMENT_TYPE_LABELS: Record<PaymentMethodType, string> = {
  cash: "Tunai",
  non_cash: "Non-tunai",
};

const SALE_STATUS_LABELS: Record<SaleStatus, string> = {
  completed: "Lunas",
  voided: "Dibatalkan",
};

const INTEGER_FORMATTER = new Intl.NumberFormat("id-ID", {
  maximumFractionDigits: 0,
});

// Cache formatter per zona waktu agar tidak dibuat ulang untuk ribuan baris ekspor.
const dateTimeFormatterCache = new Map<TenantTimezone, Intl.DateTimeFormat>();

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
 * Menghasilkan suffix tanggal `YYYYMMDD` untuk nama file PDF sesuai zona waktu usaha.
 *
 * @param isoString Waktu cetak dari server (`exportedAt`).
 * @param timezone Zona waktu IANA milik usaha.
 * @returns Kunci tanggal ringkas berformat `YYYYMMDD`.
 */
function getFilenameDateKey(
  isoString: string,
  timezone: TenantTimezone,
): string {
  const parts =
    getDateTimeParts(isoString, timezone) ??
    getDateTimeParts(new Date().toISOString(), timezone);
  if (!parts) {
    return "00000000";
  }
  return `${parts.year}${parts.month}${parts.day}`;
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
 * Mengembalikan opsi gaya dasar `autoTable` sesuai palet warna `DESIGN.md`.
 *
 * @returns Konfigurasi gaya tabel `autoTable` yang konsisten.
 */
function buildTableStyleDefaults() {
  return {
    theme: "striped" as const,
    margin: PDF_MARGIN,
    tableLineColor: PDF_COLORS.border,
    tableLineWidth: 0.15,
    styles: {
      font: "helvetica",
      fontSize: 8,
      textColor: PDF_COLORS.inkPrimary,
      cellPadding: 2.2,
      lineColor: PDF_COLORS.border,
      lineWidth: 0.1,
      valign: "middle" as const,
      overflow: "linebreak" as const,
    },
    headStyles: {
      fillColor: PDF_COLORS.inkPrimary,
      textColor: PDF_COLORS.white,
      fontStyle: "bold" as const,
      fontSize: 8,
      cellPadding: 2.4,
      lineColor: PDF_COLORS.inkPrimary,
      lineWidth: 0.1,
    },
    alternateRowStyles: {
      fillColor: PDF_COLORS.zebra,
    },
    footStyles: {
      fillColor: PDF_COLORS.accentSoft,
      textColor: PDF_COLORS.inkPrimary,
      fontStyle: "bold" as const,
      fontSize: 8,
      cellPadding: 2.4,
      lineColor: PDF_COLORS.accent,
      lineWidth: { top: 0.4, right: 0.1, bottom: 0.2, left: 0.1 },
    },
  };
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

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(...PDF_COLORS.accent);
  doc.text(BRAND_WORDMARK, pageWidth - PDF_MARGIN.right, cursorY, {
    align: "right",
  });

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

  // Metadata filter dan waktu cetak dalam zona waktu usaha.
  const allMetadataLines = [
    ...options.metadataLines,
    `Waktu Cetak: ${formatPdfDateTime(options.exportedAt, options.timezone)}`,
  ];

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(...PDF_COLORS.muted);
  for (const line of allMetadataLines) {
    const wrappedLines = doc.splitTextToSize(line, contentWidth) as string[];
    doc.text(wrappedLines, PDF_MARGIN.left, cursorY);
    cursorY += wrappedLines.length * 3.9;
  }

  return { doc, startY: cursorY + 3 };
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
 * @returns Nama file PDF yang berhasil disimpan browser.
 */
export function exportSalesPdf(payload: SalesExportPayload): string {
  const statusLabel =
    payload.filters.status === "completed"
      ? "Selesai (Lunas)"
      : payload.filters.status === "voided"
        ? "Dibatalkan (Void)"
        : "Semua status";

  const { doc, startY } = createBaseDocument({
    orientation: "landscape",
    title: "Riwayat Transaksi Penjualan",
    tenantName: payload.tenantName,
    metadataLines: [
      `Periode: ${formatDateRangeLabel(payload.filters.dateFrom, payload.filters.dateTo)}`,
      `Outlet: ${sanitizeCellText(payload.outletName)}`,
      `Status: ${statusLabel} | Total Data: ${formatIntegerId(payload.sales.length)} transaksi`,
    ],
    exportedAt: payload.exportedAt,
    timezone: payload.timezone,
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
            formatIntegerId(sale.total),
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
        "Total (Rp)",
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
          content: formatIntegerId(completedTotal),
          styles: { halign: "right" },
        },
        "",
      ],
    ],
    showFoot: "lastPage",
    columnStyles: {
      0: { cellWidth: 34, fontSize: 7.5 },
      1: { cellWidth: 31, fontSize: 7.5 },
      2: { cellWidth: 28 },
      3: { cellWidth: 26 },
      4: { cellWidth: 26 },
      5: { cellWidth: 26 },
      6: { cellWidth: 20 },
      7: { cellWidth: 26, halign: "right" },
    },
  });

  const dateKey = getFilenameDateKey(payload.exportedAt, payload.timezone);
  return addFootersAndSave(
    doc,
    `riwayat-transaksi-${dateKey}.pdf`,
    payload.truncated,
  );
}

/**
 * Merender 3 tabel untuk laporan tab `summary`: Ringkasan KPI, Tren Harian,
 * dan Rincian Metode Bayar.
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
  const defaults = buildTableStyleDefaults();

  // Tabel 1: Ringkasan KPI utama.
  const kpiY = drawSectionHeading(doc, "Ringkasan KPI", startY - SECTION_GAP_MM);
  autoTable(doc, {
    ...defaults,
    startY: kpiY,
    head: [["Metrik", "Nilai"]],
    body: [
      ["Total Penjualan (Selesai)", formatMoneySafe(report.summary.completedRevenue)],
      ["Jumlah Transaksi Selesai", formatIntegerId(report.summary.completedCount)],
      ["Rata-Rata Transaksi", formatMoneySafe(report.summary.averageTicket)],
      ["Jumlah Transaksi Dibatalkan", formatIntegerId(report.summary.voidedCount)],
      ["Nominal Transaksi Dibatalkan", formatMoneySafe(report.summary.voidedTotal)],
    ],
    columnStyles: {
      0: { cellWidth: 116 },
      1: { cellWidth: 70, halign: "right", fontStyle: "bold" },
    },
  });

  // Tabel 2: Tren penjualan harian.
  const trendY = drawSectionHeading(
    doc,
    "Tren Harian",
    getLastTableFinalY(doc, kpiY + 40),
  );
  let totalTrendCount = 0;
  let totalTrendRevenue = 0;
  const trendBody: RowInput[] =
    report.dailyTrend.length === 0
      ? [
          [
            {
              content: "Belum ada data tren harian pada periode ini.",
              colSpan: 3,
              styles: { halign: "center", textColor: PDF_COLORS.muted },
            },
          ],
        ]
      : report.dailyTrend.map((point) => {
          totalTrendCount += point.transactionCount;
          totalTrendRevenue += point.revenue;
          return [
            point.date,
            formatIntegerId(point.transactionCount),
            formatMoneySafe(point.revenue),
          ];
        });

  autoTable(doc, {
    ...defaults,
    startY: trendY,
    head: [["Tanggal", "Transaksi", "Omzet"]],
    body: trendBody,
    foot: [
      [
        "Total Periode",
        {
          content: formatIntegerId(totalTrendCount),
          styles: { halign: "right" },
        },
        {
          content: formatMoneySafe(totalTrendRevenue),
          styles: { halign: "right" },
        },
      ],
    ],
    showFoot: "lastPage",
    columnStyles: {
      0: { cellWidth: 76 },
      1: { cellWidth: 40, halign: "right" },
      2: { cellWidth: 70, halign: "right" },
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
 * @returns Nama file PDF yang berhasil disimpan browser.
 */
export function exportReportPdf(payload: ReportsExportPayload): string {
  const report = payload.report;
  const reportType: ReportExportType =
    payload.reportType && Object.hasOwn(REPORT_TYPE_LABELS, payload.reportType)
      ? payload.reportType
      : "summary";
  const orientation = reportType === "shifts" ? "landscape" : "portrait";
  const outletLabel =
    payload.outletName ?? (report.outletId ? report.outletId : "Semua outlet");

  const { doc, startY } = createBaseDocument({
    orientation,
    title: `Laporan Bisnis - ${REPORT_TYPE_LABELS[reportType]}`,
    tenantName: payload.tenantName,
    metadataLines: [
      `Periode: ${report.range.dateFrom} s.d. ${report.range.dateTo}`,
      `Outlet: ${sanitizeCellText(outletLabel)}`,
      `Jenis Laporan: ${REPORT_TYPE_LABELS[reportType]}`,
    ],
    exportedAt: payload.exportedAt,
    timezone: report.timezone,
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
        0: { cellWidth: 62 },
        1: { cellWidth: 22 },
        2: { cellWidth: 28, halign: "right" },
        3: { cellWidth: 22, halign: "right" },
        4: { cellWidth: 20, halign: "right" },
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
        0: { cellWidth: 25 },
        1: { cellWidth: 25 },
        2: { cellWidth: 29, fontSize: 7.2 },
        3: { cellWidth: 29, fontSize: 7.2 },
        4: { cellWidth: 24, halign: "right" },
        5: { cellWidth: 24, halign: "right" },
        6: { cellWidth: 24, halign: "right" },
        7: { cellWidth: 24, halign: "right" },
        8: { cellWidth: 17 },
      },
    });
  }

  const dateKey = getFilenameDateKey(payload.exportedAt, report.timezone);
  return addFootersAndSave(doc, `laporan-${reportType}-${dateKey}.pdf`, false);
}

/**
 * Membuat dan mengunduh PDF Log Aktivitas (Audit Trail) dalam orientasi A4 Landscape.
 *
 * @param payload Respons JSON dari `GET /api/audit-logs/export`.
 * @returns Nama file PDF yang berhasil disimpan browser.
 */
export function exportAuditLogsPdf(payload: AuditLogsExportPayload): string {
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
          sanitizeCellText(log.ipAddress),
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
      0: { cellWidth: 34, fontSize: 7.5 },
      1: { cellWidth: 34 },
      2: { cellWidth: 20 },
      3: { cellWidth: 46 },
      4: { cellWidth: 32 },
      5: { cellWidth: 69, fontSize: 7 },
      6: { cellWidth: 38, fontSize: 7.5 },
    },
  });

  const dateKey = getFilenameDateKey(payload.exportedAt, payload.timezone);
  return addFootersAndSave(
    doc,
    `log-aktivitas-${dateKey}.pdf`,
    payload.truncated,
  );
}
