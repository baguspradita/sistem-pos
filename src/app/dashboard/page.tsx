/**
 * @file Halaman Utama Dashboard (`/dashboard`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router yang menyajikan
 * ringkasan operasional usaha sesuai peran (RBAC) pengguna yang login:
 * - Pengguna dengan izin `reports:view` (Pemilik): melihat hierarki KPI omzet
 *   hari ini vs kemarin, stok menipis, status shift, jumlah menu aktif, transaksi
 *   terbaru, dan komposisi pembayaran.
 * - Pengguna operasional/kasir (tanpa `reports:view`): melihat status shift milik
 *   sendiri beserta daftar transaksi terbaru.
 *
 * Seluruh pengambilan data berjalan di server agar kredensial, query database,
 * dan logika otorisasi tidak pernah terkirim ke browser.
 */
import {
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Minus,
  Receipt,
  ShoppingCart,
  Store,
  TrendingDown,
  TrendingUp,
  Wallet,
  XCircle,
} from "lucide-react";
import Link from "next/link";
/**
 * @file Halaman Utama Dashboard (`/dashboard`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router yang menyajikan
 * ringkasan operasional usaha sesuai peran (RBAC) pengguna yang login:
 * - Pengguna dengan izin `reports:view` (Pemilik): melihat hierarki KPI omzet
 *   hari ini vs kemarin, stok menipis, status shift, jumlah menu aktif, transaksi
 *   terbaru, dan komposisi pembayaran.
 * - Pengguna operasional/kasir (tanpa `reports:view`): melihat status shift milik
 *   sendiri beserta daftar transaksi terbaru.
 *
 * Seluruh pengambilan data berjalan di server agar kredensial, query database,
 * dan logika otorisasi tidak pernah terkirim ke browser.
 */
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
/**
 * @file Halaman Utama Dashboard (`/dashboard`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router yang menyajikan
 * ringkasan operasional usaha sesuai peran (RBAC) pengguna yang login:
 * - Pengguna dengan izin `reports:view` (Pemilik): melihat hierarki KPI omzet
 *   hari ini vs kemarin, stok menipis, status shift, jumlah menu aktif, transaksi
 *   terbaru, dan komposisi pembayaran.
 * - Pengguna operasional/kasir (tanpa `reports:view`): melihat status shift milik
 *   sendiri beserta daftar transaksi terbaru.
 *
 * Seluruh pengambilan data berjalan di server agar kredensial, query database,
 * dan logika otorisasi tidak pernah terkirim ke browser.
 */
import { formatQuantityDisplay } from "@/components/pos/pos-types";
/**
 * @file Halaman Utama Dashboard (`/dashboard`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router yang menyajikan
 * ringkasan operasional usaha sesuai peran (RBAC) pengguna yang login:
 * - Pengguna dengan izin `reports:view` (Pemilik): melihat hierarki KPI omzet
 *   hari ini vs kemarin, stok menipis, status shift, jumlah menu aktif, transaksi
 *   terbaru, dan komposisi pembayaran.
 * - Pengguna operasional/kasir (tanpa `reports:view`): melihat status shift milik
 *   sendiri beserta daftar transaksi terbaru.
 *
 * Seluruh pengambilan data berjalan di server agar kredensial, query database,
 * dan logika otorisasi tidak pernah terkirim ke browser.
 */
import { Badge } from "@/components/ui/badge";
import type { TenantTimezone } from "@/db/schema.mysql";
/**
 * @file Halaman Utama Dashboard (`/dashboard`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router yang menyajikan
 * ringkasan operasional usaha sesuai peran (RBAC) pengguna yang login:
 * - Pengguna dengan izin `reports:view` (Pemilik): melihat hierarki KPI omzet
 *   hari ini vs kemarin, stok menipis, status shift, jumlah menu aktif, transaksi
 *   terbaru, dan komposisi pembayaran.
 * - Pengguna operasional/kasir (tanpa `reports:view`): melihat status shift milik
 *   sendiri beserta daftar transaksi terbaru.
 *
 * Seluruh pengambilan data berjalan di server agar kredensial, query database,
 * dan logika otorisasi tidak pernah terkirim ke browser.
 */
import { canAccess, ROLE_LABELS } from "@/lib/auth/permissions";
/**
 * @file Halaman Utama Dashboard (`/dashboard`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router yang menyajikan
 * ringkasan operasional usaha sesuai peran (RBAC) pengguna yang login:
 * - Pengguna dengan izin `reports:view` (Pemilik): melihat hierarki KPI omzet
 *   hari ini vs kemarin, stok menipis, status shift, jumlah menu aktif, transaksi
 *   terbaru, dan komposisi pembayaran.
 * - Pengguna operasional/kasir (tanpa `reports:view`): melihat status shift milik
 *   sendiri beserta daftar transaksi terbaru.
 *
 * Seluruh pengambilan data berjalan di server agar kredensial, query database,
 * dan logika otorisasi tidak pernah terkirim ke browser.
 */
