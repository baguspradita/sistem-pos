/**
 * @file stock.repository.ts
 * Repository untuk mengelola saldo stok per outlet (`stock_levels`) dan buku besar
 * mutasi stok (`stock_ledger`).
 *
 * Saldo stok menyimpan angka terkini agar pembacaan cepat, sedangkan `stock_ledger`
 * mencatat setiap perubahan masuk/keluar sebagai jejak audit. Seluruh query dikumpulkan
 * di sini agar isolasi tenant/outlet, penguncian baris, dan pembaruan stok atomik
 * selalu konsisten.
 */
import { and, asc, desc, eq, like, or, sql, type SQL } from "drizzle-orm";
import {
  categories,
  items,
  stockLedger,
  stockLevels,
  units,
  users,
} from "@/db/schema.mysql";
import type { StockLedgerType, StockReferenceType } from "@/db/schema.mysql";
import { escapeLikePattern } from "@/lib/sql-utils";
import type { DbExecutor } from "./types";

/** Kunci komposit yang mengidentifikasi satu saldo stok unik (tenant + outlet + item). */
export interface StockKey {
  /** ID tenant pemilik stok. */
  tenantId: string;
  /** ID outlet lokasi penyimpanan stok. */
  outletId: string;
  /** ID item barang yang stoknya dilacak. */
  itemId: string;
}

/** Input untuk menambahkan satu catatan mutasi baru ke buku besar `stock_ledger`. */
export interface InsertStockLedgerInput extends StockKey {
  /** ID unik baris mutasi stok. */
  id: string;
  /** Jenis mutasi stok (penjualan, void, penyesuaian, dan lainnya sesuai enum). */
  type: StockLedgerType;
  /** Selisih perubahan stok (negatif untuk keluar, positif untuk masuk). */
  quantityDelta: string;
  /** Saldo akhir stok tepat setelah mutasi ini diterapkan. */
  quantityAfter: string;
  /** Alasan atau catatan manusiawi atas mutasi stok (opsional). */
  reason?: string | null;
  /** Jenis dokumen referensi pemicu mutasi (misalnya penjualan atau opname). */
  referenceType: StockReferenceType;
  /** ID dokumen referensi terkait (opsional). */
  referenceId?: string | null;
  /** ID pengguna pelaku mutasi, atau `null` bila dipicu proses sistem. */
  createdBy?: string | null;
}

/** Tipe satu baris hasil `SELECT` dari tabel `stock_levels`. */
export type StockLevelRow = typeof stockLevels.$inferSelect;

/**
 * Membaca saldo stok saat ini untuk satu kombinasi tenant, outlet, dan item tanpa lock.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param key Identitas komposit `(tenantId, outletId, itemId)`.
 * @returns Baris saldo stok bila sudah pernah diinisialisasi, atau `null`.
 */
export async function getStockLevel(
  exec: DbExecutor,
  key: StockKey,
): Promise<StockLevelRow | null> {
  const [row] = await exec
    .select()
    .from(stockLevels)
    .where(
      and(
        eq(stockLevels.tenantId, key.tenantId),
        eq(stockLevels.outletId, key.outletId),
        eq(stockLevels.itemId, key.itemId),
      ),
    )
    .limit(1);

  return row ?? null;
}

/**
 * Membaca sekaligus mengunci baris saldo stok di dalam transaksi (`FOR UPDATE`).
 * Mencegah lost update saat dua transaksi mengubah stok item yang sama secara bersamaan.
 *
 * @param exec Objek transaksi aktif (`tx`) atau koneksi database.
 * @param key Identitas komposit `(tenantId, outletId, itemId)`.
 * @returns Baris saldo stok yang terkunci bila ada, atau `null`.
 */
