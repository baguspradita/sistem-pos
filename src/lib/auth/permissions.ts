/**
 * @file permissions.ts
 * Definisi daftar izin (permission) dan pemetaan hak akses per peran (RBAC).
 *
 * Satu sumber kebenaran ini dipakai bersama oleh:
 * - Backend (`requirePermission` di `rbac.ts` dan guard di service layer).
 * - Navigasi frontend (`getVisibleNavGroups` di `@/lib/constants/navigation`).
 * Tujuannya agar menu yang tampil di layar selalu konsisten dengan akses server.
 */
import type { UserRole } from "@/db/schema.mysql";

/**
 * Daftar seluruh kode izin atomik di aplikasi POS UMKM.
 * Format `<modul>:<aksi>` memudahkan pembacaan cakupan fitur tiap izin.
 */
export const PERMISSIONS = [
  "dashboard:view",
  "pos:operate",
  "shift:manage",
  "items:view",
  "items:manage",
  "stock:manage",
  "payment_methods:manage",
  "sales:read",
  "reports:view",
  "sales:void",
  "users:view",
  "users:manage",
  "settings:read",
  "settings:manage",
  "audit:view",
] as const;

/** Tipe union string dari seluruh izin yang terdaftar pada `PERMISSIONS`. */
export type Permission = (typeof PERMISSIONS)[number];

// Menggunakan ReadonlySet agar pengecekan hak akses berjalan konstan O(1)
// dan mencegah mutasi peta izin secara tidak sengaja saat runtime.
const ROLE_PERMISSIONS: Record<UserRole, ReadonlySet<Permission>> = {
  // Pemilik usaha memperoleh seluruh izin yang tersedia.
  owner: new Set<Permission>(PERMISSIONS),
  // Kasir dibatasi hanya pada operasional penjualan harian dan pembacaan data terkait.
  cashier: new Set<Permission>([
    "dashboard:view",
    "pos:operate",
    "shift:manage",
    "items:view",
    "sales:read",
    "settings:read",
  ]),
};

/** Label peran pengguna dalam Bahasa Indonesia untuk ditampilkan di antarmuka. */
export const ROLE_LABELS: Record<UserRole, string> = {
  owner: "Pemilik",
  cashier: "Kasir",
};

/**
 * Memeriksa apakah suatu peran memiliki izin tertentu.
 *
 * @param role Peran pengguna (`owner` atau `cashier`).
 * @param permission Kode izin yang ingin diverifikasi.
 * @returns `true` jika peran diizinkan, `false` jika tidak atau peran tidak dikenal.
 */
export function canAccess(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}