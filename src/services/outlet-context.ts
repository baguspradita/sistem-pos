/**
 * @file outlet-context.ts
 * Layanan resolusi konteks outlet (cabang) aktif untuk pengguna pada setiap request.
 *
 * Desain keamanan penting:
 * `outletId` sengaja TIDAK disimpan di dalam JWT/cookie sesi. Klien hanya
 * mengirimkan `outletId` pilihan, lalu server selalu memvalidasi keanggotaannya
 * terhadap tabel `user_outlets` dan status `outlets.isActive` di database.
 * Dengan cara ini, perubahan penugasan cabang atau penonaktifan outlet langsung
 * berlaku tanpa menunggu sesi pengguna kedaluwarsa.
 */
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { outlets, userOutlets } from "@/db/schema.mysql";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import type { TenantContext } from "./tenant-context";

/**
 * Ringkasan outlet aktif yang dapat dipilih dan diakses oleh seorang pengguna.
 */
export interface UserOutletDto {
  /** ID unik outlet (UUIDv7). */
  id: string;
  /** Nama cabang outlet. */
  name: string;
  /** Alamat fisik outlet, atau `null` bila belum diisi. */
  address: string | null;
  /** Nomor telepon outlet, atau `null` bila belum diisi. */
  phone: string | null;
}

/**
 * Mengambil daftar outlet aktif yang ditugaskan kepada pengguna saat ini.
 * Selaras dengan `resolveOutlet()` untuk seluruh role (`owner`, `cashier`).
 *
 * @param ctx Konteks tenant dan pengguna dari sesi aktif.
 * @returns Daftar outlet aktif milik pengguna, diurutkan dari yang paling lama dibuat.
 */
export async function listUserOutlets(
  ctx: TenantContext,
): Promise<UserOutletDto[]> {
  return db
    .select({
      id: outlets.id,
      name: outlets.name,
      address: outlets.address,
      phone: outlets.phone,
    })
    .from(userOutlets)
    .innerJoin(
      outlets,
      // Pastikan relasi outlet juga cocok secara tenantId (isolasi lintas usaha).
      and(
        eq(outlets.id, userOutlets.outletId),
        eq(outlets.tenantId, userOutlets.tenantId),
      ),
    )
    .where(
      and(
        eq(userOutlets.tenantId, ctx.tenantId),
        eq(userOutlets.userId, ctx.userId),
        eq(outlets.isActive, true),
      ),
    )
    .orderBy(asc(outlets.createdAt), asc(outlets.name));
}

/**
 * Menentukan outlet aktif untuk satu request. Outlet tidak disimpan di JWT:
 * klien mengirim `outletId`, server memvalidasi keanggotaan di `user_outlets`.
 * Bila pengguna hanya punya satu outlet, `outletId` boleh kosong agar alur
 * toko tunggal tetap praktis.
 *
 * @param ctx Konteks tenant dan pengguna dari sesi aktif.
 * @param requestedOutletId ID outlet yang diminta klien (opsional bila hanya punya 1 outlet).
 * @returns ID outlet valid yang sudah terverifikasi aktif dan berhak diakses.
 * @throws {ForbiddenError} Bila pengguna belum terdaftar di outlet mana pun atau mencoba mengakses outlet bukan miliknya.
 * @throws {ValidationError} Bila pengguna memiliki lebih dari satu outlet tetapi tidak memilih `outletId`.
 * @throws {NotFoundError} Bila outlet tidak ditemukan atau sudah dinonaktifkan.
 */
export async function resolveOutlet(
  ctx: TenantContext,
  requestedOutletId?: string | null,
): Promise<string> {
  // Langkah 1: Muat seluruh ID outlet yang ditugaskan kepada pengguna di tenant ini.
  const memberships = await db
    .select({ outletId: userOutlets.outletId })
    .from(userOutlets)
    .where(
      and(
        eq(userOutlets.tenantId, ctx.tenantId),
        eq(userOutlets.userId, ctx.userId),
      ),
    );

  const allowedOutletIds = memberships.map((row) => row.outletId);

  if (allowedOutletIds.length === 0) {
    throw new ForbiddenError("Anda belum terdaftar di outlet mana pun.");
  }

  // Langkah 2: Tolak segera jika klien mengirim ID outlet di luar daftar keanggotaan.
  if (requestedOutletId && !allowedOutletIds.includes(requestedOutletId)) {
    throw new ForbiddenError("Akses ditolak: outlet bukan milik Anda.");
  }

  // Langkah 3: Pengguna multi-cabang wajib menyebutkan outlet secara eksplisit
  // agar transaksi tidak salah masuk ke cabang lain.
  if (!requestedOutletId && allowedOutletIds.length > 1) {
    throw new ValidationError("Pilih outlet terlebih dahulu.");
  }

  const targetOutletId = requestedOutletId ?? allowedOutletIds[0];

  // Langkah 4: Pastikan outlet target masih ada, satu tenant, dan berstatus aktif.
  const [outlet] = await db
    .select({ id: outlets.id })
    .from(outlets)
    .where(
      and(
        eq(outlets.id, targetOutletId),
        eq(outlets.tenantId, ctx.tenantId),
        eq(outlets.isActive, true),
      ),
    )
    .limit(1);

  if (!outlet) {
    throw new NotFoundError("Outlet tidak ditemukan atau sudah tidak aktif.");
  }

  return outlet.id;
}