export async function getStockLevelForUpdate(
  exec: DbExecutor,
  key: StockKey,
): Promise<StockLevelRow | null> {
  const [row] = await exec
    .select()
    .from(stockLevels)
    .where(
      and(
        eq(stockLevels.tenantId, key.tenantId),
        eq(stockLevels.outletId, key.outletId),
        eq(stockLevels.itemId, key.itemId),
      ),
    )
    .limit(1)
    // Tahan kunci baris saldo stok hingga transaksi selesai agar mutasi paralel mengantre.
    .for("update");

  return row ?? null;
}

/**
 * Mengurangi stok secara bersyarat dan atomik langsung di database.
 * Syarat `quantity >= ${quantity}` diperiksa tepat pada klausa `WHERE`, sehingga
 * stok tidak mungkin turun menjadi negatif walau banyak kasir checkout bersamaan.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param key Identitas komposit `(tenantId, outletId, itemId)`.
 * @param quantity Jumlah pengurangan stok (string desimal positif).
 * @returns `true` jika stok cukup dan berhasil dikurangi, atau `false` tanpa mengubah baris.
 */
export async function decrementStockIfAvailable(
  exec: DbExecutor,
  key: StockKey,
  quantity: string,
): Promise<boolean> {
  const [result] = await exec
    .update(stockLevels)
    .set({
      // Hitung pengurangan langsung di SQL untuk menghindari pembacaan saldo usang (stale read).
      quantity: sql`${stockLevels.quantity} - ${quantity}`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(stockLevels.tenantId, key.tenantId),
        eq(stockLevels.outletId, key.outletId),
        eq(stockLevels.itemId, key.itemId),
        sql`${stockLevels.quantity} >= ${quantity}`,
      ),
    );

  return result.affectedRows > 0;
}

/**
 * Menambah saldo stok secara atomik langsung di database (misalnya saat restock atau void).
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param key Identitas komposit `(tenantId, outletId, itemId)`.
 * @param quantity Jumlah penambahan stok (string desimal positif).
 * @returns `true` jika baris saldo stok ditemukan dan berhasil diperbarui.
 */
export async function incrementStock(
  exec: DbExecutor,
  key: StockKey,
  quantity: string,
): Promise<boolean> {
  const [result] = await exec
    .update(stockLevels)
    .set({
      // Penambahan dilakukan dengan ekspresi SQL agar aman terhadap update paralel.
      quantity: sql`${stockLevels.quantity} + ${quantity}`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(stockLevels.tenantId, key.tenantId),
        eq(stockLevels.outletId, key.outletId),
        eq(stockLevels.itemId, key.itemId),
      ),
    );

  return result.affectedRows > 0;
}

/**
 * Mencatat satu entri mutasi baru ke buku besar `stock_ledger` (append-only audit trail).
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param input Detail mutasi stok beserta saldo akhir dan referensi pemicu.
 */
export async function insertStockLedger(
  exec: DbExecutor,
  input: InsertStockLedgerInput,
): Promise<void> {
  await exec.insert(stockLedger).values({
    id: input.id,
    tenantId: input.tenantId,
    outletId: input.outletId,
    itemId: input.itemId,
    type: input.type,
    quantityDelta: input.quantityDelta,
    quantityAfter: input.quantityAfter,
    reason: input.reason ?? null,
    referenceType: input.referenceType,
    referenceId: input.referenceId ?? null,
    createdBy: input.createdBy ?? null,
  });
}

/**
 * Mengambil seluruh entri `stock_ledger` yang terhubung ke satu dokumen referensi.
 * Umumnya dipakai saat membatalkan penjualan (void) untuk mengetahui mutasi stok mana
 * yang perlu dikembalikan.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik data.
 * @param referenceType Jenis referensi dokumen (misalnya transaksi penjualan).
 * @param referenceId ID dokumen referensi.
 * @returns Daftar baris `stock_ledger` yang terkait dengan referensi tersebut.
 */
