/**
 * @file sale.repository.ts
 * Repository untuk penyimpanan, penguncian, pembatalan (void), dan pembacaan
 * data transaksi penjualan beserta baris item snapshot-nya.
 *
 * Isolasi query penjualan di sini menjaga agar setiap akses ke tabel `sales` dan
 * `sale_items` selalu mematuhi batas `tenantId`, menyimpan snapshot harga/nama untuk
 * histori yang tahan perubahan katalog, dan memakai penguncian aman saat void.
 */
import { and, asc, count, desc, eq, gte, lt, lte, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import { outlets, saleItems, sales, users } from "@/db/schema.mysql";
import type { SaleStatus } from "@/db/schema.mysql";
import type { DbExecutor } from "./types";

/** Tipe satu baris hasil `SELECT` dari tabel `sales` (diturunkan dari skema Drizzle). */
export type SaleRow = typeof sales.$inferSelect;
/** Tipe satu baris hasil `SELECT` dari tabel `sale_items` (diturunkan dari skema Drizzle). */
export type SaleItemRow = typeof saleItems.$inferSelect;

/** Data header penjualan yang akan disimpan saat transaksi checkout selesai. */
export interface InsertSaleInput {
  /** ID unik transaksi penjualan. */
  id: string;
  /** ID tenant pemilik transaksi. */
  tenantId: string;
  /** ID outlet tempat penjualan berlangsung. */
  outletId: string;
  /** ID shift kasir aktif saat penjualan terjadi (opsional bila modul shift nonaktif). */
  shiftId?: string | null;
  /** ID pengguna kasir yang memproses transaksi. */
  cashierId: string;
  /** Kunci idempoten unik untuk mencegah transaksi ganda akibat retry jaringan. */
  idempotencyKey: string;
  /** Nomor struk unik per outlet per tanggal bisnis. */
  receiptNumber: string;
  /** Subtotal hasil perhitungan ulang server dari database. */
  subtotal: number;
  /** Total akhir resmi hasil perhitungan server. */
  total: number;
  /** Total yang dikirim klien saat checkout (disimpan untuk jejak audit). */
  clientTotal: number;
  /** Penanda apakah terdapat selisih antara `total` server dan `clientTotal`. */
  hasPriceDiscrepancy: boolean;
  /** Status awal penjualan (bawaan `"completed"` bila tidak diisi). */
  status?: SaleStatus;
  /** Waktu terjadinya penjualan dalam UTC. */
  soldAt: Date;
}

/**
 * Data satu baris item penjualan yang disimpan sebagai snapshot historis.
 * Menyimpan nama, satuan, dan harga saat transaksi agar perubahan katalog di masa
 * depan tidak mengubah isi struk lama.
 */
export interface InsertSaleItemInput {
  /** ID unik baris `sale_items`. */
  id: string;
  /** ID item di katalog saat ini (boleh null untuk menjaga histori bila item dihapus). */
  itemId?: string | null;
  /** Snapshot nama item saat transaksi berlangsung. */
  itemNameSnapshot: string;
  /** Snapshot nama satuan saat transaksi berlangsung. */
  unitNameSnapshot: string;
  /** Snapshot aturan desimal satuan saat transaksi berlangsung. */
  unitAllowDecimalSnapshot: boolean;
  /** Snapshot harga satuan resmi dari database saat transaksi berlangsung. */
  priceSnapshot: number;
  /** Kuantitas terjual dalam format string desimal presisi tinggi. */
  quantity: string;
  /** Subtotal baris item (`priceSnapshot * quantity`). */
  subtotal: number;
}

/**
 * Menyimpan header transaksi penjualan baru ke tabel `sales`.
 * Nilai opsional seperti `shiftId` dan `status` diisi nilai bawaan eksplisit.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param input Data header penjualan yang akan disimpan.
 */
export async function insertSale(
  exec: DbExecutor,
  input: InsertSaleInput,
): Promise<void> {
  await exec.insert(sales).values({
    id: input.id,
    tenantId: input.tenantId,
    outletId: input.outletId,
    shiftId: input.shiftId ?? null,
    cashierId: input.cashierId,
    idempotencyKey: input.idempotencyKey,
    receiptNumber: input.receiptNumber,
    subtotal: input.subtotal,
    total: input.total,
    clientTotal: input.clientTotal,
    hasPriceDiscrepancy: input.hasPriceDiscrepancy,
    status: input.status ?? "completed",
    soldAt: input.soldAt,
  });
}

/**
 * Menyimpan seluruh baris item penjualan sekaligus dalam satu query bulk `INSERT`.
 * Pola batch ini jauh lebih cepat dibandingkan memanggil `insert` satu per satu di dalam loop.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik transaksi.
 * @param saleId ID header penjualan induk.
 * @param items Daftar item snapshot yang akan disimpan.
 */
export async function insertSaleItems(
  exec: DbExecutor,
  tenantId: string,
  saleId: string,
  items: InsertSaleItemInput[],
): Promise<void> {
  // Jangan kirim query `INSERT` dengan array kosong karena MySQL akan mengembalikan error.
  if (items.length === 0) return;

  await exec.insert(saleItems).values(
    items.map((item) => ({
      id: item.id,
      tenantId,
      saleId,
      itemId: item.itemId ?? null,
      itemNameSnapshot: item.itemNameSnapshot,
      unitNameSnapshot: item.unitNameSnapshot,
      unitAllowDecimalSnapshot: item.unitAllowDecimalSnapshot,
      priceSnapshot: item.priceSnapshot,
      quantity: item.quantity,
      subtotal: item.subtotal,
    })),
  );
}

/**
 * Mencari transaksi penjualan berdasarkan `idempotencyKey` milik tenant.
 * Dipakai saat klien mengirim ulang request checkout yang sebelumnya timeout agar
 * sistem bisa mengembalikan transaksi yang sudah ada tanpa menduplikasi penjualan.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik transaksi.
 * @param idempotencyKey Kunci unik yang dikirim oleh klien untuk satu percobaan checkout.
 * @returns Baris penjualan bila sudah pernah tersimpan, atau `null`.
 */
export async function findSaleByIdempotencyKey(
  exec: DbExecutor,
  tenantId: string,
  idempotencyKey: string,
): Promise<SaleRow | null> {
  const [row] = await exec
    .select()
    .from(sales)
    .where(
      and(
        eq(sales.tenantId, tenantId),
        eq(sales.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);

  return row ?? null;
}

/**
 * Mencari satu penjualan berdasarkan ID di dalam ruang lingkup tenant tanpa mengunci baris.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik transaksi.
 * @param saleId ID penjualan yang dicari.
 * @returns Baris penjualan bila ditemukan, atau `null`.
 */
export async function findSaleById(
  exec: DbExecutor,
  tenantId: string,
  saleId: string,
): Promise<SaleRow | null> {
  const [row] = await exec
    .select()
    .from(sales)
    .where(and(eq(sales.tenantId, tenantId), eq(sales.id, saleId)))
    .limit(1);

  return row ?? null;
}

/**
 * Mencari sekaligus mengunci satu baris penjualan di dalam transaksi (`FOR UPDATE`).
 * Digunakan pada alur void agar dua request pembatalan paralel terhadap penjualan
 * yang sama berjalan bergiliran dan tidak merusak pengembalian stok.
 *
 * @param exec Objek transaksi aktif (`tx`) atau koneksi database.
 * @param tenantId ID tenant pemilik transaksi.
 * @param saleId ID penjualan yang akan dikunci.
 * @returns Baris penjualan yang terkunci bila ditemukan, atau `null`.
 */
export async function findSaleByIdForUpdate(
  exec: DbExecutor,
  tenantId: string,
  saleId: string,
): Promise<SaleRow | null> {
  const [row] = await exec
    .select()
    .from(sales)
    .where(and(eq(sales.tenantId, tenantId), eq(sales.id, saleId)))
    .limit(1)
    // Tahan baris penjualan sampai transaksi selesai agar operasi mutasi lain menunggu.
    .for("update");

  return row ?? null;
}

/**
 * Mengambil daftar baris item snapshot milik satu penjualan secara berurutan.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik transaksi.
 * @param saleId ID penjualan yang itemnya ingin dimuat.
 * @returns Daftar baris `sale_items` terurut dari yang paling awal dibuat.
 */
export async function listSaleItems(
  exec: DbExecutor,
  tenantId: string,
  saleId: string,
): Promise<SaleItemRow[]> {
  return exec
    .select()
    .from(saleItems)
    .where(and(eq(saleItems.tenantId, tenantId), eq(saleItems.saleId, saleId)))
    .orderBy(asc(saleItems.createdAt));
}

/**
 * Mengubah status penjualan menjadi `voided` secara atomik hanya bila status
 * sebelumnya masih `completed`. Pemeriksaan `affectedRows > 0` memastikan void
 * ganda pada request paralel tetap tertolak dengan aman.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param input Identitas penjualan beserta pelaku, alasan, dan waktu pembatalan.
 * @returns `true` jika status berhasil diubah ke `voided`, atau `false` jika sudah void/tidak ditemukan.
 */
export async function markSaleVoided(
  exec: DbExecutor,
  input: {
    tenantId: string;
    saleId: string;
    voidedBy: string;
    voidReason: string;
    voidedAt: Date;
  },
): Promise<boolean> {
  const [result] = await exec
    .update(sales)
    .set({
      status: "voided",
      voidedBy: input.voidedBy,
      voidReason: input.voidReason,
      voidedAt: input.voidedAt,
    })
    .where(
      and(
        eq(sales.tenantId, input.tenantId),
        eq(sales.id, input.saleId),
        // Syarat status di klausa WHERE menjaga agar satu transaksi hanya bisa di-void satu kali.
        eq(sales.status, "completed"),
      ),
    );

  return result.affectedRows > 0;
}

/** Baris penjualan pada tampilan daftar riwayat lengkap dengan nama kasir. */
export interface SaleListRow extends SaleRow {
  /** Nama pengguna kasir yang memproses transaksi. */
  cashierName: string;
}

/** Baris header detail penjualan lengkap dengan nama outlet, kasir, dan pembatal (bila ada). */
export interface SaleDetailHeaderRow extends SaleRow {
  /** Nama outlet tempat penjualan berlangsung. */
  outletName: string;
  /** Nama kasir pembuat transaksi. */
  cashierName: string;
  /** Nama pengguna yang melakukan void, atau `null` bila transaksi belum pernah di-void. */
  voidedByName: string | null;
}

/** Kriteria pencarian dan paginasi ringan untuk daftar riwayat penjualan per outlet. */
export interface ListSalesQuery {
  /** ID tenant pemilik data. */
  tenantId: string;
  /** ID outlet yang riwayat penjualannya ingin dilihat. */
  outletId: string;
  /** Filter opsional berdasarkan status transaksi (`completed` atau `voided`). */
  status?: SaleStatus;
  /** Batas awal waktu penjualan inklusif (`>= soldAtFrom`). */
  soldAtFrom?: Date;
  /** Batas akhir waktu penjualan eksklusif (`< soldAtToExclusive`). */
  soldAtToExclusive?: Date;
  /** Batas akhir waktu penjualan inklusif (`<= soldAtToInclusive`). */
  soldAtToInclusive?: Date;
  /** Jumlah maksimum baris yang dikembalikan. */
  limit: number;
}

/**
 * Mengambil daftar riwayat penjualan pada satu outlet beserta nama kasirnya.
 * Filter tanggal memakai perbandingan langsung (`>=`, `<`, `<=`) agar indeks kolom
 * `soldAt` tetap dapat dimanfaatkan MySQL.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param query Parameter filter outlet, status, rentang tanggal, dan batas jumlah baris.
 * @returns Daftar penjualan terbaru terurut dari `soldAt` lalu `id` secara menurun.
 */
export async function listSalesWithCashier(
  exec: DbExecutor,
  query: ListSalesQuery,
): Promise<SaleListRow[]> {
  // Kumpulkan seluruh filter ke array agar syarat opsional mudah dirangkai memakai `and(...)`.
  const conditions: SQL<unknown>[] = [
    eq(sales.tenantId, query.tenantId),
    eq(sales.outletId, query.outletId),
  ];

  if (query.status) {
    conditions.push(eq(sales.status, query.status));
  }
  if (query.soldAtFrom) {
    conditions.push(gte(sales.soldAt, query.soldAtFrom));
  }
  if (query.soldAtToExclusive) {
    conditions.push(lt(sales.soldAt, query.soldAtToExclusive));
  }
  if (query.soldAtToInclusive) {
    conditions.push(lte(sales.soldAt, query.soldAtToInclusive));
  }

  return exec
    .select({
      id: sales.id,
      tenantId: sales.tenantId,
      outletId: sales.outletId,
      shiftId: sales.shiftId,
      cashierId: sales.cashierId,
      idempotencyKey: sales.idempotencyKey,
      receiptNumber: sales.receiptNumber,
      subtotal: sales.subtotal,
      total: sales.total,
      clientTotal: sales.clientTotal,
      hasPriceDiscrepancy: sales.hasPriceDiscrepancy,
      status: sales.status,
      voidReason: sales.voidReason,
      voidedBy: sales.voidedBy,
      voidedAt: sales.voidedAt,
      soldAt: sales.soldAt,
      createdAt: sales.createdAt,
      cashierName: users.name,
    })
    .from(sales)
    .innerJoin(
      users,
      and(eq(users.id, sales.cashierId), eq(users.tenantId, sales.tenantId)),
    )
    .where(and(...conditions))
    // `desc(sales.id)` menjadi tie-breaker agar urutan konsisten bila dua transaksi berwaktu sama.
    .orderBy(desc(sales.soldAt), desc(sales.id))
    .limit(query.limit);
}

/**
 * Mengambil informasi header lengkap satu penjualan untuk halaman detail atau struk.
 * Menggunakan `alias(users, ...)` karena tabel `users` perlu di-join dua kali
 * dalam satu query: sekali untuk kasir (`innerJoin`) dan sekali untuk pembatal (`leftJoin`).
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik transaksi.
 * @param saleId ID penjualan yang ingin dibaca detailnya.
 * @returns Header detail penjualan lengkap bila ditemukan, atau `null`.
 */
export async function findSaleDetailHeader(
  exec: DbExecutor,
  tenantId: string,
  saleId: string,
): Promise<SaleDetailHeaderRow | null> {
  // Beri nama alias berbeda pada tabel `users` agar MySQL dapat membedakan join kasir vs pembatal.
  const cashier = alias(users, "cashier");
  const voidedByUser = alias(users, "voided_by_user");

  const [row] = await exec
    .select({
      id: sales.id,
      tenantId: sales.tenantId,
      outletId: sales.outletId,
      shiftId: sales.shiftId,
      cashierId: sales.cashierId,
      idempotencyKey: sales.idempotencyKey,
      receiptNumber: sales.receiptNumber,
      subtotal: sales.subtotal,
      total: sales.total,
      clientTotal: sales.clientTotal,
      hasPriceDiscrepancy: sales.hasPriceDiscrepancy,
      status: sales.status,
      voidReason: sales.voidReason,
      voidedBy: sales.voidedBy,
      voidedAt: sales.voidedAt,
      soldAt: sales.soldAt,
      createdAt: sales.createdAt,
      outletName: outlets.name,
      cashierName: cashier.name,
      voidedByName: voidedByUser.name,
    })
    .from(sales)
    .innerJoin(
      outlets,
      and(eq(outlets.id, sales.outletId), eq(outlets.tenantId, sales.tenantId)),
    )
    .innerJoin(
      cashier,
      and(eq(cashier.id, sales.cashierId), eq(cashier.tenantId, sales.tenantId)),
    )
    // Pakai `leftJoin` karena mayoritas transaksi tidak di-void (`voidedBy` bernilai NULL).
    .leftJoin(
      voidedByUser,
      and(
        eq(voidedByUser.id, sales.voidedBy),
        eq(voidedByUser.tenantId, sales.tenantId),
      ),
    )
    .where(and(eq(sales.tenantId, tenantId), eq(sales.id, saleId)))
    .limit(1);

  return row ?? null;
}

/**
 * Menghitung jumlah transaksi penjualan selesai yang diproses oleh seorang kasir.
 * Agregasi `COUNT(*)` dijalankan di SQL agar hemat memori.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik transaksi.
 * @param cashierId ID pengguna kasir yang transaksinya dihitung.
 * @returns Total transaksi berstatus `completed` milik kasir tersebut.
 */
export async function countCompletedSalesByCashier(
  exec: DbExecutor,
  tenantId: string,
  cashierId: string,
): Promise<number> {
  const [row] = await exec
    .select({ total: count() })
    .from(sales)
    .where(
      and(
        eq(sales.tenantId, tenantId),
        eq(sales.cashierId, cashierId),
        eq(sales.status, "completed"),
      ),
    );

  // Konversi eksplisit ke number karena hasil `count()` dari driver MySQL dapat bertipe string/bigint.
  return Number(row?.total ?? 0);
}