import { AuthError, requireAuth } from "@/lib/auth/rbac";
/**
 * @file Halaman Utama Dashboard (`/dashboard`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router yang menyajikan
 * ringkasan operasional usaha sesuai peran (RBAC) pengguna yang login:
 * - Pengguna dengan izin `reports:view` (Pemilik): melihat hierarki KPI omzet
 *   hari ini vs kemarin, stok menipis, status shift, jumlah menu aktif, transaksi
 *   terbaru, dan komposisi pembayaran.
 * - Pengguna operasional/kasir (tanpa `reports:view`): melihat status shift milik
 *   sendiri beserta daftar transaksi terbaru.
 *
 * Seluruh pengambilan data berjalan di server agar kredensial, query database,
 * dan logika otorisasi tidak pernah terkirim ke browser.
 */
import {
  BUSINESS_TYPE_LABELS,
  TIMEZONE_SHORT_LABELS,
} from "@/lib/constants/business";
/**
 * @file Halaman Utama Dashboard (`/dashboard`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router yang menyajikan
 * ringkasan operasional usaha sesuai peran (RBAC) pengguna yang login:
 * - Pengguna dengan izin `reports:view` (Pemilik): melihat hierarki KPI omzet
 *   hari ini vs kemarin, stok menipis, status shift, jumlah menu aktif, transaksi
 *   terbaru, dan komposisi pembayaran.
 * - Pengguna operasional/kasir (tanpa `reports:view`): melihat status shift milik
 *   sendiri beserta daftar transaksi terbaru.
 *
 * Seluruh pengambilan data berjalan di server agar kredensial, query database,
 * dan logika otorisasi tidak pernah terkirim ke browser.
 */
import { LOW_STOCK_THRESHOLD_UNITS } from "@/lib/constants/limits";
/**
 * @file Halaman Utama Dashboard (`/dashboard`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router yang menyajikan
 * ringkasan operasional usaha sesuai peran (RBAC) pengguna yang login:
 * - Pengguna dengan izin `reports:view` (Pemilik): melihat hierarki KPI omzet
 *   hari ini vs kemarin, stok menipis, status shift, jumlah menu aktif, transaksi
 *   terbaru, dan komposisi pembayaran.
 * - Pengguna operasional/kasir (tanpa `reports:view`): melihat status shift milik
 *   sendiri beserta daftar transaksi terbaru.
 *
 * Seluruh pengambilan data berjalan di server agar kredensial, query database,
 * dan logika otorisasi tidak pernah terkirim ke browser.
 */
import { TIMEZONE_UTC_OFFSETS } from "@/lib/datetime";
/**
 * @file Halaman Utama Dashboard (`/dashboard`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router yang menyajikan
 * ringkasan operasional usaha sesuai peran (RBAC) pengguna yang login:
 * - Pengguna dengan izin `reports:view` (Pemilik): melihat hierarki KPI omzet
 *   hari ini vs kemarin, stok menipis, status shift, jumlah menu aktif, transaksi
 *   terbaru, dan komposisi pembayaran.
 * - Pengguna operasional/kasir (tanpa `reports:view`): melihat status shift milik
 *   sendiri beserta daftar transaksi terbaru.
 *
 * Seluruh pengambilan data berjalan di server agar kredensial, query database,
 * dan logika otorisasi tidak pernah terkirim ke browser.
 */
import { formatRupiah } from "@/lib/money";
/**
 * @file Halaman Utama Dashboard (`/dashboard`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router yang menyajikan
 * ringkasan operasional usaha sesuai peran (RBAC) pengguna yang login:
 * - Pengguna dengan izin `reports:view` (Pemilik): melihat hierarki KPI omzet
 *   hari ini vs kemarin, stok menipis, status shift, jumlah menu aktif, transaksi
 *   terbaru, dan komposisi pembayaran.
 * - Pengguna operasional/kasir (tanpa `reports:view`): melihat status shift milik
 *   sendiri beserta daftar transaksi terbaru.
 *
 * Seluruh pengambilan data berjalan di server agar kredensial, query database,
 * dan logika otorisasi tidak pernah terkirim ke browser.
 */
import {
  getDashboardOperationalData,
  type DashboardLowStockItemDto,
  type DashboardOpenShiftDto,
  type DashboardPaymentBreakdownItemDto,
  type DashboardRecentSaleDto,
} from "@/services/dashboard.service";
/**
 * @file Halaman Utama Dashboard (`/dashboard`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router yang menyajikan
 * ringkasan operasional usaha sesuai peran (RBAC) pengguna yang login:
 * - Pengguna dengan izin `reports:view` (Pemilik): melihat hierarki KPI omzet
 *   hari ini vs kemarin, stok menipis, status shift, jumlah menu aktif, transaksi
 *   terbaru, dan komposisi pembayaran.
 * - Pengguna operasional/kasir (tanpa `reports:view`): melihat status shift milik
 *   sendiri beserta daftar transaksi terbaru.
 *
 * Seluruh pengambilan data berjalan di server agar kredensial, query database,
 * dan logika otorisasi tidak pernah terkirim ke browser.
 */