export async function listStockLedgerByReference(
  exec: DbExecutor,
  tenantId: string,
  referenceType: StockReferenceType,
  referenceId: string,
): Promise<(typeof stockLedger.$inferSelect)[]> {
  return exec
    .select()
    .from(stockLedger)
    .where(
      and(
        eq(stockLedger.tenantId, tenantId),
        eq(stockLedger.referenceType, referenceType),
        eq(stockLedger.referenceId, referenceId),
      ),
    );
}

/**
 * Membuat baris saldo stok awal baru pada tabel `stock_levels`.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param input Identitas komposit, ID baris baru, dan kuantitas awal.
 */
export async function insertStockLevel(
  exec: DbExecutor,
  input: StockKey & { id: string; quantity: string },
): Promise<void> {
  await exec.insert(stockLevels).values({
    id: input.id,
    tenantId: input.tenantId,
    outletId: input.outletId,
    itemId: input.itemId,
    quantity: input.quantity,
  });
}

/** Baris tampilan daftar stok per item barang pada halaman manajemen stok outlet. */
export interface StockLevelItemRow {
  /** ID unik item. */
  itemId: string;
  /** Nama item barang. */
  name: string;
  /** Kode SKU item (boleh null). */
  sku: string | null;
  /** Kode barcode item (boleh null). */
  barcode: string | null;
  /** Nama kategori item (boleh null bila belum dikategorikan). */
  categoryName: string | null;
  /** ID satuan item. */
  unitId: string;
  /** Nama lengkap satuan. */
  unitName: string;
  /** Simbol singkat satuan. */
  unitSymbol: string;
  /** Penanda apakah kuantitas item mendukung nilai desimal. */
  unitAllowDecimal: boolean;
  /** Saldo stok saat ini di outlet tersebut (`null` bila belum pernah diinisialisasi). */
  quantity: string | null;
  /** Waktu pembaruan saldo stok terakhir (`null` bila baris stok belum ada). */
  updatedAt: Date | null;
}

/** Baris rincian riwayat mutasi stok lengkap dengan informasi item, satuan, dan pelaku. */
export interface StockLedgerDetailRow {
  /** ID unik entri buku besar stok. */
  id: string;
  /** ID item yang mengalami mutasi. */
  itemId: string;
  /** Nama item. */
  itemName: string;
  /** Simbol satuan item. */
  unitSymbol: string;
  /** Penanda apakah kuantitas item mendukung nilai desimal. */
  unitAllowDecimal: boolean;
  /** Jenis mutasi stok. */
  type: StockLedgerType;
  /** Perubahan kuantitas stok (bertanda +/-). */
  quantityDelta: string;
  /** Saldo akhir stok sesudah mutasi. */
  quantityAfter: string;
  /** Alasan atau catatan mutasi (opsional). */
  reason: string | null;
  /** Jenis dokumen referensi pemicu mutasi. */
  referenceType: StockReferenceType;
  /** ID dokumen referensi terkait (opsional). */
  referenceId: string | null;
  /** ID pengguna pelaku mutasi (opsional). */
  createdBy: string | null;
  /** Nama pengguna pelaku mutasi (`null` bila tidak tercatat atau dihapus). */
  actorName: string | null;
  /** Waktu pencatatan mutasi stok (UTC). */
  createdAt: Date;
}

/**
 * Mengambil daftar seluruh item barang aktif yang melacak stok beserta saldonya
 * pada satu outlet. Mendukung pencarian opsional berdasarkan nama, SKU, atau barcode.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param input Parameter `tenantId`, `outletId`, dan kata kunci `search` opsional.
 * @returns Daftar item beserta saldo stoknya (terurut berdasarkan nama item).
 */
