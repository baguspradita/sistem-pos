/**
 * @file item.repository.ts
 * Repository untuk query katalog item yang dibutuhkan saat proses checkout.
 *
 * Semua query item dikumpulkan di file ini agar aturan isolasi multi-tenant,
 * penguncian baris (row locking), dan join tabel satuan (`units`) berada di satu
 * tempat dan tidak tersebar di service atau route handler.
 */
import { and, eq, inArray } from "drizzle-orm";
import { items, units } from "@/db/schema.mysql";
import type { ItemType } from "@/db/schema.mysql";
import type { DbExecutor } from "./types";

/**
 * Data gabungan item dan satuannya yang diambil khusus untuk validasi checkout.
 * Seluruh nilai di sini dibaca langsung dari database agar perhitungan transaksi
 * tidak bergantung pada harga atau status yang dikirim oleh klien.
 */
export interface CheckoutItemRow {
  /** ID unik item di database. */
  id: string;
  /** Nama item saat ini untuk disimpan sebagai snapshot struk. */
  name: string;
  /** Jenis item (misalnya barang atau jasa). */
  type: ItemType;
  /** Harga jual satuan resmi dari database (dalam rupiah). */
  price: number;
  /** Penanda apakah item ini mengurangi stok saat terjual. */
  trackStock: boolean;
  /** Penanda apakah item masih aktif dan boleh dijual. */
  isActive: boolean;
  /** ID satuan yang dipakai item ini. */
  unitId: string;
  /** Nama lengkap satuan (misalnya "Kilogram" atau "Pcs"). */
  unitName: string;
  /** Simbol singkat satuan (misalnya "kg" atau "pcs"). */
  unitSymbol: string;
  /** Penanda apakah kuantitas item boleh bernilai desimal (misalnya 1.5 kg). */
  unitAllowDecimal: boolean;
}

/**
 * Mengambil dan mengunci baris item yang dipakai pada satu transaksi checkout.
 * Harga, status aktif, dan informasi satuan dibaca langsung dari database di dalam
 * transaksi agar data klien tidak bisa memanipulasi nilai penjualan.
 *
 * @param exec Koneksi database biasa atau objek transaksi aktif (`tx`).
 * @param tenantId ID tenant pemilik item untuk isolasi data antar-toko.
 * @param itemIds Daftar ID item yang ada di keranjang checkout.
 * @returns Daftar baris item lengkap dengan informasi satuannya; array kosong bila `itemIds` kosong.
 */
export async function findCheckoutItemsForUpdate(
  exec: DbExecutor,
  tenantId: string,
  itemIds: string[],
): Promise<CheckoutItemRow[]> {
  // Hindari query `IN ()` kosong karena sintaks tersebut menimbulkan error SQL di MySQL.
  if (itemIds.length === 0) return [];

  return exec
    .select({
      id: items.id,
      name: items.name,
      type: items.type,
      price: items.price,
      trackStock: items.trackStock,
      isActive: items.isActive,
      unitId: items.unitId,
      unitName: units.name,
      unitSymbol: units.symbol,
      unitAllowDecimal: units.allowDecimal,
    })
    .from(items)
    // Gabungkan syarat `units.tenantId = items.tenantId` agar item tidak pernah
    // terhubung secara tidak sengaja ke satuan milik tenant lain.
    .innerJoin(
      units,
      and(eq(units.id, items.unitId), eq(units.tenantId, items.tenantId)),
    )
    // Ambil banyak item sekaligus memakai `inArray` (menghindari query N+1 dalam loop).
    .where(and(eq(items.tenantId, tenantId), inArray(items.id, itemIds)))
    // `FOR UPDATE` mengunci baris terpilih sampai transaksi selesai (commit/rollback),
    // sehingga perubahan harga atau status item dari request lain harus menunggu.
    .for("update");
}
