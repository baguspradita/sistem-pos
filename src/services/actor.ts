/**
 * @file actor.ts
 * Utilitas ringan untuk mengambil nama tampilan pengguna (aktor) yang sedang
 * menjalankan aksi, misalnya untuk dicatat pada kolom `actorNameSnapshot` di audit log
 * atau riwayat transaksi.
 *
 * Selalu memfilter `userId` dan `tenantId` bersamaan agar nama pengguna dari
 * tenant lain tidak pernah bocor (isolasi multi-tenant).
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema.mysql";
import type { TenantContext } from "./tenant-context";

/**
 * Mengambil nama pengguna aktif di dalam tenant saat ini.
 * Jika baris pengguna tidak ditemukan (mis. data lama atau terhapus),
 * mengembalikan nilai cadangan `"Kasir"` agar pencatatan tidak gagal.
 *
 * @param ctx Konteks tenant dan pengguna dari sesi yang sudah terverifikasi.
 * @returns Nama pengguna saat ini, atau `"Kasir"` sebagai fallback.
 */
export async function getActorName(ctx: TenantContext): Promise<string> {
  // Filter tenantId wajib disertakan bersama userId untuk menjaga isolasi antar usaha.
  const [row] = await db
    .select({ name: users.name })
    .from(users)
    .where(and(eq(users.id, ctx.userId), eq(users.tenantId, ctx.tenantId)))
    .limit(1);

  // Gunakan fallback generik agar alur transaksi/audit tetap berjalan mulus.
  return row?.name ?? "Kasir";
}
