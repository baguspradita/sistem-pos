/**
 * @file payment-method.repository.ts
 * Repository untuk mengelola master data metode pembayaran milik setiap tenant.
 *
 * Isolasi query di file ini memastikan aturan filter `tenantId`, pengecekan nama
 * duplikat tanpa membedakan huruf besar/kecil, serta penguncian baris saat mutasi
 * dijalankan secara konsisten.
 */
import { and, asc, eq, ne, sql, type SQL } from "drizzle-orm";
import { paymentMethods } from "@/db/schema.mysql";
import type { PaymentMethodType } from "@/db/schema.mysql";
import type { DbExecutor } from "./types";

/**
 * Tipe satu baris hasil `SELECT` dari tabel `payment_methods`.
 * Diturunkan otomatis dari skema Drizzle agar perubahan kolom langsung terdeteksi TypeScript.
 */
export type PaymentMethodRow = typeof paymentMethods.$inferSelect;

/** Data yang dibutuhkan untuk membuat master metode pembayaran baru. */
export interface InsertPaymentMethodInput {
  /** ID unik metode pembayaran. */
  id: string;
  /** ID tenant pemilik metode pembayaran. */
  tenantId: string;
  /** Nama tampilan metode pembayaran (misalnya "Tunai", "QRIS", "Transfer BCA"). */
  name: string;
  /** Kategori tipe metode sesuai enum skema (`cash`, non-tunai, dan lainnya). */
  type: PaymentMethodType;
  /** Status aktif metode pada layar kasir. */
  isActive: boolean;
  /** Penanda apakah kasir wajib memasukkan nomor referensi saat memilih metode ini. */
  requiresReference: boolean;
  /** Urutan tampil metode di UI kasir (angka kecil tampil lebih dulu). */
  sortOrder: number;
}

/**
 * Mengambil daftar metode pembayaran milik satu tenant.
 * Secara bawaan hanya metode aktif yang dikembalikan.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik data.
 * @param includeInactive Jika `true`, sertakan juga metode yang sudah dinonaktifkan.
 * @returns Daftar metode pembayaran terurut berdasarkan `sortOrder` lalu `name`.
 */
export async function listPaymentMethods(
  exec: DbExecutor,
  tenantId: string,
  includeInactive = false,
): Promise<PaymentMethodRow[]> {
  // Kumpulkan syarat filter ke array agar kondisi opsional mudah digabung dengan `and(...)`.
  const conditions: SQL<unknown>[] = [eq(paymentMethods.tenantId, tenantId)];
  if (!includeInactive) {
    conditions.push(eq(paymentMethods.isActive, true));
  }

  return exec
    .select()
    .from(paymentMethods)
    .where(and(...conditions))
    .orderBy(asc(paymentMethods.sortOrder), asc(paymentMethods.name));
}

/**
 * Mengambil khusus metode pembayaran yang aktif milik satu tenant.
 * Helper ini membungkus `listPaymentMethods` agar niat pemanggil lebih jelas.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik data.
 * @returns Daftar metode pembayaran aktif.
 */
export async function listActivePaymentMethods(
  exec: DbExecutor,
  tenantId: string,
): Promise<PaymentMethodRow[]> {
  return listPaymentMethods(exec, tenantId, false);
}

/**
 * Mencari satu metode pembayaran berdasarkan ID di dalam ruang lingkup tenant.
 * Filter `tenantId` mencegah pengguna satu tenant mengakses data milik tenant lain.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik data.
 * @param paymentMethodId ID metode pembayaran yang dicari.
 * @returns Baris metode pembayaran bila ditemukan, atau `null`.
 */
export async function findPaymentMethodById(
  exec: DbExecutor,
  tenantId: string,
  paymentMethodId: string,
): Promise<PaymentMethodRow | null> {
  const [row] = await exec
    .select()
    .from(paymentMethods)
    .where(
      and(
        eq(paymentMethods.tenantId, tenantId),
        eq(paymentMethods.id, paymentMethodId),
      ),
    )
    .limit(1);

  return row ?? null;
}

/**
 * Mengambil sekaligus mengunci seluruh baris metode pembayaran milik tenant (`FOR UPDATE`).
 * Dipakai pada operasi transaksi sensitif (misalnya menjaga minimal satu metode aktif
 * tetap tersedia atau mencegah bentrok penonaktifan paralel).
 *
 * @param exec Objek transaksi aktif (`tx`) atau koneksi database.
 * @param tenantId ID tenant pemilik data.
 * @returns Daftar metode pembayaran yang terkunci, terurut konsisten berdasarkan `id`.
 */
export async function listPaymentMethodsForUpdate(
  exec: DbExecutor,
  tenantId: string,
): Promise<PaymentMethodRow[]> {
  return exec
    .select()
    .from(paymentMethods)
    .where(eq(paymentMethods.tenantId, tenantId))
    // Urutan lock berdasarkan `id` selalu konsisten agar meminimalkan risiko deadlock antar transaksi.
    .orderBy(asc(paymentMethods.id))
    .for("update");
}

/**
 * Mencari metode pembayaran berdasarkan nama tanpa membedakan huruf besar atau kecil.
 * Biasanya dipakai untuk memvalidasi agar satu tenant tidak membuat dua metode bernama sama.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik data.
 * @param name Nama metode pembayaran yang ingin dicek.
 * @param excludeId ID metode yang dikecualikan (berguna saat edit agar tidak bentrok dengan dirinya sendiri).
 * @returns Baris yang memiliki nama sama jika ditemukan, atau `null`.
 */
export async function findPaymentMethodByNameInsensitive(
  exec: DbExecutor,
  tenantId: string,
  name: string,
  excludeId?: string,
): Promise<PaymentMethodRow | null> {
  const conditions: SQL<unknown>[] = [
    eq(paymentMethods.tenantId, tenantId),
    // Nilai `name.toLowerCase()` dikirim sebagai parameter terikat oleh Drizzle sehingga aman dari SQL injection.
    sql`LOWER(${paymentMethods.name}) = ${name.toLowerCase()}`,
  ];
  if (excludeId) {
    conditions.push(ne(paymentMethods.id, excludeId));
  }

  const [row] = await exec
    .select()
    .from(paymentMethods)
    .where(and(...conditions))
    .limit(1);

  return row ?? null;
}

/**
 * Menambahkan master metode pembayaran baru ke tabel `payment_methods`.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param input Data metode pembayaran yang akan disimpan.
 */
export async function insertPaymentMethod(
  exec: DbExecutor,
  input: InsertPaymentMethodInput,
): Promise<void> {
  await exec.insert(paymentMethods).values({
    id: input.id,
    tenantId: input.tenantId,
    name: input.name,
    type: input.type,
    isActive: input.isActive,
    requiresReference: input.requiresReference,
    sortOrder: input.sortOrder,
  });
}

/**
 * Memperbarui sebagian kolom metode pembayaran milik tenant tertentu.
 * Hanya properti yang diberikan pada `patch` yang akan diubah di database.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik data.
 * @param paymentMethodId ID metode pembayaran yang diperbarui.
 * @param patch Kumpulan field opsional yang ingin diubah.
 */
export async function updatePaymentMethodById(
  exec: DbExecutor,
  tenantId: string,
  paymentMethodId: string,
  patch: {
    name?: string;
    requiresReference?: boolean;
    isActive?: boolean;
    sortOrder?: number;
  },
): Promise<void> {
  await exec
    .update(paymentMethods)
    .set(patch)
    .where(
      and(
        eq(paymentMethods.tenantId, tenantId),
        eq(paymentMethods.id, paymentMethodId),
      ),
    );
}
