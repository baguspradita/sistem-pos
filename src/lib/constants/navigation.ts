/**
 * @file navigation.ts
 * Konfigurasi struktur menu sidebar dashboard yang terhubung langsung dengan RBAC.
 *
 * Setiap item menu menyimpan `permission` yang sama dengan guard server di backend,
 * sehingga tampilan menu disaring otomatis lewat `canAccess()` agar pengguna hanya
 * melihat halaman yang memang boleh diakses perannya.
 */
import type { UserRole } from "@/db/schema.mysql";
import { canAccess, type Permission } from "@/lib/auth/permissions";

/** Kunci ikon abstrak yang dipetakan ke komponen ikon di sidebar UI. */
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

/** Definisi satu tautan menu navigasi beserta izin RBAC yang dibutuhkan. */
export interface NavItem {
  href: string;
  label: string;
  permission: Permission;
  icon: NavIconKey;
}

/** Definisi satu kelompok menu pada sidebar dashboard. */
export interface NavGroup {
  id: string;
  label: string;
  items: ReadonlyArray<NavItem>;
}

/** Daftar lengkap kelompok dan tautan menu aplikasi sebelum disaring berdasarkan peran. */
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
      {
        href: "/dashboard/audit",
        label: "Log Sistem",
        permission: "audit:view",
        icon: "audit",
      },
    ],
  },
];

/**
 * Menyaring kelompok menu navigasi agar hanya berisi tautan yang diizinkan bagi peran aktif.
 * Kelompok yang seluruh itemnya tersaring habis ikut dihapus dari hasil.
 *
 * @param role Peran pengguna saat ini (`owner` atau `cashier`).
 * @returns Daftar grup menu siap dirender di sidebar atau drawer mobile.
 */
export function getVisibleNavGroups(role: UserRole): NavGroup[] {
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => canAccess(role, item.permission)),
  })).filter((group) => group.items.length > 0);
}

/**
 * Membentuk inisial singkat (maksimal 2 huruf kapital) untuk avatar profil pengguna.
 * - Nama kosong menghasilkan `"U"`.
 * - Satu kata mengambil 2 huruf pertama.
 * - Lebih dari satu kata mengambil huruf awal kata pertama dan kata terakhir.
 *
 * @param name Nama lengkap pengguna.
 * @returns Inisial huruf besar 1 sampai 2 karakter.
 */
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
