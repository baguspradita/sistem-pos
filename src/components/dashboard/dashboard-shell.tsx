/**
 * @file Kerangka tata letak (shell) utama untuk seluruh halaman `/dashboard/*`.
 *
 * File ini adalah **Client Component** (`"use client"`) karena mengelola status
 * menu drawer mobile, dropdown akun pengguna, penanda rute aktif (`usePathname`),
 * dan proses keluar/logout.
 *
 * Struktur responsif yang disediakan:
 * - **Desktop (`lg:` ke atas)**: sidebar tetap di kiri + top bar + area konten utama.
 * - **Mobile (di bawah `lg`)**: top bar dengan tombol drawer samping (`Sheet`)
 *   dan navigasi cepat di bagian bawah layar (bottom nav).
 *
 * Daftar menu disaring berdasarkan peran pengguna (**RBAC**) melalui helper
 * `getVisibleNavGroups` dan `canAccess`. Penting: penyaringan di UI ini hanya
 * untuk kenyamanan tampilan; keamanan akses tetap divalidasi ulang di server.
 */
"use client";

import {
  BarChart3,
  Boxes,
  ChevronDown,
  Home,
  KeyRound,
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
import { ChangePasswordDialog } from "@/components/auth/change-password-dialog";
import { clearAllPosCartStorage } from "@/components/pos/pos-types";
import { BrandLogoLockup } from "@/components/ui/brand-logo-mark";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  canAccess,
  ROLE_LABELS,
  type Permission,
} from "@/lib/auth/permissions";
import type { AuthenticatedSession } from "@/lib/auth/session";
import { APP_NAME, APP_TAGLINE } from "@/lib/constants/brand";
import {
  getUserInitials,
  getVisibleNavGroups,
  type NavIconKey,
} from "@/lib/constants/navigation";

/**
 * Definisi satu tautan pada bar navigasi cepat mobile (bottom nav).
 */
interface MobileNavItem {
  /** Path tujuan saat ikon ditekan. */
  href: string;
  /** Label singkat di bawah ikon. */
  label: string;
  /** Izin RBAC minimum yang dibutuhkan agar tautan ini muncul. */
  permission: Permission;
  /** Kunci ikon yang dipetakan oleh {@link renderMobileNavIcon}. */
  icon: "dashboard" | "cart" | "package" | "reports";
}

// Empat rute yang paling sering dipakai di layar HP untuk navigasi cepat satu ketukan.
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

/**
 * Mengembalikan elemen ikon Lucide sesuai kunci menu pada bottom nav mobile.
 *
 * @param icon - Kunci ikon dari {@link MobileNavItem}.
 * @returns Komponen ikon berukuran `size-4` yang disembunyikan dari screen reader.
 */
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

/**
 * Mengembalikan elemen ikon Lucide untuk item menu di sidebar desktop dan drawer mobile.
 *
 * @param icon - Kunci ikon dari konfigurasi navigasi (`NavIconKey`).
 * @returns Komponen ikon berukuran `h-5 w-5`.
 */
