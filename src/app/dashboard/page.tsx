import { and, count, eq, inArray } from "drizzle-orm";
import {
  ArrowRight,
  BarChart3,
  Building2,
  Clock,
  Layers,
  Package,
  Receipt,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Store,
  TrendingUp,
  Users,
} from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { OnboardingChecklist } from "@/components/dashboard/onboarding-checklist";
import { Card, CardContent } from "@/components/ui/card";
import { db } from "@/db";
import { shifts } from "@/db/schema.mysql";
import { canAccess, ROLE_LABELS, type Permission } from "@/lib/auth/permissions";
import { AuthError, requireAuth } from "@/lib/auth/rbac";
import {
  BUSINESS_TYPE_LABELS,
  TIMEZONE_SHORT_LABELS,
} from "@/lib/constants/business";
import { formatRupiah } from "@/lib/money";
import { listUserOutlets } from "@/services/outlet-context";
import {
  getTodaySalesSummary,
  type BusinessReportSummaryDto,
} from "@/services/report.service";
import { toTenantContext } from "@/services/tenant-context";
import {
  getOnboardingStatus,
  getTenantSettings,
} from "@/services/tenant.service";

export const dynamic = "force-dynamic";

interface QuickActionItem {
  href: string;
  label: string;
  description: string;
  permission: Permission;
  icon:
    | "pos"
    | "catalog"
    | "reports"
    | "audit"
    | "users"
    | "settings";
}

const QUICK_ACTIONS: ReadonlyArray<QuickActionItem> = [
  {
    href: "/pos",
    label: "Buka Kasir",
    description: "Catat penjualan cepat dan cetak struk transaksi.",
    permission: "pos:operate",
    icon: "pos",
  },
  {
    href: "/dashboard/catalog",
    label: "Kelola Katalog",
    description: "Atur produk, jasa, harga, kategori, dan impor CSV.",
    permission: "items:view",
    icon: "catalog",
  },
  {
    href: "/dashboard/reports",
    label: "Laporan Penjualan",
    description: "Pantau omzet, metode bayar, item terlaris, dan shift.",
    permission: "reports:view",
    icon: "reports",
  },
  {
    href: "/dashboard/audit",
    label: "Log Audit",
    description: "Periksa jejak perubahan data khusus Pemilik usaha.",
    permission: "audit:view",
    icon: "audit",
  },
  {
    href: "/dashboard/users",
    label: "Kelola Pengguna",
    description: "Tambah dan atur hak akses akun staf usaha.",
    permission: "users:view",
    icon: "users",
  },
  {
    href: "/dashboard/settings",
    label: "Pengaturan Usaha",
    description: "Ubah profil usaha, format struk, dan modul aktif.",
    permission: "settings:manage",
    icon: "settings",
  },
];

function renderQuickActionIcon(icon: QuickActionItem["icon"]) {
  switch (icon) {
    case "pos":
      return <ShoppingCart className="h-5 w-5 text-emerald-700" />;
    case "catalog":
      return <Package className="h-5 w-5 text-emerald-700" />;
    case "reports":
      return <BarChart3 className="h-5 w-5 text-emerald-700" />;
    case "audit":
      return <ShieldCheck className="h-5 w-5 text-emerald-700" />;
    case "users":
      return <Users className="h-5 w-5 text-emerald-700" />;
    case "settings":
      return <Settings className="h-5 w-5 text-emerald-700" />;
  }
}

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

async function countOpenShiftsForRole(
  ctx: ReturnType<typeof toTenantContext>,
): Promise<number> {
  if (ctx.role === "owner") {
    const [row] = await db
      .select({ total: count() })
      .from(shifts)
      .where(and(eq(shifts.tenantId, ctx.tenantId), eq(shifts.status, "open")));
    return Number(row?.total ?? 0);
  }

  const assignedOutlets = await listUserOutlets(ctx);
  if (assignedOutlets.length === 0) {
    return 0;
  }

  const outletIds = assignedOutlets.map((outlet) => outlet.id);
  const [row] = await db
    .select({ total: count() })
    .from(shifts)
    .where(
      and(
        eq(shifts.tenantId, ctx.tenantId),
        eq(shifts.status, "open"),
        inArray(shifts.outletId, outletIds),
      ),
    );
  return Number(row?.total ?? 0);
}

