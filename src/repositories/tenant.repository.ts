/**
 * @file tenant.repository.ts
 * Repository baca-saja untuk konfigurasi bisnis dan pengaturan cetak struk milik tenant.
 *
 * Setiap fungsi hanya memilih kolom yang benar-benar diperlukan (projection) agar
 * query ringan dan data internal lain pada tabel `tenants` tidak ikut terbawa ke
 * lapisan tampilan maupun pencetakan struk.
 */
import { eq } from "drizzle-orm";
import { tenants } from "@/db/schema.mysql";
import type { ReceiptWidth, TenantTimezone } from "@/db/schema.mysql";
import type { DbExecutor } from "./types";

/** Pengaturan operasional inti tenant yang memengaruhi modul aktif, zona waktu, dan struk. */
export interface TenantBusinessSettings {
  /** ID unik tenant. */
  id: string;
  /** Zona waktu bisnis tenant untuk konversi tanggal laporan. */
  timezone: TenantTimezone;
  /** Lebar kertas struk thermal (dalam satuan milimeter). */
  receiptWidth: number;
  /** Penanda apakah modul manajemen stok diaktifkan untuk tenant ini. */
  moduleStock: boolean;
  /** Penanda apakah modul shift kasir diaktifkan untuk tenant ini. */
  moduleShift: boolean;
}

/** Konfigurasi profil toko dan teks struk yang dipakai saat merender atau mencetak struk. */
export interface TenantReceiptConfig {
  /** Nama usaha yang ditampilkan sebagai judul struk. */
  name: string;
  /** Alamat usaha (opsional/null). */
  address: string | null;
  /** Nomor telepon usaha (opsional/null). */
  phone: string | null;
  /** URL logo toko untuk dicetak di bagian atas struk (opsional/null). */
  logoUrl: string | null;
  /** Lebar kertas struk sesuai tipe union `ReceiptWidth` dari skema. */
  receiptWidth: ReceiptWidth;
  /** Teks pembuka tambahan di bagian atas struk (opsional/null). */
  receiptHeader: string | null;
  /** Teks penutup di bagian bawah struk, misalnya ucapan terima kasih (opsional/null). */
  receiptFooter: string | null;
}

/**
 * Mengambil pengaturan bisnis utama milik satu tenant.
 * Memakai projection kolom spesifik agar tidak menarik seluruh kolom tabel `tenants`.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant yang pengaturannya ingin dibaca.
 * @returns Pengaturan bisnis tenant bila ditemukan, atau `null`.
 */
export async function findTenantBusinessSettings(
  exec: DbExecutor,
  tenantId: string,
): Promise<TenantBusinessSettings | null> {
  const [row] = await exec
    .select({
      id: tenants.id,
      timezone: tenants.timezone,
      receiptWidth: tenants.receiptWidth,
      moduleStock: tenants.moduleStock,
      moduleShift: tenants.moduleShift,
    })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  return row ?? null;
}

/**
 * Mengambil konfigurasi identitas toko dan tata letak teks untuk kebutuhan cetak struk.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant yang konfigurasi struknya ingin dibaca.
 * @returns Konfigurasi struk tenant bila ditemukan, atau `null`.
 */
export async function findTenantReceiptConfig(
  exec: DbExecutor,
  tenantId: string,
): Promise<TenantReceiptConfig | null> {
  const [row] = await exec
    .select({
      name: tenants.name,
      address: tenants.address,
      phone: tenants.phone,
      logoUrl: tenants.logoUrl,
      receiptWidth: tenants.receiptWidth,
      receiptHeader: tenants.receiptHeader,
      receiptFooter: tenants.receiptFooter,
    })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  return row ?? null;
}
