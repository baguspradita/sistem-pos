"use client";

import {
  BarChart3,
  Boxes,
  Home,
  LogOut,
  Menu,
  Package,
  Receipt,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Store,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { clearAllPosCartStorage } from "@/components/pos/pos-types";
import type { UserRole } from "@/db/schema.mysql";
import {
  canAccess,
  ROLE_LABELS,
  type Permission,
} from "@/lib/auth/permissions";
import type { AuthenticatedSession } from "@/lib/auth/session";
import { TIMEZONE_SHORT_LABELS } from "@/lib/constants/business";

interface NavItem {
  href: string;
  label: string;
  permission: Permission;
  icon:
    | "home"
    | "cart"
    | "receipt"
    | "reports"
    | "package"
    | "boxes"
    | "users"
    | "audit"
    | "settings";
}

const NAV_ITEMS: ReadonlyArray<NavItem> = [
  {
    href: "/dashboard",
    label: "Beranda",
    permission: "dashboard:view",
    icon: "home",
  },
  {
    href: "/pos",
    label: "Kasir",
    permission: "pos:operate",
    icon: "cart",
  },
  {
    href: "/dashboard/transactions",
    label: "Riwayat Transaksi",
    permission: "sales:read",
    icon: "receipt",
  },
  {
    href: "/dashboard/reports",
    label: "Laporan",
    permission: "reports:view",
    icon: "reports",
  },
  {
    href: "/dashboard/catalog",
    label: "Katalog",
    permission: "items:view",
    icon: "package",
  },
  {
    href: "/dashboard/stock",
    label: "Stok",
    permission: "stock:manage",
    icon: "boxes",
  },
  {
    href: "/dashboard/users",
    label: "Pengguna",
    permission: "users:view",
    icon: "users",
  },
  {
    href: "/dashboard/audit",
    label: "Log Audit",
    permission: "audit:view",
    icon: "audit",
  },
  {
    href: "/dashboard/settings",
    label: "Pengaturan",
    permission: "settings:manage",
    icon: "settings",
  },
];

const ROLE_BADGE_STYLES: Record<UserRole, string> = {
  owner: "bg-emerald-50 text-emerald-700 border-emerald-200",
  manager: "bg-sky-50 text-sky-700 border-sky-200",
  cashier: "bg-amber-50 text-amber-800 border-amber-200",
};

function renderNavIcon(icon: NavItem["icon"]) {
  switch (icon) {
    case "home":
      return <Home className="h-5 w-5 shrink-0" />;
    case "cart":
      return <ShoppingCart className="h-5 w-5 shrink-0" />;
    case "receipt":
      return <Receipt className="h-5 w-5 shrink-0" />;
    case "reports":
      return <BarChart3 className="h-5 w-5 shrink-0" />;
    case "package":
      return <Package className="h-5 w-5 shrink-0" />;
    case "boxes":
      return <Boxes className="h-5 w-5 shrink-0" />;
    case "users":
      return <Users className="h-5 w-5 shrink-0" />;
    case "audit":
      return <ShieldCheck className="h-5 w-5 shrink-0" />;
    case "settings":
      return <Settings className="h-5 w-5 shrink-0" />;
  }
}

interface DashboardShellProps {
  session: AuthenticatedSession;
  children: ReactNode;
}

export function DashboardShell({ session, children }: DashboardShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const visibleNavItems = NAV_ITEMS.filter((item) =>
    canAccess(session.role, item.permission),
  );

  async function handleLogout() {
    setIsLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      clearAllPosCartStorage();
      router.push("/login");
      router.refresh();
    }
  }

  function isRouteActive(href: string): boolean {
    if (href === "/dashboard") {
      return pathname === "/dashboard";
    }
    return pathname.startsWith(href);
  }

  const navigationList = (
    <nav aria-label="Menu utama" className="space-y-1.5">
      {visibleNavItems.map((item) => {
        const active = isRouteActive(item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={() => setMobileMenuOpen(false)}
            className={`flex min-h-[48px] items-center gap-3 rounded-xl px-4 py-2.5 text-sm font-semibold transition ${
              active
                ? "bg-emerald-600 text-white shadow-sm"
                : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            {renderNavIcon(item.icon)}
            <span>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );

  return (
    <div className="min-h-screen bg-slate-50 lg:flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-slate-200 lg:bg-white">
        <div className="flex h-16 items-center gap-3 border-b border-slate-200 px-5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white">
            <Store className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-bold text-slate-900">
              {session.tenantName}
            </p>
            <p className="text-xs text-slate-500">
              Zona {TIMEZONE_SHORT_LABELS[session.timezone]}
            </p>
          </div>
        </div>

        <div className="flex-1 px-4 py-5">{navigationList}</div>

        <div className="border-t border-slate-200 p-4 space-y-3">
          <div className="rounded-xl bg-slate-50 p-3">
            <p className="truncate text-sm font-semibold text-slate-900">
              {session.name}
            </p>
            <p className="truncate text-xs text-slate-500">{session.email}</p>
            <span
              className={`mt-2 inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${ROLE_BADGE_STYLES[session.role]}`}
            >
              {ROLE_LABELS[session.role]}
            </span>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            disabled={isLoggingOut}
            className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition hover:bg-slate-100 disabled:opacity-60"
          >
            <LogOut className="h-4 w-4" />
            <span>{isLoggingOut ? "Keluar..." : "Keluar"}</span>
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top Bar (Mobile & Desktop Context Header) */}
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-slate-200 bg-white px-4 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Buka menu navigasi"
              className="flex h-11 w-11 items-center justify-center rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-100 lg:hidden"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <p className="truncate text-base font-bold text-slate-900 lg:hidden">
                {session.tenantName}
              </p>
              <p className="hidden text-sm font-medium text-slate-500 lg:block">
                Sistem Kasir &amp; Operasional UMKM
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="hidden text-right sm:block">
              <p className="text-sm font-semibold text-slate-900">
                {session.name}
              </p>
              <p className="text-xs text-slate-500">
                {session.tenantName} • {TIMEZONE_SHORT_LABELS[session.timezone]}
              </p>
            </div>
            <span
              className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold ${ROLE_BADGE_STYLES[session.role]}`}
            >
              {ROLE_LABELS[session.role]}
            </span>
          </div>
        </header>

        {/* Mobile Slide-Over Drawer */}
        {mobileMenuOpen ? (
          <div className="fixed inset-0 z-40 flex lg:hidden">
            <div
              className="fixed inset-0 bg-slate-900/40"
              onClick={() => setMobileMenuOpen(false)}
              aria-hidden="true"
            />
            <div className="relative z-10 flex w-72 max-w-[85vw] flex-col bg-white shadow-xl">
              <div className="flex h-16 items-center justify-between border-b border-slate-200 px-4">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white">
                    <Store className="h-5 w-5" />
                  </div>
                  <p className="truncate text-sm font-bold text-slate-900">
                    {session.tenantName}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  aria-label="Tutup menu navigasi"
                  className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              <div className="flex-1 overflow-y-auto px-4 py-5">
                {navigationList}
              </div>

              <div className="border-t border-slate-200 p-4 space-y-3">
                <div className="rounded-xl bg-slate-50 p-3">
                  <p className="truncate text-sm font-semibold text-slate-900">
                    {session.name}
                  </p>
                  <p className="truncate text-xs text-slate-500">
                    {session.email}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  disabled={isLoggingOut}
                  className="flex w-full min-h-[44px] items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-60"
                >
                  <LogOut className="h-4 w-4" />
                  <span>{isLoggingOut ? "Keluar..." : "Keluar"}</span>
                </button>
              </div>
            </div>
          </div>
        ) : null}

        <main className="flex-1 px-4 py-6 sm:px-6 lg:px-8">{children}</main>
      </div>
    </div>
  );
}