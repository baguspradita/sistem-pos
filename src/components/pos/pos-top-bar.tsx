"use client";

import {
  BarChart3,
  ChevronDown,
  Clock,
  Home,
  LogOut,
  Package,
  Receipt,
  Search,
  Settings,
  ShieldCheck,
  Store,
  UserCircle2,
  Warehouse,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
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
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { TenantTimezone, UserRole } from "@/db/schema.mysql";
import { canAccess, ROLE_LABELS } from "@/lib/auth/permissions";
import {
  clearAllPosCartStorage,
  formatReceiptDateTime,
  isSafeTenantLogoUrl,
  type PosOutletOption,
  type SerializedShift,
} from "./pos-types";

interface PosTopBarProps {
  tenantName: string;
  tenantLogoUrl: string | null;
  timezone: TenantTimezone;
  userName: string;
  userRole: UserRole;
  outlets: PosOutletOption[];
  selectedOutletId: string;
  onOutletChange: (outletId: string) => void;
  moduleShift: boolean;
  currentShift: SerializedShift | null;
  onOpenShiftDialog: (mode: "open" | "close") => void;
  onOpenCommandSearch: () => void;
}

export function PosTopBar({
  tenantName,
  tenantLogoUrl,
  timezone,
  userName,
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
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [brokenLogoUrl, setBrokenLogoUrl] = useState<string | null>(null);

  const selectedOutlet = outlets.find((outlet) => outlet.id === selectedOutletId);
  const activeLogoUrl =
    isSafeTenantLogoUrl(tenantLogoUrl) && brokenLogoUrl !== tenantLogoUrl
      ? tenantLogoUrl
      : null;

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

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-3 sm:px-4">
      <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
        {activeLogoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={activeLogoUrl}
            alt={`Logo ${tenantName}`}
            onError={() => setBrokenLogoUrl(activeLogoUrl)}
            className="size-7 shrink-0 rounded-lg border border-border bg-white object-contain"
          />
        ) : (
          <div className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Store className="size-4" />
          </div>
        )}
        <span className="truncate text-[15px] font-semibold text-foreground">
          {tenantName}
        </span>

        {outlets.length > 1 ? (
          <>
            <div className="hidden sm:block">
              <Select value={selectedOutletId} onValueChange={onOutletChange}>
                <SelectTrigger
                  aria-label="Pilih outlet aktif"
                  className="min-h-11 max-w-[200px] border-border bg-background text-sm font-medium"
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

            <div className="sm:hidden">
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
                        <Warehouse className="size-4" />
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

      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {moduleShift ? (
          <div className="flex items-center gap-1.5 sm:gap-2">
            <Badge
              variant="outline"
              className={
                currentShift
                  ? "hidden h-7 border-emerald-200 bg-emerald-50 px-2.5 text-xs font-medium text-emerald-800 sm:inline-flex"
                  : "hidden h-7 border-amber-200 bg-amber-50 px-2.5 text-xs font-medium text-amber-900 sm:inline-flex"
              }
            >
              <Clock className="size-3.5" />
              <span>
                {currentShift
                  ? `Shift buka (${formatReceiptDateTime(currentShift.openedAt, timezone).split(" ").slice(-2).join(" ")})`
                  : "Kasir tutup"}
              </span>
            </Badge>

            <Button
              type="button"
              variant={currentShift ? "outline" : "default"}
              onClick={() => onOpenShiftDialog(currentShift ? "close" : "open")}
              className="min-h-11 px-3 text-xs font-semibold sm:text-sm"
            >
              {currentShift ? "Tutup kasir" : "Buka kasir"}
            </Button>
          </div>
        ) : null}

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={onOpenCommandSearch}
              aria-label="Cari cepat produk (Ctrl+K)"
            >
              <Search className="size-5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Cari cepat (Ctrl+K)</TooltipContent>
        </Tooltip>

        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-11 gap-1.5 px-2.5"
                  aria-label="Menu akun"
                >
                  <UserCircle2 className="size-5 shrink-0" />
                  <span className="hidden max-w-[110px] truncate text-sm font-medium md:inline">
                    {userName}
                  </span>
                  <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>Menu akun</TooltipContent>
          </Tooltip>

          <DropdownMenuContent align="end" className="min-w-52">
            <DropdownMenuLabel className="py-1.5">
              <p className="truncate text-sm font-semibold text-foreground">
                {userName}
              </p>
              <p className="text-xs font-normal text-muted-foreground">
                {ROLE_LABELS[userRole]}
              </p>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />

            <DropdownMenuItem asChild>
              <Link href="/dashboard" className="flex items-center gap-2">
                <Home className="size-4" />
                <span>Beranda</span>
              </Link>
            </DropdownMenuItem>

            {canAccess(userRole, "sales:read") ? (
              <DropdownMenuItem asChild>
                <Link
                  href="/dashboard/transactions"
                  className="flex items-center gap-2"
                >
                  <Receipt className="size-4" />
                  <span>Riwayat Transaksi</span>
                </Link>
              </DropdownMenuItem>
            ) : null}

            {canAccess(userRole, "items:view") ? (
              <DropdownMenuItem asChild>
                <Link
                  href="/dashboard/catalog"
                  className="flex items-center gap-2"
                >
                  <Package className="size-4" />
                  <span>Katalog</span>
                </Link>
              </DropdownMenuItem>
            ) : null}

            {canAccess(userRole, "stock:manage") ? (
              <DropdownMenuItem asChild>
                <Link
                  href="/dashboard/stock"
                  className="flex items-center gap-2"
                >
                  <Warehouse className="size-4" />
                  <span>Stok</span>
                </Link>
              </DropdownMenuItem>
            ) : null}

            {canAccess(userRole, "reports:view") ? (
              <DropdownMenuItem asChild>
                <Link
                  href="/dashboard/reports"
                  className="flex items-center gap-2"
                >
                  <BarChart3 className="size-4" />
                  <span>Laporan</span>
                </Link>
              </DropdownMenuItem>
            ) : null}

            {canAccess(userRole, "audit:view") ? (
              <DropdownMenuItem asChild>
                <Link
                  href="/dashboard/audit"
                  className="flex items-center gap-2"
                >
                  <ShieldCheck className="size-4" />
                  <span>Log Audit</span>
                </Link>
              </DropdownMenuItem>
            ) : null}

            {canAccess(userRole, "settings:manage") ? (
              <DropdownMenuItem asChild>
                <Link
                  href="/dashboard/settings"
                  className="flex items-center gap-2"
                >
                  <Settings className="size-4" />
                  <span>Pengaturan</span>
                </Link>
              </DropdownMenuItem>
            ) : null}

            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onSelect={handleLogout}
              disabled={isLoggingOut}
            >
              <LogOut className="size-4" />
              <span>{isLoggingOut ? "Keluar..." : "Keluar"}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}