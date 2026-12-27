"use client";

import {
  BarChart3,
  Boxes,
  Home,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Receipt,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Users,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { clearAllPosCartStorage } from "@/components/pos/pos-types";
import { Badge } from "@/components/ui/badge";
import { BrandLogoMark } from "@/components/ui/brand-logo-mark";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import type { UserRole } from "@/db/schema.mysql";
import {
  canAccess,
  ROLE_LABELS,
  type Permission,
} from "@/lib/auth/permissions";
import type { AuthenticatedSession } from "@/lib/auth/session";
import { APP_TAGLINE } from "@/lib/constants/brand";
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

interface NavGroup {
  id: string;
  label: string;
  items: ReadonlyArray<NavItem>;
}

const NAV_GROUPS: ReadonlyArray<NavGroup> = [
  {
    id: "operasional",
    label: "Operasional",
    items: [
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
    ],
  },
  {
    id: "inventori",
    label: "Inventori",
    items: [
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
    ],
  },
  {
    id: "analisis",
    label: "Analisis",
    items: [
      {
        href: "/dashboard/reports",
        label: "Laporan",
        permission: "reports:view",
        icon: "reports",
      },
      {
        href: "/dashboard/audit",
        label: "Log Audit",
        permission: "audit:view",
        icon: "audit",
      },
    ],
  },
  {
    id: "sistem",
    label: "Sistem",
    items: [
      {
        href: "/dashboard/users",
        label: "Pengguna",
        permission: "users:view",
        icon: "users",
      },
      {
        href: "/dashboard/settings",
        label: "Pengaturan",
        permission: "settings:manage",
        icon: "settings",
      },
    ],
  },
];

const ROLE_BADGE_VARIANTS: Record<UserRole, "default" | "info" | "warning"> = {
  owner: "default",
  manager: "info",
  cashier: "warning",
};

interface MobileNavItem {
  href: string;
  label: string;
  permission: Permission;
  icon: "dashboard" | "cart" | "package" | "reports";
}

const MOBILE_NAV_ITEMS: ReadonlyArray<MobileNavItem> = [
  {
    href: "/dashboard",
    label: "Beranda",
    permission: "dashboard:view",
    icon: "dashboard",
  },
  {
    href: "/pos",
    label: "Kasir",
    permission: "pos:operate",
    icon: "cart",
  },
  {
    href: "/dashboard/catalog",
    label: "Katalog",
    permission: "items:view",
    icon: "package",
  },
  {
    href: "/dashboard/reports",
    label: "Laporan",
    permission: "reports:view",
    icon: "reports",
  },
];

function renderMobileNavIcon(icon: MobileNavItem["icon"]) {
  switch (icon) {
    case "dashboard":
      return <LayoutDashboard aria-hidden="true" className="size-4 shrink-0" />;
    case "cart":
      return <ShoppingCart aria-hidden="true" className="size-4 shrink-0" />;
    case "package":
      return <Package aria-hidden="true" className="size-4 shrink-0" />;
    case "reports":
      return <BarChart3 aria-hidden="true" className="size-4 shrink-0" />;
  }
}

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

  const visibleNavGroups = NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) =>
      canAccess(session.role, item.permission),
    ),
  })).filter((group) => group.items.length > 0);
  const visibleMobileNavItems = MOBILE_NAV_ITEMS.filter((item) =>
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

  function renderNavigation(idPrefix: string) {
    return (
      <nav aria-label="Menu utama" className="space-y-5">
        {visibleNavGroups.map((group) => {
          const groupHeadingId = `nav-group-${idPrefix}-${group.id}`;
          return (
            <div
              key={group.id}
              role="group"
              aria-labelledby={groupHeadingId}
              className="space-y-1.5"
            >
              <p
                id={groupHeadingId}
                className="px-3 text-xs font-semibold uppercase tracking-wider text-ink-secondary"
              >
                {group.label}
              </p>
              <div className="space-y-1">
                {group.items.map((item) => {
                  const active = isRouteActive(item.href);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      onClick={() => setMobileMenuOpen(false)}
                      className={`flex min-h-12 items-center gap-3 rounded-xl px-4 py-2.5 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                        active
                          ? "bg-primary text-primary-foreground"
                          : "text-ink-secondary hover:bg-secondary hover:text-foreground"
                      }`}
                    >
                      {renderNavIcon(item.icon)}
                      <span>{item.label}</span>
                    </Link>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>
    );
  }

  return (
    <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
      <div className="min-h-screen bg-background lg:flex">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-border lg:bg-sidebar">
          <div className="flex h-16 items-center gap-3 border-b border-border px-5">
            <BrandLogoMark size="md" />
            <div className="min-w-0">
              <p className="truncate text-sm font-bold text-foreground">
                {session.tenantName}
              </p>
              <p className="text-xs text-muted-foreground">
                Zona {TIMEZONE_SHORT_LABELS[session.timezone]}
              </p>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-5">
            {renderNavigation("desktop")}
          </div>

          <div className="border-t border-border p-4 space-y-3">
            <div className="rounded-xl bg-secondary p-3">
              <p className="truncate text-sm font-semibold text-foreground">
                {session.name}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {session.email}
              </p>
              <Badge
                variant={ROLE_BADGE_VARIANTS[session.role]}
                className="mt-2 px-2.5 font-semibold"
              >
                {ROLE_LABELS[session.role]}
              </Badge>
            </div>
            <button
              type="button"
              onClick={handleLogout}
              disabled={isLoggingOut}
              className="flex w-full min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-card px-4 py-2 text-sm font-semibold text-ink-secondary transition hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-60"
            >
              <LogOut className="h-4 w-4" />
              <span>{isLoggingOut ? "Keluar..." : "Keluar"}</span>
            </button>
          </div>
        </aside>

        {/* Main Column */}
        <div className="flex min-w-0 flex-1 flex-col">
          {/* Top Bar (Mobile & Desktop Context Header) */}
          <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-border bg-card px-4 sm:px-6">
            <div className="flex items-center gap-3 min-w-0">
              <SheetTrigger asChild>
                <button
                  type="button"
                  aria-label="Buka menu navigasi"
                  aria-expanded={mobileMenuOpen}
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-control-border bg-card px-3 text-sm font-semibold text-ink-secondary transition hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary lg:hidden"
                >
                  <Menu className="h-5 w-5 shrink-0" />
                  <span>Menu</span>
                </button>
              </SheetTrigger>
              <div className="min-w-0">
                <p className="truncate text-base font-bold text-foreground lg:hidden">
                  {session.tenantName}
                </p>
                <p className="hidden text-sm font-medium text-muted-foreground lg:block">
                  {APP_TAGLINE}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <div className="hidden text-right sm:block">
                <p className="text-sm font-semibold text-foreground">
                  {session.name}
                </p>
                <p className="text-xs text-muted-foreground">
                  {session.tenantName} •{" "}
                  {TIMEZONE_SHORT_LABELS[session.timezone]}
                </p>
              </div>
              <Badge
                variant={ROLE_BADGE_VARIANTS[session.role]}
                className="h-6 px-3 font-semibold"
              >
                {ROLE_LABELS[session.role]}
              </Badge>
            </div>
          </header>

          {/* Accessible Mobile Slide-Over Drawer */}
          <SheetContent
            side="left"
            showCloseButton={false}
            className="flex w-72 max-w-[85vw] flex-col gap-0 border-r border-border bg-sidebar p-0 shadow-xl lg:hidden"
          >
            <div className="flex h-16 items-center justify-between border-b border-border px-4">
              <div className="flex items-center gap-2.5 min-w-0">
                <BrandLogoMark size="md" />
                <SheetTitle className="truncate text-sm font-bold text-foreground">
                  {session.tenantName}
                </SheetTitle>
                <SheetDescription className="sr-only">
                  Navigasi utama aplikasi untuk {session.tenantName}
                </SheetDescription>
              </div>
              <SheetClose asChild>
                <button
                  type="button"
                  aria-label="Tutup menu navigasi"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-ink-secondary transition hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                >
                  <X className="h-5 w-5" />
                </button>
              </SheetClose>
            </div>

            <div className="flex-1 overflow-y-auto px-4 py-5">
              {renderNavigation("mobile")}
            </div>

            <div className="border-t border-border p-4 space-y-3">
              <div className="rounded-xl bg-secondary p-3">
                <p className="truncate text-sm font-semibold text-foreground">
                  {session.name}
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {session.email}
                </p>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                disabled={isLoggingOut}
                className="flex w-full min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-card px-4 py-2 text-sm font-semibold text-ink-secondary transition hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-60"
              >
                <LogOut className="h-4 w-4" />
                <span>{isLoggingOut ? "Keluar..." : "Keluar"}</span>
              </button>
            </div>
          </SheetContent>

          <main className="min-w-0 flex-1 px-4 pt-6 pb-24 sm:px-6 lg:px-8 lg:pb-8">
            {children}
          </main>

          {visibleMobileNavItems.length > 0 ? (
            <nav
              aria-label="Navigasi cepat mobile"
              className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card px-2 py-1.5 lg:hidden"
            >
              <div className="mx-auto flex max-w-lg min-w-0 items-stretch gap-1">
                {visibleMobileNavItems.map((item) => {
                  const active = isRouteActive(item.href);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      className={`flex min-h-12 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[11px] font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                        active
                          ? "bg-primary text-primary-foreground"
                          : "text-ink-secondary hover:bg-secondary hover:text-foreground"
                      }`}
                    >
                      {renderMobileNavIcon(item.icon)}
                      <span className="truncate">{item.label}</span>
                    </Link>
                  );
                })}
              </div>
            </nav>
          ) : null}
        </div>
      </div>
    </Sheet>
  );
}