/**
 * @file tenant-context.ts
 * Fondasi isolasi multi-tenant pada lapisan service.
 *
 * Setiap fungsi service bisnis menerima `TenantContext` (bukan `tenantId` mentah
 * dari body/query request klien) sehingga sumber identitas selalu berasal dari
 * sesi terverifikasi di server. Pola ini mencegah celah IDOR lintas usaha.
 */
import type { UserRole } from "@/db/schema.mysql";
import { ForbiddenError } from "@/lib/auth/errors";

/**
 * Identitas minimum pengguna dan usaha yang dipakai oleh seluruh service domain.
 */
export interface TenantContext {
  /** ID usaha (tenant) pemilik data yang sedang diakses. */
  tenantId: string;
  /** ID pengguna yang sedang login. */
  userId: string;
  /** Peran pengguna (`owner` atau `cashier`) untuk pengecekan RBAC. */
  role: UserRole;
}

/**
 * Menyaring objek sesi autentikasi menjadi `TenantContext` yang ramping
 * agar service domain tidak bergantung pada detail token/cookie sesi.
 *
 * @param session Data inti dari sesi autentikasi server.
 * @returns Objek `TenantContext` yang siap diteruskan ke service.
 */
export function toTenantContext(session: {
  tenantId: string;
  userId: string;
  role: UserRole;
}): TenantContext {
  return {
    tenantId: session.tenantId,
    userId: session.userId,
    role: session.role,
  };
}

/**
 * Memastikan sebuah resource benar-benar milik tenant pada konteks aktif.
 * Berfungsi sebagai lapisan pertahanan ganda (*defense-in-depth*) setelah
 * filter `WHERE tenant_id = ?` di query SQL.
 *
 * @param resourceTenantId Nilai `tenantId` dari data yang akan diakses/diubah.
 * @param ctx Konteks tenant milik pengguna yang sedang login.
 * @throws {ForbiddenError} Bila `resourceTenantId` kosong atau berbeda dari `ctx.tenantId`.
 */
export function assertSameTenant(
  resourceTenantId: string,
  ctx: TenantContext,
): void {
  // Tolak juga string kosong agar nilai tidak valid tidak pernah lolos sebagai milik tenant.
  if (!resourceTenantId || resourceTenantId !== ctx.tenantId) {
    throw new ForbiddenError(
      "Akses ditolak: resource bukan milik usaha Anda.",
    );
  }
}