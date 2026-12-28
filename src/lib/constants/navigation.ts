import type { UserRole } from "@/db/schema.mysql";
import { canAccess, type Permission } from "@/lib/auth/permissions";

export type NavIconKey =
  | "home"
  | "cart"
  | "receipt"
  | "reports"
  | "package"
  | "boxes"
  | "users"
  | "audit"
  | "settings";

export interface NavItem {
  href: string;
  label: string;
  permission: Permission;
  icon: NavIconKey;
}

export interface NavGroup {
  id: string;
  label: string;
  items: ReadonlyArray<NavItem>;
}

export const NAV_GROUPS: ReadonlyArray<NavGroup> = [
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

export function getVisibleNavGroups(role: UserRole): NavGroup[] {
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => canAccess(role, item.permission)),
  })).filter((group) => group.items.length > 0);
}

export function getUserInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return "U";
  }
  const firstWord = words[0];
  if (words.length === 1) {
    return firstWord.slice(0, 2).toUpperCase();
  }
  const lastWord = words[words.length - 1];
  return `${firstWord[0]}${lastWord[0]}`.toUpperCase();
}