import { toTenantContext } from "@/services/tenant-context";
/**
 * @file Halaman Utama Dashboard (`/dashboard`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router yang menyajikan
 * ringkasan operasional usaha sesuai peran (RBAC) pengguna yang login:
 * - Pengguna dengan izin `reports:view` (Pemilik): melihat hierarki KPI omzet
 *   hari ini vs kemarin, stok menipis, status shift, jumlah menu aktif, transaksi
 *   terbaru, dan komposisi pembayaran.
 * - Pengguna operasional/kasir (tanpa `reports:view`): melihat status shift milik
 *   sendiri beserta daftar transaksi terbaru.
 *
 * Seluruh pengambilan data berjalan di server agar kredensial, query database,
 * dan logika otorisasi tidak pernah terkirim ke browser.
 */
import {
  getOnboardingStatus,
  getTenantSettings,
} from "@/services/tenant.service";

/**
 * Memaksa halaman selalu dirender dinamis pada setiap request karena ringkasan
 * omzet, shift, stok, dan sesi pengguna berubah secara real-time.
 */
export const dynamic = "force-dynamic";

// Ketebalan garis ikon Lucide yang diseragamkan di seluruh kartu dashboard.
const ICON_STROKE_WIDTH = 1.75;
// Palet kelas warna untuk batang komposisi metode pembayaran (berulang via modulo).
const PAYMENT_BAR_COLOR_CLASSES = [
  "bg-primary",
  "bg-chart-2",
  "bg-chart-3",
  "bg-chart-4",
] as const;

/**
 * Mengambil sesi pengguna terautentikasi di sisi server.
 *
 * `AuthError` diubah menjadi `null` agar pemanggil dapat mengarahkan pengguna ke
 * `/login` dengan aman, sementara error teknis lain tetap dilempar ulang supaya
 * tertangkap oleh error boundary Next.js.
 */
async function resolveAuthenticatedSession() {
  try {
    return await requireAuth();
  } catch (error) {
    if (error instanceof AuthError) {
      return null;
    }
    throw error;
  }
}

/**
 * Memformat kunci tanggal bisnis (`YYYY-MM-DD`) menjadi label tanggal bahasa
 * Indonesia lengkap beserta singkatan zona waktu tenant (WIB/WITA/WIT).
 *
 * Offset UTC tenant ditambahkan pada anchor tengah malam agar tanggal tidak
 * bergeser satu hari ketika zona waktu server berbeda dari zona waktu usaha.
 */
function formatBusinessDateLabel(
  dateKey: string,
  timezone: TenantTimezone,
): string {
  const offset = TIMEZONE_UTC_OFFSETS[timezone];
  const anchorDate = new Date(`${dateKey}T00:00:00${offset}`);
  const formatted = new Intl.DateTimeFormat("id-ID", {
    weekday: "long",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: timezone,
  }).format(anchorDate);

  return `${formatted} · ${TIMEZONE_SHORT_LABELS[timezone]}`;
}

/**
 * Memformat objek `Date` menjadi jam lokal `HH:mm` (format 24 jam) mengikuti
 * zona waktu tenant supaya waktu transaksi dan jam buka shift selalu konsisten.
 */
function formatLocalTime(date: Date, timezone: TenantTimezone): string {
  const parts = new Intl.DateTimeFormat("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: timezone,
  }).formatToParts(date);

  const hour = parts.find((part) => part.type === "hour")?.value ?? "00";
  const minute = parts.find((part) => part.type === "minute")?.value ?? "00";
  return `${hour}:${minute}`;
}

/**
 * Menyusun teks subjudul kartu "Status Shift" berdasarkan jumlah outlet aktif,
 * apakah modul shift diaktifkan, dan jumlah shift yang sedang terbuka.
 */
function getShiftCardSubtitle(
  moduleShift: boolean,
  openShiftCount: number,
  outletCount: number,
): string {
  if (outletCount > 1) {
    return moduleShift && openShiftCount > 0
      ? `${openShiftCount} aktif · ${outletCount} outlet`
      : `${outletCount} outlet`;
  }
  if (!moduleShift) {
    return "Modul shift nonaktif";
  }
  return openShiftCount > 0
    ? "Kasir siap melayani"
    : "Buka kasir sebelum transaksi";
}

/**
 * Merender pill indikator perubahan omzet hari ini dibanding kemarin
 * (naik, turun, atau sama).
 */
function renderRevenueDeltaPill(revenueDeltaPercent: number): ReactNode {
  if (revenueDeltaPercent > 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-800/30 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-900 tabular-nums">
        <TrendingUp
          aria-hidden="true"
          className="h-3.5 w-3.5 shrink-0"
          strokeWidth={ICON_STROKE_WIDTH}
        />
        <span>+{revenueDeltaPercent}% vs kemarin</span>
      </span>
    );
  }

  if (revenueDeltaPercent < 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-rose-700/40 bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-800 tabular-nums">
        <TrendingDown
          aria-hidden="true"
          className="h-3.5 w-3.5 shrink-0"
          strokeWidth={ICON_STROKE_WIDTH}
        />
        <span>{revenueDeltaPercent}% vs kemarin</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-2.5 py-0.5 text-xs font-semibold text-ink-secondary">
      <Minus
        aria-hidden="true"
        className="h-3.5 w-3.5 shrink-0"
        strokeWidth={ICON_STROKE_WIDTH}
      />
      <span>Sama vs kemarin</span>
    </span>
  );
}

