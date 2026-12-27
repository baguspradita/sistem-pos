import { and, count, eq, inArray, sql } from "drizzle-orm";
import {
  AlertTriangle,
  BarChart3,
  Boxes,
  Building2,
  ChevronRight,
  Clock,
  Layers,
  Package,
  Receipt,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Users,
} from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { OnboardingChecklist } from "@/components/dashboard/onboarding-checklist";
import { db } from "@/db";
import { items, outlets, shifts, stockLevels } from "@/db/schema.mysql";
import { canAccess, ROLE_LABELS, type Permission } from "@/lib/auth/permissions";
import { AuthError, requireAuth } from "@/lib/auth/rbac";
import {
  BUSINESS_TYPE_LABELS,
  TIMEZONE_SHORT_LABELS,
} from "@/lib/constants/business";
import { LOW_STOCK_THRESHOLD_UNITS } from "@/lib/constants/limits";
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
    | "stock"
    | "users"
    | "settings"
    | "audit";
}

const QUICK_ACTIONS: ReadonlyArray<QuickActionItem> = [
  {
    href: "/pos",
    label: "Buka Layar Kasir",
    description: "Catat penjualan cepat dan cetak struk.",
    permission: "pos:operate",
    icon: "pos",
  },
  {
    href: "/dashboard/catalog",
    label: "Kelola Katalog",
    description: "Atur produk, jasa, harga, dan impor CSV.",
    permission: "items:view",
    icon: "catalog",
  },
  {
    href: "/dashboard/reports",
    label: "Laporan Penjualan",
    description: "Pantau omzet, metode bayar, dan shift.",
    permission: "reports:view",
    icon: "reports",
  },
  {
    href: "/dashboard/stock",
    label: "Stok & Mutasi",
    description: "Pantau stok masuk, koreksi, dan mutasi.",
    permission: "stock:manage",
    icon: "stock",
  },
  {
    href: "/dashboard/users",
    label: "Kelola Pengguna",
    description: "Tambah dan atur hak akses akun staf.",
    permission: "users:view",
    icon: "users",
  },
  {
    href: "/dashboard/settings",
    label: "Pengaturan Usaha",
    description: "Ubah profil, format struk, dan modul.",
    permission: "settings:manage",
    icon: "settings",
  },
  {
    href: "/dashboard/audit",
    label: "Log Audit",
    description: "Periksa jejak perubahan data usaha.",
    permission: "audit:view",
    icon: "audit",
  },
];

