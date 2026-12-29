/**
 * @file app-mode.ts
 * Konfigurasi paket tenant dan deteksi mode instalasi tunggal (single-tenant).
 *
 * File ini memungkinkan aplikasi yang sama berjalan baik sebagai SaaS multi-tenant
 * maupun instalasi khusus satu usaha hanya dengan mengatur env `SINGLE_TENANT_MODE`.
 */

/** Daftar paket langganan tenant yang tersedia pada aplikasi. */
export const TENANT_PLANS = ["single", "multi_outlet"] as const;

/** Tipe union paket tenant hasil turunan dari `TENANT_PLANS`. */
export type TenantPlan = (typeof TENANT_PLANS)[number];

/** Label paket tenant dalam Bahasa Indonesia untuk kebutuhan tampilan UI. */
export const TENANT_PLAN_LABELS: Record<TenantPlan, string> = {
  single: "Paket Satuan (1 Toko)",
  multi_outlet: "Paket Multi-Cabang",
};

/**
 * Mengecek apakah aplikasi sedang dijalankan dalam mode satu tenant (`SINGLE_TENANT_MODE=true`).
 * Nilai env dibersihkan dari spasi dan huruf besar/kecil agar konfigurasi lebih toleran.
 *
 * @returns `true` jika mode single-tenant aktif, `false` untuk mode multi-tenant default.
 */
export function isSingleTenantMode(): boolean {
  return process.env.SINGLE_TENANT_MODE?.trim().toLowerCase() === "true";
}
