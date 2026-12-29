/**
 * @file outlet.repository.ts
 * Repository untuk query outlet, relasi akses pengguna-outlet, dan kuota paket tenant.
 *
 * Isolasi query di file ini menjaga agar setiap pembacaan, penghitungan, maupun
 * penguncian baris outlet dan kuota `maxOutlets` selalu konsisten memakai filter
 * `tenantId` dan `isActive`.
 */
import { and, asc, count, eq } from "drizzle-orm";
import { outlets, tenants, userOutlets } from "@/db/schema.mysql";
import type { TenantPlan } from "@/lib/config/app-mode";
import type { DbExecutor } from "./types";

/** Data paket dan batas maksimum outlet milik satu tenant. */
export interface TenantEntitlementRow {
  /** ID unik tenant. */
  id: string;
  /** Paket langganan tenant yang menentukan fitur dan batas kuota. */
  plan: TenantPlan;
  /** Batas maksimum outlet aktif yang boleh dimiliki tenant. */
  maxOutlets: number;
}

/** Ringkasan detail profil outlet aktif untuk ditampilkan di UI atau struk. */
export interface OutletDetailRow {
  /** ID unik outlet. */
  id: string;
  /** Nama outlet. */
  name: string;
  /** Alamat fisik outlet (boleh null bila belum diisi). */
  address: string | null;
  /** Nomor telepon outlet (boleh null bila belum diisi). */
  phone: string | null;
}

/** Data yang diperlukan saat menambahkan baris outlet baru. */
export interface InsertOutletValues {
  /** ID unik outlet baru. */
  id: string;
  /** ID tenant pemilik outlet. */
  tenantId: string;
  /** Nama outlet. */
  name: string;
  /** Alamat fisik outlet (opsional/null). */
  address: string | null;
  /** Nomor telepon outlet (opsional/null). */
  phone: string | null;
  /** Status aktif outlet saat pertama kali dibuat. */
  isActive: boolean;
}

/** Data penghubung antara seorang pengguna dan satu outlet yang boleh diaksesnya. */
export interface InsertUserOutletValues {
  /** ID unik relasi `user_outlets`. */
  id: string;
  /** ID tenant untuk menjaga isolasi lintas tenant pada tabel relasi. */
  tenantId: string;
  /** ID pengguna yang diberi akses. */
  userId: string;
  /** ID outlet tujuan akses. */
  outletId: string;
}

/**
 * Mengunci baris outlet aktif di dalam transaksi (`SELECT ... FOR UPDATE`).
 * Dipakai saat membuka shift supaya dua request paralel tidak bisa sama-sama
 * menganggap outlet belum memiliki shift terbuka (mencegah race condition).
 *
 * @param exec Koneksi database atau objek transaksi aktif (`tx`).
 * @param tenantId ID tenant pemilik outlet.
 * @param outletId ID outlet yang ingin dikunci.
 * @returns `true` jika outlet aktif ditemukan dan berhasil dikunci, selain itu `false`.
 */
export async function lockOutletForUpdate(
  exec: DbExecutor,
  tenantId: string,
  outletId: string,
): Promise<boolean> {
  const [row] = await exec
    .select({ id: outlets.id })
    .from(outlets)
    .where(
      and(
        eq(outlets.id, outletId),
        eq(outlets.tenantId, tenantId),
        eq(outlets.isActive, true),
      ),
    )
    .limit(1)
    // Kunci baris outlet sampai transaksi berakhir agar request lain menunggu giliran.
    .for("update");

  return Boolean(row);
}

/**
 * Mengambil daftar ringkas seluruh outlet aktif milik satu tenant.
 * Biasanya digunakan sebagai fallback pemilik saat membaca laporan lintas outlet
 * bila tabel `user_outlets` untuk pengguna tersebut masih kosong.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant yang outletnya ingin diambil.
 * @returns Daftar `{ id, name }` outlet aktif terurut berdasarkan waktu buat lalu nama.
 */
export async function listActiveOutletsByTenant(
  exec: DbExecutor,
  tenantId: string,
): Promise<{ id: string; name: string }[]> {
  return exec
    .select({ id: outlets.id, name: outlets.name })
    .from(outlets)
    .where(and(eq(outlets.tenantId, tenantId), eq(outlets.isActive, true)))
    // Urutan deterministik: outlet yang dibuat lebih dulu tampil lebih atas.
    .orderBy(asc(outlets.createdAt), asc(outlets.name));
}

