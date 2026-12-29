/**
 * @file rbac.ts
 * Guard autentikasi dan otorisasi berbasis peran/izin (RBAC) untuk route handler dan server code.
 *
 * Modul ini membungkus `getSession()` agar setiap endpoint terlindungi bisa langsung
 * melempar `AuthError` (401) saat belum login atau `ForbiddenError` (403) saat tidak
 * berwenang, sehingga kontrol akses terpusat dan tidak mudah terlewat.
 */
import type { UserRole } from "@/db/schema.mysql";
import { AuthError, ForbiddenError } from "./errors";
import { canAccess, ROLE_LABELS, type Permission } from "./permissions";
import { getSession, type AuthenticatedSession } from "./session";

// Re-export utilitas terkait agar file pemanggil cukup mengimpor dari `@/lib/auth/rbac`.
export { AuthError, ForbiddenError, canAccess, ROLE_LABELS, type Permission };

/**
 * Memastikan permintaan berasal dari pengguna yang memiliki sesi aktif dan valid.
 *
 * @returns Data sesi terautentikasi lengkap (user, tenant, peran, dan zona waktu).
 * @throws {AuthError} Jika cookie sesi tidak ada, tidak valid, kedaluwarsa, atau sudah dicabut.
 */
export async function requireAuth(): Promise<AuthenticatedSession> {
  const session = await getSession();
  if (!session) {
    throw new AuthError();
  }
  return session;
}

/**
 * Memastikan pengguna sudah login sekaligus memiliki salah satu peran yang diizinkan.
 *
 * @param allowedRoles Daftar peran (`owner`/`cashier`) yang boleh mengakses resource ini.
 * @returns Data sesi terautentikasi pengguna yang lolos pemeriksaan peran.
 * @throws {AuthError} Jika pengguna belum login.
 * @throws {ForbiddenError} Jika peran pengguna tidak termasuk dalam `allowedRoles`.
 */
export async function requireRole(
  allowedRoles: readonly UserRole[],
): Promise<AuthenticatedSession> {
  const session = await requireAuth();
  if (!allowedRoles.includes(session.role)) {
    throw new ForbiddenError();
  }
  return session;
}

/**
 * Memastikan pengguna sudah login sekaligus memiliki izin fitur (`Permission`) tertentu.
 * Pendekatan berbasis izin ini lebih fleksibel dibanding memeriksa peran secara langsung.
 *
 * @param permission Kode izin atomik yang diwajibkan.
 * @returns Data sesi terautentikasi pengguna yang lolos pemeriksaan izin.
 * @throws {AuthError} Jika pengguna belum login.
 * @throws {ForbiddenError} Jika peran pengguna tidak memiliki izin tersebut.
 */
export async function requirePermission(
  permission: Permission,
): Promise<AuthenticatedSession> {
  const session = await requireAuth();
  if (!canAccess(session.role, permission)) {
    throw new ForbiddenError();
  }
  return session;
}