function renderQuickActionIcon(icon: QuickActionItem["icon"]) {
  const iconClass = "h-4 w-4 shrink-0";
  switch (icon) {
    case "pos":
      return <ShoppingCart aria-hidden="true" className={iconClass} />;
    case "catalog":
      return <Package aria-hidden="true" className={iconClass} />;
    case "reports":
      return <BarChart3 aria-hidden="true" className={iconClass} />;
    case "stock":
      return <Boxes aria-hidden="true" className={iconClass} />;
    case "users":
      return <Users aria-hidden="true" className={iconClass} />;
    case "settings":
      return <Settings aria-hidden="true" className={iconClass} />;
    case "audit":
      return <ShieldCheck aria-hidden="true" className={iconClass} />;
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

async function countOpenShiftsForScope(
  ctx: ReturnType<typeof toTenantContext>,
  assignedOutletIds: string[] | null,
): Promise<number> {
  if (assignedOutletIds !== null && assignedOutletIds.length === 0) {
    return 0;
  }

  const conditions = [
    eq(shifts.tenantId, ctx.tenantId),
    eq(shifts.status, "open"),
  ];
  if (assignedOutletIds !== null) {
    conditions.push(inArray(shifts.outletId, assignedOutletIds));
  }

  const [row] = await db
    .select({ total: count() })
    .from(shifts)
    .where(and(...conditions));
  return Number(row?.total ?? 0);
}

// Reuses the global low-stock threshold (5 units) because items has no per-item threshold column.
async function countLowStockItemsForScope(
  ctx: ReturnType<typeof toTenantContext>,
  assignedOutletIds: string[] | null,
): Promise<number> {
  if (assignedOutletIds !== null && assignedOutletIds.length === 0) {
    return 0;
  }

  const outletJoinCondition =
    assignedOutletIds === null
      ? and(eq(outlets.tenantId, ctx.tenantId), eq(outlets.isActive, true))
      : and(
          eq(outlets.tenantId, ctx.tenantId),
          eq(outlets.isActive, true),
          inArray(outlets.id, assignedOutletIds),
        );

  const [row] = await db
    .select({ total: sql<number>`COUNT(DISTINCT ${items.id})` })
    .from(items)
    .innerJoin(outlets, outletJoinCondition)
    .leftJoin(
      stockLevels,
      and(
        eq(stockLevels.tenantId, items.tenantId),
        eq(stockLevels.outletId, outlets.id),
        eq(stockLevels.itemId, items.id),
      ),
    )
    .where(
      and(
        eq(items.tenantId, ctx.tenantId),
        eq(items.isActive, true),
        eq(items.type, "barang"),
        eq(items.trackStock, true),
        sql`COALESCE(${stockLevels.quantity}, 0) <= ${LOW_STOCK_THRESHOLD_UNITS}`,
      ),
    );
  return Number(row?.total ?? 0);
}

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

export default async function DashboardPage() {
  const session = await resolveAuthenticatedSession();
  if (!session) {
    redirect("/login");
  }

  const ctx = toTenantContext(session);
  const canViewReports = canAccess(session.role, "reports:view");
  const isOwner = session.role === "owner";

  // Resolve manager outlet assignments once so shift and low-stock queries share the scope.
  const assignedOutletIds =
    canViewReports && !isOwner
      ? (await listUserOutlets(ctx)).map((outlet) => outlet.id)
      : null;

  const [
    settings,
    onboardingStatus,
    todaySummary,
    openShiftCount,
    lowStockCount,
  ] = await Promise.all([
    getTenantSettings(ctx),
    getOnboardingStatus(ctx),
    canViewReports
      ? getTodaySalesSummary(ctx)
      : Promise.resolve<BusinessReportSummaryDto | null>(null),
    canViewReports
      ? countOpenShiftsForScope(ctx, assignedOutletIds)
      : Promise.resolve(0),
    canViewReports
      ? countLowStockItemsForScope(ctx, assignedOutletIds)
      : Promise.resolve(0),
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
  const showOnboardingChecklist =
    isOwner || !onboardingStatus.onboardingCompleted;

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

          <div className="flex flex-wrap gap-2.5">
            {canAccess(session.role, "pos:operate") ? (
              <Link
                href="/pos"
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:bg-primary-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <ShoppingCart aria-hidden="true" className="h-4 w-4 shrink-0" />
                <span>Buka Kasir</span>
              </Link>
            ) : null}
            {canViewReports ? (
              <Link
                href="/dashboard/reports"
                className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-control-border bg-card px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              >
                <BarChart3
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-primary"
                />
                <span>Lihat Laporan</span>
              </Link>
            ) : null}
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <Building2 aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            <span>{BUSINESS_TYPE_LABELS[settings.businessType]}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Clock aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            <span>
              {TIMEZONE_SHORT_LABELS[settings.timezone]} ({settings.timezone})
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5 tabular-nums">
            <Receipt aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            <span>Struk {settings.receiptWidth} mm</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Layers aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            <span>
              Modul:{" "}
              {activeModules.length > 0
                ? activeModules.join(", ")
                : "Mode Dasar Kasir"}
            </span>
          </span>
        </div>
      </div>

      {/* Asymmetric KPI Hierarchy for Owner & Manager */}
      {canViewReports && todaySummary ? (
        <section aria-label="Ringkasan kinerja hari ini">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="min-w-0 rounded-xl border-2 border-primary bg-primary-soft/50 p-5 lg:col-span-5">
              <p className="text-xs font-bold uppercase tracking-wide text-primary">
                Omzet Hari Ini
              </p>
              <p className="mt-2 font-mono text-3xl font-bold tracking-tight text-foreground tabular-nums">
                {formatRupiah(todaySummary.completedRevenue)}
              </p>
              <p className="mt-2 text-xs text-ink-secondary tabular-nums">
                {todaySummary.completedCount} transaksi selesai · Rata-rata{" "}
                {formatRupiah(todaySummary.averageTicket)}
                {todaySummary.voidedCount > 0
                  ? ` · ${todaySummary.voidedCount} batal (${formatRupiah(todaySummary.voidedTotal)})`
                  : ""}
              </p>
            </div>

            <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-3 lg:col-span-7">
              <div className="min-w-0 rounded-xl border border-border bg-card p-5">
                <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                  Stok Menipis
                </p>
                {settings.moduleStock ? (
                  <>
                    <div className="mt-2 flex items-center gap-1.5">
                      {lowStockCount > 0 ? (
                        <AlertTriangle
                          aria-hidden="true"
                          className="h-4 w-4 shrink-0 text-amber-800"
                        />
                      ) : null}
                      <p
                        className={`text-xl font-bold leading-tight tabular-nums xl:text-2xl ${
                          lowStockCount > 0
                            ? "text-amber-800"
                            : "text-foreground"
                        }`}
                      >
                        {lowStockCount}
                      </p>
                    </div>
                    <p className="mt-1.5 text-xs text-ink-secondary tabular-nums">
                      {lowStockCount > 0
                        ? `Batas <= ${LOW_STOCK_THRESHOLD_UNITS} unit`
                        : "Semua stok aman"}
                    </p>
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
                )}
              </div>

              <div className="min-w-0 rounded-xl border border-border bg-card p-5">
                <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                  Status Shift
                </p>
                {settings.moduleShift ? (
                  <p
                    className={`mt-2 text-lg font-bold leading-tight xl:text-2xl ${
                      openShiftCount > 0
                        ? "text-emerald-800"
                        : "text-foreground"
                    }`}
                  >
                    {openShiftCount > 0 ? "Shift Aktif" : "Belum Dibuka"}
                  </p>
                ) : (
                  <p className="mt-2 text-lg font-bold leading-tight text-foreground xl:text-2xl">
                    Nonaktif
                  </p>
                )}
                <p className="mt-1.5 text-xs text-ink-secondary tabular-nums">
                  {getShiftCardSubtitle(
                    settings.moduleShift,
                    openShiftCount,
                    onboardingStatus.outletCount,
                  )}
                </p>
              </div>

              <div className="min-w-0 rounded-xl border border-border bg-card p-5">
                <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                  Menu Aktif
                </p>
                <p className="mt-2 text-xl font-bold leading-tight text-foreground tabular-nums xl:text-2xl">
                  {onboardingStatus.itemCount}
                </p>
                <p className="mt-1.5 text-xs text-ink-secondary tabular-nums">
                  {onboardingStatus.paymentMethodCount} metode bayar
                </p>
              </div>
            </div>
          </div>
        </section>
      ) : null}

      {/* Lower 2-Column Split: Onboarding Checklist + Quick Actions */}
      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
        {showOnboardingChecklist ? (
          <div className="min-w-0 lg:col-span-7">
            <OnboardingChecklist
              status={onboardingStatus}
              isOwner={isOwner}
              canManageCatalog={canAccess(session.role, "items:manage")}
              canOperatePos={canAccess(session.role, "pos:operate")}
            />
          </div>
        ) : null}

        <section
          aria-label="Aksi cepat"
          className={`min-w-0 rounded-xl border border-border bg-card p-5 ${
            showOnboardingChecklist ? "lg:col-span-5" : "lg:col-span-12"
          }`}
        >
          <h2 className="text-base font-bold text-foreground">Aksi Cepat</h2>
          <div
            className={
              showOnboardingChecklist
                ? "mt-4 space-y-2.5"
                : "mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3"
            }
          >
            {visibleQuickActions.map((action) => {
              const isPrimaryAction = action.href === "/pos";
              return (
                <Link
                  key={action.href}
                  href={action.href}
                  className={`group flex min-h-11 min-w-0 items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                    isPrimaryAction
                      ? "border-primary/60 bg-primary-soft/60 hover:bg-primary-soft"
                      : "border-border bg-card hover:border-primary-border hover:bg-secondary/60"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <div
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                        isPrimaryAction
                          ? "bg-primary text-primary-foreground"
                          : "bg-secondary text-primary"
                      }`}
                    >
                      {renderQuickActionIcon(action.icon)}
                    </div>
                    <div className="min-w-0">
                      <p
                        className={`truncate text-sm ${
                          isPrimaryAction
                            ? "font-bold text-primary"
                            : "font-semibold text-foreground group-hover:text-primary"
                        }`}
                      >
                        {action.label}
                      </p>
                      <p className="truncate text-xs text-ink-secondary">
                        {action.description}
                      </p>
                    </div>
                  </div>
                  <ChevronRight
                    aria-hidden="true"
                    className={`h-4 w-4 shrink-0 transition ${
                      isPrimaryAction
                        ? "text-primary"
                        : "text-muted-foreground group-hover:text-primary"
                    }`}
                  />
                </Link>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}