export async function listStockLevelItemsForOutlet(
  exec: DbExecutor,
  input: { tenantId: string; outletId: string; search?: string },
): Promise<StockLevelItemRow[]> {
  const conditions: SQL<unknown>[] = [
    eq(items.tenantId, input.tenantId),
    eq(items.isActive, true),
    eq(items.type, "barang"),
    eq(items.trackStock, true),
  ];

  const trimmedSearch = input.search?.trim();
  if (trimmedSearch) {
    // Escape karakter wildcard LIKE (`%`, `_`, `\`) agar input pengguna dicari secara harfiah.
    const pattern = `%${escapeLikePattern(trimmedSearch)}%`;
    conditions.push(
      or(
        like(items.name, pattern),
        like(items.sku, pattern),
        like(items.barcode, pattern),
      )!,
    );
  }

  return exec
    .select({
      itemId: items.id,
      name: items.name,
      sku: items.sku,
      barcode: items.barcode,
      categoryName: categories.name,
      unitId: units.id,
      unitName: units.name,
      unitSymbol: units.symbol,
      unitAllowDecimal: units.allowDecimal,
      quantity: stockLevels.quantity,
      updatedAt: stockLevels.updatedAt,
    })
    .from(items)
    .innerJoin(
      units,
      and(eq(units.id, items.unitId), eq(units.tenantId, items.tenantId)),
    )
    // Pakai `leftJoin` agar barang tanpa kategori tetap tampil.
    .leftJoin(
      categories,
      and(
        eq(categories.id, items.categoryId),
        eq(categories.tenantId, items.tenantId),
      ),
    )
    // Pakai `leftJoin` agar barang aktif yang belum punya baris `stock_levels` tetap muncul (bernilai null).
    .leftJoin(
      stockLevels,
      and(
        eq(stockLevels.tenantId, items.tenantId),
        eq(stockLevels.outletId, input.outletId),
        eq(stockLevels.itemId, items.id),
      ),
    )
    .where(and(...conditions))
    .orderBy(asc(items.name));
}

/**
 * Mengambil riwayat mutasi stok terbaru pada satu outlet lengkap dengan nama item,
 * simbol satuan, dan nama pengguna pelaku.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik data.
 * @param outletId ID outlet yang riwayat mutasinya ingin dibaca.
 * @param limit Jumlah maksimum baris riwayat yang dikembalikan (bawaan `50`).
 * @returns Daftar mutasi stok terurut dari yang paling baru.
 */
export async function listRecentStockLedgerForOutlet(
  exec: DbExecutor,
  tenantId: string,
  outletId: string,
  limit = 50,
): Promise<StockLedgerDetailRow[]> {
  return exec
    .select({
      id: stockLedger.id,
      itemId: stockLedger.itemId,
      itemName: items.name,
      unitSymbol: units.symbol,
      unitAllowDecimal: units.allowDecimal,
      type: stockLedger.type,
      quantityDelta: stockLedger.quantityDelta,
      quantityAfter: stockLedger.quantityAfter,
      reason: stockLedger.reason,
      referenceType: stockLedger.referenceType,
      referenceId: stockLedger.referenceId,
      createdBy: stockLedger.createdBy,
      actorName: users.name,
      createdAt: stockLedger.createdAt,
    })
    .from(stockLedger)
    .innerJoin(
      items,
      and(
        eq(items.id, stockLedger.itemId),
        eq(items.tenantId, stockLedger.tenantId),
      ),
    )
    .innerJoin(
      units,
      and(eq(units.id, items.unitId), eq(units.tenantId, items.tenantId)),
    )
    // Pakai `leftJoin` karena mutasi otomatis atau historis dapat memiliki `createdBy` bernilai NULL.
    .leftJoin(
      users,
      and(
        eq(users.id, stockLedger.createdBy),
        eq(users.tenantId, stockLedger.tenantId),
      ),
    )
    .where(
      and(
        eq(stockLedger.tenantId, tenantId),
        eq(stockLedger.outletId, outletId),
      ),
    )
    // Tambahkan `desc(stockLedger.id)` sebagai tie-breaker bila dua mutasi tercatat di milidetik yang sama.
    .orderBy(desc(stockLedger.createdAt), desc(stockLedger.id))
    .limit(limit);
}