interface KpiCardProps {
  label: string;
  href: string | null;
  actionHint: string;
  children: ReactNode;
}

/**
 * Merender kartu KPI standar. Jika `href` diberikan (pengguna memiliki izin dan
 * modul aktif), seluruh kartu menjadi tautan `<Link>` yang dapat diklik; jika
 * `null`, kartu dirender sebagai `<div>` statis.
 */
function renderKpiCard({ label, href, actionHint, children }: KpiCardProps) {
  const content = (
    <>
      <div className="min-w-0">
        <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
          {label}
        </p>
        {children}
      </div>
      {href ? (
        <span className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-primary">
          <span>{actionHint}</span>
          <ArrowUpRight
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0"
            strokeWidth={ICON_STROKE_WIDTH}
          />
        </span>
      ) : null}
    </>
  );

  if (href) {
    return (
      <Link
        href={href}
        className="flex min-h-11 min-w-0 cursor-pointer flex-col justify-between rounded-xl border border-border bg-card p-5 transition hover:border-primary/50 hover:bg-primary-soft/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
      >
        {content}
      </Link>
    );
  }

  return (
    <div className="flex min-w-0 flex-col justify-between rounded-xl border border-border bg-card p-5">
      {content}
    </div>
  );
}

interface RecentSalesSectionProps {
  recentSales: DashboardRecentSaleDto[];
  timezone: TenantTimezone;
  showOutletName: boolean;
  canReadSales: boolean;
  canOperatePos: boolean;
}

/**
 * Merender panel "Transaksi Terbaru" berisi maksimal 5 transaksi terakhir,
 * lengkap dengan badge status (Lunas/Batal), nama kasir, metode bayar, dan
 * empty state dengan pintasan ke layar Kasir.
 */
