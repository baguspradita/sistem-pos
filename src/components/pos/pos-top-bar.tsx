/**
 * @file pos-top-bar.tsx
 * Bilah navigasi atas (header) layar kasir POS sekaligus drawer menu samping (`Sheet`).
 *
 * Tanggung jawab utama:
 * - Menampilkan tombol pembuka menu navigasi sesuai izin RBAC pengguna.
 * - Menampilkan logo dan nama toko (dengan fallback ke `<BrandLogoMark />` jika logo gagal dimuat).
 * - Menyediakan pemilih cabang/outlet aktif (hanya muncul bila pengguna memiliki lebih dari 1 outlet).
 * - Menampilkan indikator jam mulai shift dan tombol "Tutup kasir" saat modul shift aktif.
 * - Menyediakan pintasan pencarian cepat (`Ctrl+K`) dan menu akun termasuk tombol logout
 *   yang otomatis membersihkan seluruh keranjang `localStorage`.
 */
"use client";

import {
  BarChart3,
  Boxes,
  ChevronDown,
  Home,
  LogOut,
  Menu,
  Package,
  Receipt,
  Search,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Users,
  Warehouse,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { BrandLogoMark } from "@/components/ui/brand-logo-mark";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { TenantTimezone, UserRole } from "@/db/schema.mysql";
import { canAccess, ROLE_LABELS } from "@/lib/auth/permissions";
import {
  getUserInitials,
  getVisibleNavGroups,
  type NavIconKey,
} from "@/lib/constants/navigation";
import {
  clearAllPosCartStorage,
  isSafeTenantLogoUrl,
  type PosOutletOption,
  type SerializedShift,
} from "./pos-types";

/**
 * Properti komponen {@link PosTopBar}.
 */
interface PosTopBarProps {
  /** Nama usaha/tenant yang ditampilkan di header dan judul drawer menu. */
  tenantName: string;
  /** URL logo toko opsional (divalidasi terlebih dahulu sebelum dirender). */
  tenantLogoUrl: string | null;
  /** Zona waktu toko untuk memformat jam mulai shift. */
  timezone: TenantTimezone;
  /** Nama lengkap pengguna yang sedang login. */
  userName: string;
  /** Alamat email pengguna untuk ditampilkan di dropdown profil. */
  userEmail: string;
  /** Peran pengguna untuk menyaring menu navigasi dan tautan pengaturan. */
  userRole: UserRole;
  /** Daftar outlet yang boleh dipilih oleh pengguna. */
  outlets: PosOutletOption[];
  /** ID outlet yang sedang aktif. */
  selectedOutletId: string;
  /** Callback saat kasir mengganti outlet aktif. */
  onOutletChange: (outletId: string) => void;
  /** Menandai apakah modul shift kasir diaktifkan. */
  moduleShift: boolean;
  /** Data shift yang sedang berjalan, atau `null` jika kasir belum membuka shift. */
  currentShift: SerializedShift | null;
  /** Callback untuk membuka dialog buka/tutup kasir. */
  onOpenShiftDialog: (mode: "open" | "close") => void;
  /** Callback untuk membuka dialog pencarian cepat (`Ctrl+K`). */
  onOpenCommandSearch: () => void;
}

/**
 * Memetakan kunci ikon menu navigasi (`NavIconKey`) menjadi komponen ikon Lucide yang sesuai.
 *
 * @param icon Kunci ikon dari konfigurasi navigasi bersama.
 * @returns Elemen ikon Lucide berukuran seragam.
 */
function renderNavIcon(icon: NavIconKey) {
  switch (icon) {
    case "home":
      return (
        <Home
          strokeWidth={1.75}
          aria-hidden="true"
          className="size-5 shrink-0"
        />
      );
    case "cart":
      return (
        <ShoppingCart
          strokeWidth={1.75}
          aria-hidden="true"
          className="size-5 shrink-0"
        />
      );
    case "receipt":
      return (
        <Receipt
          strokeWidth={1.75}
          aria-hidden="true"
          className="size-5 shrink-0"
        />
      );
    case "reports":
      return (
        <BarChart3
          strokeWidth={1.75}
          aria-hidden="true"
          className="size-5 shrink-0"
        />
      );
    case "package":
      return (
        <Package
          strokeWidth={1.75}
          aria-hidden="true"
          className="size-5 shrink-0"
        />
      );
    case "boxes":
      return (
        <Boxes
          strokeWidth={1.75}
          aria-hidden="true"
          className="size-5 shrink-0"
        />
      );
    case "users":
      return (
        <Users
          strokeWidth={1.75}
          aria-hidden="true"
          className="size-5 shrink-0"
        />
      );
    case "audit":
      return (
        <ShieldCheck
          strokeWidth={1.75}
          aria-hidden="true"
          className="size-5 shrink-0"
        />
      );
    case "settings":
      return (
        <Settings
          strokeWidth={1.75}
          aria-hidden="true"
          className="size-5 shrink-0"
        />
      );
  }
}

/**
 * Memformat waktu pembukaan shift menjadi format 24 jam `HH:MM` sesuai zona waktu toko.
 * Locale `id-ID` bawaan memakai titik (`08.30`), sehingga diganti titik dua (`08:30`).
 *
 * @param isoValue Timestamp `openedAt` dalam format ISO 8601.
 * @param timezone Zona waktu toko.
 * @returns Jam mulai shift berformat `HH:MM` (atau teks asli jika tanggal tidak valid).
 */
function formatShiftOpenTime(isoValue: string, timezone: TenantTimezone): string {
  const date = new Date(isoValue);
  if (Number.isNaN(date.getTime())) {
    return isoValue;
  }

  return new Intl.DateTimeFormat("id-ID", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .format(date)
    .replace(".", ":");
}

/**
 * Komponen header utama layar kasir POS beserta drawer navigasi kiri.
 *
 * @param props Konfigurasi toko, pengguna, outlet aktif, status shift, dan callback aksi.
 * @returns Elemen header dan sheet navigasi yang dibungkus dalam satu konteks `Sheet`.
 */
export function PosTopBar({
  tenantName,
  tenantLogoUrl,
  timezone,
  userName,
  userEmail,
  userRole,
  outlets,
  selectedOutletId,
  onOutletChange,
  moduleShift,
  currentShift,
  onOpenShiftDialog,
  onOpenCommandSearch,
}: PosTopBarProps) {
  const router = useRouter();
  const [navOpen, setNavOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [brokenLogoUrl, setBrokenLogoUrl] = useState<string | null>(null);

  const selectedOutlet = outlets.find((outlet) => outlet.id === selectedOutletId);
  // Catat URL logo yang gagal dimuat agar langsung fallback ke ikon merek tanpa loop error.
  const activeLogoUrl =
    isSafeTenantLogoUrl(tenantLogoUrl) && brokenLogoUrl !== tenantLogoUrl
      ? tenantLogoUrl
      : null;
  const userInitials = getUserInitials(userName);
  const visibleNavGroups = getVisibleNavGroups(userRole);

  /**
   * Mengakhiri sesi pengguna melalui server, membersihkan semua keranjang lokal
   * dari seluruh outlet agar data tidak tertinggal, lalu mengarahkan ke `/login`.
   */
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

  const brandContent = (
    <>
      {activeLogoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={activeLogoUrl}
          alt={`Logo ${tenantName}`}
          width={36}
          height={36}
          onError={() => setBrokenLogoUrl(activeLogoUrl)}
          className="size-9 shrink-0 rounded-[10px] border border-border/70 bg-white p-1 object-contain"
        />
      ) : (
        <BrandLogoMark size="md" />
      )}
      <span className="truncate text-sm font-semibold tracking-tight text-foreground sm:text-[15px]">
        {tenantName}
      </span>
    </>
  );

  return (
    <Sheet open={navOpen} onOpenChange={setNavOpen}>
      <header className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-3 sm:gap-4 sm:px-5 lg:px-6">
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-3">
          <SheetTrigger asChild>
            <button
              type="button"
              aria-label="Buka menu navigasi"
              aria-expanded={navOpen}
              className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-lg px-2.5 text-sm font-medium text-ink-secondary transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:px-3"
            >
              <Menu
                strokeWidth={1.75}
                aria-hidden="true"
                className="size-5 shrink-0"
              />
              <span className="hidden sm:inline">Menu</span>
            </button>
          </SheetTrigger>

          <div
            aria-hidden="true"
            className="hidden h-5 w-px shrink-0 bg-border sm:block"
          />

          <div className="flex min-w-0 items-center gap-2 sm:gap-2.5">
            {brandContent}
          </div>

          {/* Pemilih cabang hanya ditampilkan jika akun memiliki akses ke lebih dari satu outlet. */}
          {outlets.length > 1 ? (
            <>
              {/* Desktop: tampilkan dropdown Select penuh agar nama outlet aktif langsung terbaca. */}
              <div className="hidden sm:block">
                <Select value={selectedOutletId} onValueChange={onOutletChange}>
                  <SelectTrigger
                    aria-label="Pilih outlet aktif"
                    className="min-h-11 max-w-[190px] border-border bg-secondary/40 text-sm font-medium"
                  >
                    <SelectValue placeholder="Pilih outlet" />
                  </SelectTrigger>
                  <SelectContent>
                    {outlets.map((outlet) => (
                      <SelectItem key={outlet.id} value={outlet.id}>
                        {outlet.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {/* Mobile: gunakan tombol ikon ringkas agar nama toko tidak terpotong di layar sempit. */}
              <div className="shrink-0 sm:hidden">
                <DropdownMenu>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          variant="outline"
                          size="icon"
                          aria-label={`Ganti outlet (${selectedOutlet?.name ?? "Outlet"})`}
                        >
                          <Warehouse
                            strokeWidth={1.75}
                            aria-hidden="true"
                            className="size-4"
                          />
                        </Button>
                      </DropdownMenuTrigger>
                    </TooltipTrigger>
                    <TooltipContent>
                      {selectedOutlet?.name ?? "Pilih outlet"}
                    </TooltipContent>
                  </Tooltip>
                  <DropdownMenuContent align="start" className="min-w-48">
                    <DropdownMenuLabel>Pilih outlet</DropdownMenuLabel>
                    <DropdownMenuSeparator />
                    {outlets.map((outlet) => (
                      <DropdownMenuItem
                        key={outlet.id}
                        onSelect={() => onOutletChange(outlet.id)}
                        className={
                          outlet.id === selectedOutletId
                            ? "bg-primary/10 font-semibold text-primary"
                            : ""
                        }
                      >
                        {outlet.name}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2 sm:gap-3">
          {moduleShift && currentShift ? (
            <>
              <div className="flex items-center gap-2 sm:gap-2.5">
                <span className="hidden items-center gap-1.5 text-xs font-medium text-ink-secondary tabular-nums sm:inline-flex">
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 rounded-full bg-emerald-600"
                  />
                  <span>
                    Shift {formatShiftOpenTime(currentShift.openedAt, timezone)}
                  </span>
                </span>

                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenShiftDialog("close")}
                  className="min-h-11 rounded-lg border-border bg-card px-3 text-xs font-medium text-ink-secondary hover:border-destructive/30 hover:bg-destructive/10 hover:text-destructive sm:px-3.5 sm:text-sm"
                >
                  Tutup kasir
                </Button>
              </div>

              <div
                aria-hidden="true"
                className="hidden h-6 w-px shrink-0 bg-border sm:block"
              />
            </>
          ) : null}

          <div className="flex items-center gap-1 sm:gap-1.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={onOpenCommandSearch}
                  aria-label="Cari cepat produk (Ctrl+K)"
                  className="min-h-11 min-w-11 rounded-lg text-ink-secondary hover:bg-secondary hover:text-foreground"
                >
                  <Search
                    strokeWidth={1.75}
                    aria-hidden="true"
                    className="size-5"
                  />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Cari cepat (Ctrl+K)</TooltipContent>
            </Tooltip>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`Menu akun ${userName}`}
                  className="group inline-flex min-h-11 max-w-[160px] shrink-0 cursor-pointer items-center gap-2 rounded-full py-1.5 pl-1.5 pr-2.5 text-left transition-all duration-150 hover:bg-secondary/80 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary data-[state=open]:bg-secondary md:max-w-[220px] md:gap-2.5 md:pr-3"
                >
                  <span
                    aria-hidden="true"
                    className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold tracking-wide text-primary-foreground"
                  >
                    {userInitials}
                  </span>
                  <span className="hidden truncate text-sm font-medium text-foreground md:inline">
                    {userName}
                  </span>
                  <ChevronDown
                    strokeWidth={1.75}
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
                          {userName}
                        </p>
                        <span className="shrink-0 rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-medium text-primary">
                          {ROLE_LABELS[userRole]}
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        {userEmail}
                      </p>
                    </div>
                  </div>
                </DropdownMenuLabel>
                <DropdownMenuSeparator className="my-1" />
                {canAccess(userRole, "settings:manage") ? (
                  <>
                    <DropdownMenuItem
                      asChild
                      className="cursor-pointer rounded-lg font-medium"
                    >
                      <Link href="/dashboard/settings">
                        <Settings
                          strokeWidth={1.75}
                          aria-hidden="true"
                          className="size-4 shrink-0 text-muted-foreground"
                        />
                        <span>Pengaturan Usaha</span>
                      </Link>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator className="my-1" />
                  </>
                ) : null}
                <DropdownMenuItem
                  variant="destructive"
                  disabled={isLoggingOut}
                  onSelect={() => {
                    void handleLogout();
                  }}
                  className="cursor-pointer rounded-lg font-medium"
                >
                  <LogOut
                    strokeWidth={1.75}
                    aria-hidden="true"
                    className="size-4 shrink-0"
                  />
                  <span>{isLoggingOut ? "Keluar..." : "Keluar"}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>

      {/* Drawer navigasi samping; daftar menu disaring otomatis berdasarkan izin peran (RBAC). */}
      <SheetContent
        side="left"
        showCloseButton={false}
        className="flex w-72 max-w-[85vw] flex-col gap-0 border-r border-border bg-sidebar p-0 shadow-xl"
      >
        <div className="flex h-16 items-center justify-between border-b border-border px-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandLogoMark size="md" />
            <SheetTitle className="truncate text-sm font-bold text-foreground">
              {tenantName}
            </SheetTitle>
            <SheetDescription className="sr-only">
              Navigasi utama aplikasi untuk {tenantName}
            </SheetDescription>
          </div>
          <SheetClose asChild>
            <button
              type="button"
              aria-label="Tutup menu navigasi"
              className="flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl text-ink-secondary transition hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
            >
              <X strokeWidth={1.75} aria-hidden="true" className="size-5" />
            </button>
          </SheetClose>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-5">
          <nav aria-label="Menu utama" className="space-y-5">
            {visibleNavGroups.map((group) => {
              const groupHeadingId = `pos-nav-group-${group.id}`;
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
                      const active = item.href === "/pos";
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          aria-current={active ? "page" : undefined}
                          onClick={() => setNavOpen(false)}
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
        </div>
      </SheetContent>
    </Sheet>
  );
}