function renderNavIcon(icon: NavIconKey) {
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

/**
 * Props untuk komponen kerangka {@link DashboardShell}.
 */
interface DashboardShellProps {
  /** Data sesi pengguna yang sedang login (nama, email, peran, nama usaha, zona waktu). */
  session: AuthenticatedSession;
  /** Konten halaman anak dari `src/app/dashboard/.../page.tsx`. */
  children: ReactNode;
}

/**
 * Membungkus halaman dashboard dengan sidebar, header akun, drawer mobile, dan bottom nav.
 *
 * @param props - Sesi aktif pengguna dan elemen halaman yang akan dirender.
 * @param props.session - Informasi identitas dan RBAC pengguna dari Server Component layout.
 * @param props.children - Elemen halaman dashboard aktif.
 * @returns Struktur layout lengkap dengan kontrol navigasi desktop dan mobile.
 */
export function DashboardShell({ session, children }: DashboardShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const userInitials = getUserInitials(session.name);

  // Saring grup menu sidebar dan tautan bottom nav sesuai izin peran (RBAC) pengguna.
  const visibleNavGroups = getVisibleNavGroups(session.role);
  const visibleMobileNavItems = MOBILE_NAV_ITEMS.filter((item) =>
    canAccess(session.role, item.permission),
  );

  /**
   * Mengakhiri sesi pengguna, membersihkan keranjang kasir lokal, lalu mengarahkan ke `/login`.
   * Pembersihan dan redirect diletakkan di `finally` agar pengguna tetap keluar
   * di sisi browser meskipun permintaan jaringan ke server gagal.
   */
  async function handleLogout() {
    setIsLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } finally {
      clearAllPosCartStorage();
      router.push("/login");
      // Segarkan cache Server Component Next.js agar data sesi lama tidak tersisa.
      router.refresh();
    }
  }

  /**
   * Menentukan apakah suatu tautan menu sedang aktif sesuai URL saat ini.
   *
   * `/dashboard` wajib dicocokkan persis (`===`) agar tidak ikut menyala saat
   * membuka sub-halaman seperti `/dashboard/catalog` atau `/dashboard/reports`.
   *
   * @param href - Path tautan menu yang diperiksa.
   * @returns `true` jika tautan cocok dengan halaman aktif.
   */
  function isRouteActive(href: string): boolean {
    if (href === "/dashboard") {
      return pathname === "/dashboard";
    }
    return pathname.startsWith(href);
  }

  /**
   * Merender daftar grup navigasi yang dipakai ulang di sidebar desktop dan drawer mobile.
   *
   * @param idPrefix - Awalan unik (`"desktop"` atau `"mobile"`) agar atribut `id`
   * dan `aria-labelledby` tidak berbenturan di dalam DOM yang sama.
   * @returns Elemen `<nav>` berisi tautan menu sesuai izin RBAC.
   */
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
                      // Tutup drawer mobile secara otomatis setelah pengguna memilih menu.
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
    <>
      {/* `Sheet` membungkus seluruh layout agar tombol trigger di header dan drawer mobile berbagi state yang sama. */}
      <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
      <div className="min-h-screen bg-background lg:flex lg:h-dvh lg:overflow-hidden">
        {/* Desktop Sidebar: tampil tetap di kiri hanya pada layar lebar (`lg:` ke atas). */}
        <aside className="hidden lg:flex lg:h-full lg:w-64 lg:shrink-0 lg:flex-col lg:border-r lg:border-border lg:bg-sidebar">
          <div className="flex h-16 items-center border-b border-border px-5">
            <BrandLogoLockup tone="light" size="sm" />
          </div>

          <div className="flex-1 overflow-y-auto px-4 py-5">
            {renderNavigation("desktop")}
          </div>
        </aside>

        {/* Main Column */}
        <div className="flex min-w-0 flex-1 flex-col lg:h-full lg:overflow-hidden">
          {/* Top Bar (Mobile & Desktop Context Header) */}
          <header className="sticky top-0 z-20 flex h-16 shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-4 sm:gap-3 sm:px-6">
            <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
              <SheetTrigger asChild>
                <button
                  type="button"
                  aria-label="Buka menu navigasi"
                  aria-expanded={mobileMenuOpen}
                  className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-xl border border-control-border bg-card px-3 text-sm font-semibold text-ink-secondary transition hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary lg:hidden"
                >
                  <Menu className="h-5 w-5 shrink-0" />
                  <span>Menu</span>
                </button>
              </SheetTrigger>
              <div className="min-w-0">
                <BrandLogoLockup tone="light" size="sm" className="lg:hidden" />
                <p className="hidden truncate text-sm font-medium text-muted-foreground lg:block">
                  {APP_TAGLINE}
                </p>
              </div>
            </div>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`Menu akun ${session.name}`}
                  className="group inline-flex min-h-11 max-w-[160px] shrink-0 cursor-pointer items-center gap-2.5 rounded-full py-1.5 pl-1.5 pr-3 text-left transition-all duration-150 hover:bg-secondary/80 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary data-[state=open]:bg-secondary sm:max-w-[260px]"
                >
                  <span
                    aria-hidden="true"
                    className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold tracking-wide text-primary-foreground"
                  >
                    {userInitials}
                  </span>
                  <span className="truncate text-sm font-medium text-foreground">
                    {session.name}
                  </span>
                  <ChevronDown
                    aria-hidden="true"
                    className="size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=open]:rotate-180"
                  />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                sideOffset={8}
                className="w-64 rounded-xl p-1.5 shadow-lg"
              >
                <DropdownMenuLabel className="p-2.5 font-normal">
                  <div className="flex items-center gap-3">
                    <span
                      aria-hidden="true"
                      className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary-soft text-xs font-semibold text-primary"
                    >
                      {userInitials}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <p className="truncate text-sm font-semibold text-foreground">
                          {session.name}
                        </p>
                        <span className="shrink-0 rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-medium text-primary">
                          {ROLE_LABELS[session.role]}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        {session.email}
                      </p>
                    </div>
                  </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator className="my-1" />
                {/* Tautan Pengaturan Usaha hanya muncul untuk peran dengan izin `settings:manage` (RBAC). */}
                {canAccess(session.role, "settings:manage") ? (
                  <DropdownMenuItem
                    asChild
                    className="cursor-pointer rounded-lg font-medium"
                  >
                    <Link href="/dashboard/settings">
                      <Settings
                        aria-hidden="true"
                        className="size-4 shrink-0 text-muted-foreground"
                      />
                      <span>Pengaturan Usaha</span>
                    </Link>
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem
                  onSelect={() => setChangePasswordOpen(true)}
                  className="min-h-11 cursor-pointer gap-2.5 rounded-lg px-3 text-sm font-medium text-foreground focus:bg-secondary"
                >
                  <KeyRound
                    strokeWidth={1.75}
                    aria-hidden="true"
                    className="size-4 shrink-0 text-ink-secondary"
                  />
                  <span>Ganti Kata Sandi</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator className="my-1" />
                <DropdownMenuItem
                  variant="destructive"
                  disabled={isLoggingOut}
                  onSelect={() => {
                    void handleLogout();
                  }}
                  className="cursor-pointer rounded-lg font-medium"
                >
                  <LogOut aria-hidden="true" className="size-4 shrink-0" />
                  <span>{isLoggingOut ? "Keluar..." : "Keluar"}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </header>

          {/* Accessible Mobile Slide-Over Drawer */}
          <SheetContent
            side="left"
            showCloseButton={false}
            className="flex w-72 max-w-[85vw] flex-col gap-0 border-r border-border bg-sidebar p-0 shadow-xl lg:hidden"
          >
            <div className="flex h-16 items-center justify-between border-b border-border px-4">
              <div className="flex min-w-0 items-center">
                <BrandLogoLockup tone="light" size="sm" />
                <SheetTitle className="sr-only">Menu Navigasi</SheetTitle>
                <SheetDescription className="sr-only">
                  Navigasi utama aplikasi {APP_NAME}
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
          </SheetContent>

          {/* Konten utama halaman; `pb-24` memberi ruang agar tidak tertutup bottom nav mobile. */}
          <main className="min-w-0 flex-1 px-4 pt-6 pb-24 sm:px-6 lg:overflow-y-auto lg:px-8 lg:pb-8">
            {children}
          </main>

          {/* Navigasi cepat bawah layar khusus mobile/tablet jika peran pengguna punya minimal 1 menu cepat. */}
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
      <ChangePasswordDialog
        open={changePasswordOpen}
        onOpenChange={setChangePasswordOpen}
      />
    </>
  );
}