export default async function DashboardPage() {
  const session = await resolveAuthenticatedSession();
  if (!session) {
    redirect("/login");
  }

  const ctx = toTenantContext(session);
  const canViewReports = canAccess(session.role, "reports:view");

  const [settings, onboardingStatus, todaySummary, openShiftCount] =
    await Promise.all([
      getTenantSettings(ctx),
      getOnboardingStatus(ctx),
      canViewReports
        ? getTodaySalesSummary(ctx)
        : Promise.resolve<BusinessReportSummaryDto | null>(null),
      canViewReports ? countOpenShiftsForRole(ctx) : Promise.resolve(0),
    ]);

  const activeModules = [
    settings.moduleStock ? "Stok" : null,
    settings.moduleShift ? "Shift" : null,
    settings.moduleCustomer ? "Pelanggan" : null,
    settings.moduleTax ? "Pajak" : null,
  ].filter((name): name is string => name !== null);

  const visibleQuickActions = QUICK_ACTIONS.filter((action) =>
    canAccess(session.role, action.permission),
  );

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Selamat datang, {session.name}
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Anda masuk sebagai{" "}
            <span className="font-semibold text-slate-800">
              {ROLE_LABELS[session.role]}
            </span>{" "}
            di{" "}
            <span className="font-semibold text-slate-800">
              {settings.name}
            </span>
            .
          </p>
        </div>

        <div className="flex flex-wrap gap-2.5">
          {canAccess(session.role, "pos:operate") ? (
            <Link
              href="/pos"
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-emerald-700 px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:bg-emerald-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2"
            >
              <ShoppingCart className="h-4 w-4" />
              <span>Buka Kasir</span>
            </Link>
          ) : null}
          {canViewReports ? (
            <Link
              href="/dashboard/reports"
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 shadow-sm transition hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2"
            >
              <BarChart3 className="h-4 w-4 text-emerald-700" />
              <span>Lihat Laporan</span>
            </Link>
          ) : null}
        </div>
      </div>

      {/* Live KPI Cards for Owner & Manager */}
      {canViewReports && todaySummary ? (
        <section aria-label="Ringkasan kinerja hari ini">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="border-slate-200 py-5 shadow-sm ring-0 border">
              <CardContent className="space-y-1.5 px-5">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
                  <TrendingUp className="h-4 w-4 shrink-0 text-emerald-700" />
                  <span>Omzet Hari Ini</span>
                </div>
                <p className="text-2xl font-bold text-slate-900 tabular-nums">
                  {formatRupiah(todaySummary.completedRevenue)}
                </p>
                <p className="text-xs text-slate-600 tabular-nums">
                  Rata-rata {formatRupiah(todaySummary.averageTicket)}
                </p>
              </CardContent>
            </Card>

            <Card className="border-slate-200 py-5 shadow-sm ring-0 border">
              <CardContent className="space-y-1.5 px-5">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
                  <Receipt className="h-4 w-4 shrink-0 text-emerald-700" />
                  <span>Transaksi Hari Ini</span>
                </div>
                <p className="text-2xl font-bold text-slate-900 tabular-nums">
                  {todaySummary.completedCount}
                </p>
                <p className="text-xs text-slate-600 tabular-nums">
                  Dibatalkan: {todaySummary.voidedCount} (
                  {formatRupiah(todaySummary.voidedTotal)})
                </p>
              </CardContent>
            </Card>

            <Card className="border-slate-200 py-5 shadow-sm ring-0 border">
              <CardContent className="space-y-1.5 px-5">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
                  <Package className="h-4 w-4 shrink-0 text-emerald-700" />
                  <span>Item Aktif</span>
                </div>
                <p className="text-2xl font-bold text-slate-900 tabular-nums">
                  {onboardingStatus.itemCount}
                </p>
                <p className="text-xs text-slate-600 tabular-nums">
                  {onboardingStatus.paymentMethodCount} metode bayar aktif
                </p>
              </CardContent>
            </Card>

            <Card className="border-slate-200 py-5 shadow-sm ring-0 border">
              <CardContent className="space-y-1.5 px-5">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
                  <Store className="h-4 w-4 shrink-0 text-emerald-700" />
                  <span>Status Outlet &amp; Shift</span>
                </div>
                <p className="text-2xl font-bold text-slate-900 tabular-nums">
                  {onboardingStatus.outletCount} Outlet
                </p>
                <p className="text-xs text-slate-600 tabular-nums">
                  {settings.moduleShift
                    ? `${openShiftCount} shift sedang terbuka`
                    : "Modul shift nonaktif"}
                </p>
              </CardContent>
            </Card>
          </div>
        </section>
      ) : null}

      {/* Business Profile Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
            <Building2 className="h-4 w-4 text-emerald-700" />
            <span>Jenis Usaha</span>
          </div>
          <p className="mt-2 text-base font-bold text-slate-900">
            {BUSINESS_TYPE_LABELS[settings.businessType]}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
            <Clock className="h-4 w-4 text-emerald-700" />
            <span>Zona Waktu</span>
          </div>
          <p className="mt-2 text-base font-bold text-slate-900">
            {TIMEZONE_SHORT_LABELS[settings.timezone]} ({settings.timezone})
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
            <Receipt className="h-4 w-4 text-emerald-700" />
            <span>Format Struk</span>
          </div>
          <p className="mt-2 text-base font-bold text-slate-900">
            Kertas Thermal {settings.receiptWidth} mm
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
            <Layers className="h-4 w-4 text-emerald-700" />
            <span>Modul Aktif</span>
          </div>
          <p className="mt-2 text-base font-bold text-slate-900">
            {activeModules.length > 0
              ? activeModules.join(", ")
              : "Mode Dasar Kasir"}
          </p>
        </div>
      </div>

      {/* Quick Actions Grid */}
      <section aria-label="Aksi cepat" className="space-y-3">
        <h2 className="text-lg font-bold text-slate-900">Aksi Cepat</h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {visibleQuickActions.map((action) => (
            <Link
              key={action.href}
              href={action.href}
              className="group flex min-h-11 min-w-0 items-start justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-emerald-300 hover:bg-emerald-50/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2"
            >
              <div className="flex min-w-0 items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50">
                  {renderQuickActionIcon(action.icon)}
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-900 group-hover:text-emerald-800">
                    {action.label}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-600">
                    {action.description}
                  </p>
                </div>
              </div>
              <ArrowRight
                aria-hidden="true"
                className="mt-2.5 h-4 w-4 shrink-0 text-slate-400 transition group-hover:text-emerald-700"
              />
            </Link>
          ))}
        </div>
      </section>

      <OnboardingChecklist
        status={onboardingStatus}
        isOwner={session.role === "owner"}
        canManageCatalog={canAccess(session.role, "items:manage")}
        canOperatePos={canAccess(session.role, "pos:operate")}
      />
    </div>
  );
}