/**
 * Mengambil daftar outlet aktif milik tenant beserta alamat dan nomor teleponnya.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik outlet.
 * @returns Daftar detail outlet aktif terurut berdasarkan waktu buat lalu nama.
 */
export async function listActiveOutletDetailsByTenant(
  exec: DbExecutor,
  tenantId: string,
): Promise<OutletDetailRow[]> {
  return exec
    .select({
      id: outlets.id,
      name: outlets.name,
      address: outlets.address,
      phone: outlets.phone,
    })
    .from(outlets)
    .where(and(eq(outlets.tenantId, tenantId), eq(outlets.isActive, true)))
    .orderBy(asc(outlets.createdAt), asc(outlets.name));
}

/**
 * Membaca paket langganan dan batas maksimum outlet milik tenant tanpa mengunci baris.
 * Cocok untuk kebutuhan tampilan atau pemeriksaan awal yang hanya membaca data.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant yang ingin dibaca.
 * @returns Data paket dan kuota tenant, atau `null` bila tenant tidak ditemukan.
 */
export async function findTenantEntitlement(
  exec: DbExecutor,
  tenantId: string,
): Promise<TenantEntitlementRow | null> {
  const [row] = await exec
    .select({
      id: tenants.id,
      plan: tenants.plan,
      maxOutlets: tenants.maxOutlets,
    })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  return row ?? null;
}

/**
 * Membaca sekaligus mengunci baris kuota tenant di dalam transaksi (`FOR UPDATE`).
 * Dipakai saat pembuatan outlet baru agar dua request paralel tidak bisa sama-sama
 * lolos pengecekan `maxOutlets`.
 *
 * @param exec Objek transaksi aktif (`tx`) atau koneksi database.
 * @param tenantId ID tenant yang barisnya akan dikunci.
 * @returns Data paket dan kuota tenant, atau `null` bila tenant tidak ditemukan.
 */
export async function lockTenantEntitlementForUpdate(
  exec: DbExecutor,
  tenantId: string,
): Promise<TenantEntitlementRow | null> {
  const [row] = await exec
    .select({
      id: tenants.id,
      plan: tenants.plan,
      maxOutlets: tenants.maxOutlets,
    })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1)
    // Kunci baris tenant sebagai titik serialisasi sebelum menghitung dan menambah outlet.
    .for("update");

  return row ?? null;
}

/**
 * Menghitung jumlah outlet aktif milik satu tenant langsung di SQL.
 * Menggunakan `COUNT(*)` jauh lebih hemat memori dibandingkan memuat semua baris lalu
 * memakai `.length` di JavaScript.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant yang outlet aktifnya dihitung.
 * @returns Jumlah outlet aktif milik tenant.
 */
export async function countActiveOutletsByTenant(
  exec: DbExecutor,
  tenantId: string,
): Promise<number> {
  const [row] = await exec
    .select({ total: count() })
    .from(outlets)
    .where(and(eq(outlets.tenantId, tenantId), eq(outlets.isActive, true)));

  // Konversi ke Number karena hasil agregasi count di driver MySQL bisa berupa string/bigint.
  return Number(row?.total ?? 0);
}

/**
 * Menyimpan satu baris outlet baru ke tabel `outlets`.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param values Data outlet yang akan disimpan.
 */
export async function insertOutlet(
  exec: DbExecutor,
  values: InsertOutletValues,
): Promise<void> {
  await exec.insert(outlets).values(values);
}

/**
 * Menambahkan relasi akses antara pengguna dan outlet ke tabel `user_outlets`.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param values Data relasi pengguna dan outlet yang akan disimpan.
 */
export async function insertUserOutletLink(
  exec: DbExecutor,
  values: InsertUserOutletValues,
): Promise<void> {
  await exec.insert(userOutlets).values(values);
}

/**
 * Mengecek apakah sistem sudah memiliki minimal satu tenant terdaftar.
 * Berguna untuk alur setup awal tanpa perlu menghitung seluruh baris di tabel `tenants`.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @returns `true` jika setidaknya ada satu tenant, selain itu `false`.
 */
export async function hasAnyTenant(exec: DbExecutor): Promise<boolean> {
  // Cukup ambil 1 kolom dan `limit(1)` agar pengecekan keberadaan berjalan sangat cepat.
  const [row] = await exec.select({ id: tenants.id }).from(tenants).limit(1);
  return Boolean(row);
}