function renderRecentSalesSection({
  recentSales,
  timezone,
  showOutletName,
  canReadSales,
  canOperatePos,
}: RecentSalesSectionProps) {
  const timezoneLabel = TIMEZONE_SHORT_LABELS[timezone];

  return (
    <section
      aria-label="Transaksi terbaru"
      className="flex min-w-0 flex-col rounded-xl border border-border bg-card p-5 lg:col-span-7"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2 border-b border-border pb-3.5">
        <div className="min-w-0">
          <h2 className="text-base font-bold text-foreground">
            Transaksi Terbaru
          </h2>
          <p className="mt-0.5 text-xs text-ink-secondary">
            {showOutletName
              ? "5 transaksi terakhir pada cakupan outlet aktif."
              : "5 transaksi terakhir di outlet ini."}
          </p>
        </div>

        {canReadSales ? (
          <Link
            href="/dashboard/transactions"
            className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg px-2 text-sm font-semibold text-primary transition hover:bg-primary-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <span>Lihat semua</span>
            <ArrowRight
              aria-hidden="true"
              className="h-4 w-4 shrink-0"
              strokeWidth={ICON_STROKE_WIDTH}
            />
          </Link>
        ) : null}
      </div>

      {recentSales.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center px-4 py-10 text-center">
          <span
            aria-hidden="true"
            className="flex h-11 w-11 items-center justify-center rounded-full bg-secondary text-muted-foreground"
          >
            <Receipt
              className="h-5 w-5"
              strokeWidth={ICON_STROKE_WIDTH}
            />
          </span>
          <p className="mt-3 text-sm font-semibold text-foreground">
            Belum ada transaksi tercatat
          </p>
          <p className="mt-1 max-w-xs text-xs text-ink-secondary">
            Transaksi yang selesai di layar Kasir akan langsung muncul di sini.
          </p>
          {canOperatePos ? (
            <Link
              href="/pos"
              className="mt-4 inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <ShoppingCart
                aria-hidden="true"
                className="h-4 w-4 shrink-0"
                strokeWidth={ICON_STROKE_WIDTH}
              />
              <span>Buka Kasir</span>
            </Link>
          ) : null}
        </div>
      ) : (
        <ul className="mt-1 divide-y divide-border">
          {recentSales.map((sale) => {
            const isVoided = sale.status === "voided";
            return (
              <li
                key={sale.id}
                className="flex min-w-0 flex-col gap-2 py-3.5 first:pt-3 last:pb-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-semibold text-foreground tabular-nums">
                      {sale.receiptNumber}
                    </span>
                    <Badge variant={isVoided ? "destructive" : "success"}>
                      {isVoided ? (
                        <XCircle
                          aria-hidden="true"
                          strokeWidth={ICON_STROKE_WIDTH}
                        />
                      ) : (
                        <CheckCircle2
                          aria-hidden="true"
                          strokeWidth={ICON_STROKE_WIDTH}
                        />
                      )}
                      <span>{isVoided ? "Batal" : "Lunas"}</span>
                    </Badge>
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-ink-secondary">
                    <span className="tabular-nums">
                      {formatLocalTime(sale.soldAt, timezone)} {timezoneLabel}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{sale.cashierName}</span>
                    {sale.paymentMethodName ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{sale.paymentMethodName}</span>
                      </>
                    ) : null}
                    {showOutletName ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="truncate">{sale.outletName}</span>
                      </>
                    ) : null}
                  </div>
                </div>

                <p
                  className={`shrink-0 font-mono text-sm font-bold tabular-nums sm:text-right ${
                    isVoided
                      ? "text-muted-foreground line-through"
                      : "text-foreground"
                  }`}
                >
                  {formatRupiah(sale.total)}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

interface LowStockSectionProps {
  lowStockCount: number;
  lowStockItems: DashboardLowStockItemDto[];
  showOutletName: boolean;
  canManageStock: boolean;
}

/**
 * Merender panel "Perlu Perhatian Stok" untuk item yang habis atau menipis
 * dibanding konstanta `LOW_STOCK_THRESHOLD_UNITS`, termasuk jumlah sisa item
 * lain yang tidak muat di ringkasan.
 */
function renderLowStockSection({
  lowStockCount,
  lowStockItems,
  showOutletName,
  canManageStock,
}: LowStockSectionProps) {
  const remainingCount = Math.max(0, lowStockCount - lowStockItems.length);

  return (
    <section
      aria-label="Perlu perhatian stok"
      className="min-w-0 rounded-xl border border-border bg-card p-5"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2 border-b border-border pb-3.5">
        <div className="min-w-0">
          <h2 className="text-base font-bold text-foreground">
            Perlu Perhatian Stok
          </h2>
          <p className="mt-0.5 text-xs text-ink-secondary tabular-nums">
            Batas aman &gt; {LOW_STOCK_THRESHOLD_UNITS} unit.
          </p>
        </div>

        {canManageStock ? (
          <Link
            href="/dashboard/stock"
            className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-lg px-2 text-sm font-semibold text-primary transition hover:bg-primary-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
          >
            <span>Kelola stok</span>
            <ArrowRight
              aria-hidden="true"
              className="h-4 w-4 shrink-0"
              strokeWidth={ICON_STROKE_WIDTH}
            />
          </Link>
        ) : null}
      </div>

      {lowStockItems.length === 0 ? (
        <div className="flex items-start gap-2.5 pt-4 text-sm text-ink-secondary">
          <CheckCircle2
            aria-hidden="true"
            className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700"
            strokeWidth={ICON_STROKE_WIDTH}
          />
          <p>
            Semua stok berada di atas batas aman (&gt;{" "}
            {LOW_STOCK_THRESHOLD_UNITS} unit).
          </p>
        </div>
      ) : (
        <>
          <ul className="mt-1 divide-y divide-border">
            {lowStockItems.map((item, index) => {
              const numericQuantity = Number(item.quantity);
              const isOutOfStock =
                !Number.isFinite(numericQuantity) || numericQuantity <= 0;

              return (
                <li
                  key={`${item.itemId}-${index}`}
                  className="flex min-w-0 items-center justify-between gap-3 py-3 first:pt-3 last:pb-0"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-foreground">
                      {item.name}
                    </p>
                    {showOutletName ? (
                      <p className="truncate text-xs text-ink-secondary">
                        {item.outletName}
                      </p>
                    ) : null}
                  </div>

                  {isOutOfStock ? (
                    <Badge variant="destructive" className="shrink-0">
                      <AlertTriangle
                        aria-hidden="true"
                        strokeWidth={ICON_STROKE_WIDTH}
                      />
                      <span>Habis</span>
                    </Badge>
                  ) : (
                    <Badge variant="warning" className="shrink-0 tabular-nums">
                      <AlertTriangle
                        aria-hidden="true"
                        strokeWidth={ICON_STROKE_WIDTH}
                      />
                      <span>
                        Sisa{" "}
                        {formatQuantityDisplay(
                          item.quantity,
                          item.unitAllowDecimal,
                        )}{" "}
                        {item.unitSymbol}
                      </span>
                    </Badge>
                  )}
                </li>
              );
            })}
          </ul>

          {remainingCount > 0 ? (
            <p className="mt-3 border-t border-border pt-3 text-xs text-ink-secondary tabular-nums">
              +{remainingCount} item lainnya perlu dicek di halaman Stok.
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

/**
 * Merender panel "Komposisi Pembayaran Hari Ini" berupa daftar metode bayar dan
 * batang proporsi horizontal. Lebar batang dijaga pada rentang 0% sampai 100%
 * agar tidak meluber dari kontainer akibat pembulatan persentase.
 */
function renderPaymentBreakdownSection(
  paymentBreakdownToday: DashboardPaymentBreakdownItemDto[],
) {
  return (
    <section
      aria-label="Komposisi pembayaran hari ini"
      className="min-w-0 rounded-xl border border-border bg-card p-5"
    >
      <div className="border-b border-border pb-3.5">
        <h2 className="text-base font-bold text-foreground">
          Komposisi Pembayaran Hari Ini
        </h2>
        <p className="mt-0.5 text-xs text-ink-secondary">
          Proporsi kas laci tunai dan transaksi non-tunai hari ini.
        </p>
      </div>

      {paymentBreakdownToday.length === 0 ? (
        <div className="flex items-start gap-2.5 pt-4 text-sm text-ink-secondary">
          <Wallet
            aria-hidden="true"
            className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground"
            strokeWidth={ICON_STROKE_WIDTH}
          />
          <p>Belum ada pembayaran selesai hari ini.</p>
        </div>
      ) : (
        <ul className="mt-4 space-y-3.5">
          {paymentBreakdownToday.map((item, index) => {
            const barColorClass =
              PAYMENT_BAR_COLOR_CLASSES[
                index % PAYMENT_BAR_COLOR_CLASSES.length
              ];
            const barWidthPercent = Math.min(100, Math.max(0, item.percentage));

            return (
              <li
                key={`${item.methodName}-${item.methodType ?? "unknown"}-${index}`}
                className="min-w-0 space-y-1.5"
              >
                <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                  <div className="flex min-w-0 items-baseline gap-1.5">
                    <span className="truncate text-sm font-semibold text-foreground">
                      {item.methodName}
                    </span>
                    <span className="shrink-0 text-xs text-ink-secondary tabular-nums">
                      ({item.transactionCount})
                    </span>
                  </div>
                  <div className="shrink-0 text-right tabular-nums">
                    <span className="font-mono text-sm font-semibold text-foreground">
                      {formatRupiah(item.totalAmount)}
                    </span>
                    <span className="ml-2 text-xs text-ink-secondary">
                      {item.percentage}%
                    </span>
                  </div>
                </div>
                <div
                  aria-hidden="true"
                  className="h-2.5 w-full overflow-hidden rounded-full bg-secondary"
                >
                  <div
                    className={`h-full rounded-full ${barColorClass}`}
                    style={{ width: `${barWidthPercent}%` }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

interface CashierShiftSectionProps {
  moduleShift: boolean;
  myOpenShift: DashboardOpenShiftDto | null;
  timezone: TenantTimezone;
  showOutletName: boolean;
  canOperatePos: boolean;
}

/**
 * Merender panel "Status Shift Anda" untuk tampilan kasir/operasional (ketika
 * pengguna tidak memiliki akses `reports:view`), mencakup jam buka, kas awal,
 * dan tombol pintasan ke `/pos`.
 */
function renderCashierShiftSection({
  moduleShift,
  myOpenShift,
  timezone,
  showOutletName,
  canOperatePos,
}: CashierShiftSectionProps) {
  const timezoneLabel = TIMEZONE_SHORT_LABELS[timezone];

  const statusBadge = !moduleShift ? (
    <Badge variant="neutral">
      <Clock aria-hidden="true" strokeWidth={ICON_STROKE_WIDTH} />
      <span>Nonaktif</span>
    </Badge>
  ) : myOpenShift ? (
    <Badge variant="success">
      <CheckCircle2 aria-hidden="true" strokeWidth={ICON_STROKE_WIDTH} />
      <span>Shift Aktif</span>
    </Badge>
  ) : (
    <Badge variant="warning">
      <AlertTriangle aria-hidden="true" strokeWidth={ICON_STROKE_WIDTH} />
      <span>Belum Dibuka</span>
    </Badge>
  );

  const ctaLabel = !moduleShift
    ? "Buka Kasir"
    : myOpenShift
      ? "Lanjutkan di Kasir"
      : "Buka Shift di Kasir";

  return (
    <section
      aria-label="Status shift Anda"
      className="flex min-w-0 flex-col justify-between rounded-xl border border-border bg-card p-5 lg:col-span-5"
    >
      <div className="space-y-4">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border pb-3.5">
          <h2 className="text-base font-bold text-foreground">
            Status Shift Anda
          </h2>
          {statusBadge}
        </div>

        {!moduleShift ? (
          <p className="text-sm text-ink-secondary">
            Modul shift nonaktif. Anda dapat langsung mencatat transaksi di
            Kasir.
          </p>
        ) : myOpenShift ? (
          <dl className="space-y-3 text-sm">
            <div className="flex min-w-0 items-baseline justify-between gap-3">
              <dt className="text-ink-secondary">Dibuka pukul</dt>
              <dd className="font-mono font-semibold text-foreground tabular-nums">
                {formatLocalTime(myOpenShift.openedAt, timezone)}{" "}
                {timezoneLabel}
              </dd>
            </div>
            <div className="flex min-w-0 items-baseline justify-between gap-3">
              <dt className="text-ink-secondary">Kas awal</dt>
              <dd className="font-mono font-semibold text-foreground tabular-nums">
                {formatRupiah(myOpenShift.openingCash)}
              </dd>
            </div>
            {showOutletName ? (
              <div className="flex min-w-0 items-baseline justify-between gap-3">
                <dt className="text-ink-secondary">Outlet</dt>
                <dd className="truncate font-semibold text-foreground">
                  {myOpenShift.outletName}
                </dd>
              </div>
            ) : null}
          </dl>
        ) : (
          <p className="text-sm text-ink-secondary">
            Buka shift terlebih dahulu di layar Kasir sebelum melayani
            transaksi.
          </p>
        )}
      </div>

      {canOperatePos ? (
        <Link
          href="/pos"
          className="mt-5 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:w-fit"
        >
          <ShoppingCart
            aria-hidden="true"
            className="h-4 w-4 shrink-0"
            strokeWidth={ICON_STROKE_WIDTH}
          />
          <span>{ctaLabel}</span>
        </Link>
      ) : null}
    </section>
  );
}

/**
 * Komponen halaman utama dashboard berbasis server.
 *
 * Alur eksekusi:
 * 1. Verifikasi autentikasi; bila belum login, redirect ke `/login`.
 * 2. Hitung bendera izin RBAC per fitur untuk menyesuaikan kontrol dan tata letak.
 * 3. Ambil pengaturan tenant dan status onboarding secara paralel (`Promise.all`).
 * 4. Muat data operasional dashboard dengan konfigurasi zona waktu dan modul dari
 *    pengaturan tenant (berurutan karena bergantung pada hasil langkah 3).
 * 5. Tampilkan tata letak KPI Pemilik atau ringkasan shift kasir sesuai izin.
 */
export default async function DashboardPage() {
  // Langkah 1: Guard autentikasi; hentikan render dan alihkan ke `/login` jika
  // sesi tidak valid atau belum tersedia.
  const session = await resolveAuthenticatedSession();
  if (!session) {
    redirect("/login");
  }

  // Langkah 2: Susun konteks tenant dan evaluasi hak akses fitur di server agar
  // elemen UI dan data yang ditampilkan sesuai peran pengguna.
  const ctx = toTenantContext(session);
  const canViewReports = canAccess(session.role, "reports:view");
  const canReadSales = canAccess(session.role, "sales:read");
  const canOperatePos = canAccess(session.role, "pos:operate");
  const canManageStock = canAccess(session.role, "stock:manage");
  const canViewItems = canAccess(session.role, "items:view");

  // Langkah 3: Jalankan query pengaturan dan status onboarding secara paralel
  // dengan `Promise.all` untuk menghindari request waterfall.
  const [settings, onboardingStatus] = await Promise.all([
    getTenantSettings(ctx),
    getOnboardingStatus(ctx),
  ]);

  // Langkah 4: Query ini dijalankan setelah `settings` selesai karena membutuhkan
  // `timezone`, `moduleStock`, dan `moduleShift` milik tenant aktif.
  const dashboardData = await getDashboardOperationalData(ctx, {
    timezone: settings.timezone,
    moduleStock: settings.moduleStock,
    moduleShift: settings.moduleShift,
  });

  // Nama outlet hanya ditampilkan bila pengguna mencakup lebih dari satu outlet
  // agar tampilan usaha satu outlet tetap ringkas.
  const showOutletName = dashboardData.scopedOutletCount > 1;
  const todaySummary = dashboardData.todaySummary;
  const yesterdaySummary = dashboardData.yesterdaySummary;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="space-y-3">
        <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">
              Selamat datang, {session.name}
            </h1>
            <p className="mt-1 text-sm text-ink-secondary">
              Anda masuk sebagai{" "}
              <span className="font-semibold text-foreground">
                {ROLE_LABELS[session.role]}
              </span>{" "}
              di{" "}
              <span className="font-semibold text-foreground">
                {settings.name}
              </span>
              .
            </p>
          </div>

          {canViewReports ? (
            <div className="flex flex-wrap gap-2.5">
              <Link
                href="/dashboard/reports"
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-control-border bg-card px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <BarChart3
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-primary"
                  strokeWidth={ICON_STROKE_WIDTH}
                />
                <span>Lihat Laporan</span>
              </Link>
            </div>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <Calendar
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0"
              strokeWidth={ICON_STROKE_WIDTH}
            />
            <span>
              {formatBusinessDateLabel(
                dashboardData.todayDateKey,
                settings.timezone,
              )}
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Building2
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0"
              strokeWidth={ICON_STROKE_WIDTH}
            />
            <span>{BUSINESS_TYPE_LABELS[settings.businessType]}</span>
          </span>
          {showOutletName ? (
            <span className="inline-flex items-center gap-1.5 tabular-nums">
              <Store
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0"
                strokeWidth={ICON_STROKE_WIDTH}
              />
              <span>{dashboardData.scopedOutletCount} outlet aktif</span>
            </span>
          ) : null}
        </div>
      </div>

      {/* Hierarki KPI asimetris dan grid operasional dua zona untuk Pemilik; selain itu tampilkan panel shift kasir */}
      {canViewReports && todaySummary ? (
        <>
          <section aria-label="Ringkasan kinerja hari ini">
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="flex min-w-0 flex-col justify-between rounded-xl border-2 border-primary bg-primary-soft/50 p-5 sm:p-6 lg:col-span-5">
                <div className="min-w-0">
                  <p className="text-xs font-bold uppercase tracking-wide text-primary">
                    Omzet Hari Ini
                  </p>
                  <p className="mt-2 font-mono text-3xl font-bold tracking-tight text-foreground tabular-nums sm:text-4xl">
                    {formatRupiah(todaySummary.completedRevenue)}
                  </p>

                  {dashboardData.revenueDeltaPercent !== null &&
                  yesterdaySummary ? (
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {renderRevenueDeltaPill(dashboardData.revenueDeltaPercent)}
                      <span className="text-xs text-ink-secondary tabular-nums">
                        Kemarin{" "}
                        {formatRupiah(yesterdaySummary.completedRevenue)}
                      </span>
                    </div>
                  ) : null}
                </div>

                <p className="mt-4 text-xs text-ink-secondary tabular-nums">
                  {todaySummary.completedCount} transaksi selesai · Rata-rata{" "}
                  {formatRupiah(todaySummary.averageTicket)}
                  {todaySummary.voidedCount > 0
                    ? ` · ${todaySummary.voidedCount} batal (${formatRupiah(todaySummary.voidedTotal)})`
                    : ""}
                </p>
              </div>

              <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-3 lg:col-span-7">
                {renderKpiCard({
                  label: "Stok Menipis",
                  href:
                    settings.moduleStock && canManageStock
                      ? "/dashboard/stock"
                      : null,
                  actionHint: "Kelola stok",
                  children: settings.moduleStock ? (
                    <>
                      <div className="mt-2 flex items-center gap-1.5">
                        {dashboardData.lowStockCount > 0 ? (
                          <AlertTriangle
                            aria-hidden="true"
                            className="h-4 w-4 shrink-0 text-amber-800"
                            strokeWidth={ICON_STROKE_WIDTH}
                          />
                        ) : null}
                        <p
                          className={`text-xl font-bold leading-tight tabular-nums xl:text-2xl ${
                            dashboardData.lowStockCount > 0
                              ? "text-amber-800"
                              : "text-foreground"
                          }`}
                        >
                          {dashboardData.lowStockCount}
                        </p>
                      </div>
                      {dashboardData.lowStockCount === 0 ? (
                        <p className="mt-1.5 text-xs text-ink-secondary">
                          Semua stok aman
                        </p>
                      ) : null}
                    </>
                  ) : (
                    <>
                      <p className="mt-2 text-lg font-bold leading-tight text-foreground xl:text-2xl">
                        Nonaktif
                      </p>
                      <p className="mt-1.5 text-xs text-ink-secondary">
                        Modul stok nonaktif
                      </p>
                    </>
                  ),
                })}

                {renderKpiCard({
                  label: "Status Shift",
                  href: canOperatePos ? "/pos" : null,
                  actionHint: "Buka kasir",
                  children: (
                    <>
                      {settings.moduleShift ? (
                        <p
                          className={`mt-2 text-lg font-bold leading-tight xl:text-2xl ${
                            dashboardData.openShiftCount > 0
                              ? "text-emerald-800"
                              : "text-foreground"
                          }`}
                        >
                          {dashboardData.openShiftCount > 0
                            ? "Shift Aktif"
                            : "Belum Dibuka"}
                        </p>
                      ) : (
                        <p className="mt-2 text-lg font-bold leading-tight text-foreground xl:text-2xl">
                          Nonaktif
                        </p>
                      )}
                      <p className="mt-1.5 text-xs text-ink-secondary tabular-nums">
                        {getShiftCardSubtitle(
                          settings.moduleShift,
                          dashboardData.openShiftCount,
                          dashboardData.scopedOutletCount,
                        )}
                      </p>
                    </>
                  ),
                })}

                {renderKpiCard({
                  label: "Menu Aktif",
                  href: canViewItems ? "/dashboard/catalog" : null,
                  actionHint: "Lihat katalog",
                  children: (
                    <>
                      <p className="mt-2 text-xl font-bold leading-tight text-foreground tabular-nums xl:text-2xl">
                        {onboardingStatus.itemCount}
                      </p>
                      <p className="mt-1.5 text-xs text-ink-secondary tabular-nums">
                        {onboardingStatus.paymentMethodCount} metode bayar
                      </p>
                    </>
                  ),
                })}
              </div>
            </div>
          </section>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {renderRecentSalesSection({
              recentSales: dashboardData.recentSales,
              timezone: settings.timezone,
              showOutletName,
              canReadSales,
              canOperatePos,
            })}

            <div className="min-w-0 space-y-4 lg:col-span-5">
              {settings.moduleStock
                ? renderLowStockSection({
                    lowStockCount: dashboardData.lowStockCount,
                    lowStockItems: dashboardData.lowStockItems,
                    showOutletName,
                    canManageStock,
                  })
                : null}
              {renderPaymentBreakdownSection(
                dashboardData.paymentBreakdownToday,
              )}
            </div>
          </div>
        </>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {renderCashierShiftSection({
            moduleShift: settings.moduleShift,
            myOpenShift: dashboardData.myOpenShift,
            timezone: settings.timezone,
            showOutletName,
            canOperatePos,
          })}
          {renderRecentSalesSection({
            recentSales: dashboardData.recentSales,
            timezone: settings.timezone,
            showOutletName,
            canReadSales,
            canOperatePos,
          })}
        </div>
      )}
    </div>
  );
}