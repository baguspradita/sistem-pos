/**
 * @file shift.repository.ts
 * Repository untuk mengelola siklus hidup shift kasir (buka, cari shift aktif,
 * kunci baris shift, dan tutup shift).
 *
 * Seluruh query diisolasi di sini agar isolasi `tenantId`, urutan pencarian shift
 * terbaru, serta pembaruan atomik saat menutup shift tetap seragam di seluruh aplikasi.
 */
import { and, desc, eq } from "drizzle-orm";
import { shifts } from "@/db/schema.mysql";
import type { DbExecutor } from "./types";

/** Tipe satu baris hasil `SELECT` dari tabel `shifts` (diturunkan dari skema Drizzle). */
export type ShiftRow = typeof shifts.$inferSelect;

/** Data yang dibutuhkan saat membuka shift kasir baru. */
export interface InsertShiftInput {
  /** ID unik shift. */
  id: string;
  /** ID tenant pemilik shift. */
  tenantId: string;
  /** ID outlet tempat shift dibuka. */
  outletId: string;
  /** ID kasir yang membuka shift. */
  cashierId: string;
  /** Jumlah kas modal awal di laci kasir. */
  openingCash: number;
  /** Waktu buka shift opsional; bila tidak diisi, database menggunakan nilai default. */
  openedAt?: Date;
}

/**
 * Menyimpan catatan pembukaan shift baru ke tabel `shifts`.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param input Data shift baru yang akan dibuka.
 */
export async function insertShift(
  exec: DbExecutor,
  input: InsertShiftInput,
): Promise<void> {
  await exec.insert(shifts).values({
    id: input.id,
    tenantId: input.tenantId,
    outletId: input.outletId,
    cashierId: input.cashierId,
    openingCash: input.openingCash,
    // Spread bersyarat agar kolom `openedAt` memakai nilai default DB bila tidak diberikan pemanggil.
    ...(input.openedAt ? { openedAt: input.openedAt } : {}),
  });
}

/**
 * Mencari shift berstatus `open` yang sedang aktif pada satu outlet tanpa mengunci baris.
 * Diurutkan `openedAt` menurun supaya `limit(1)` selalu mengembalikan shift terbuka terbaru.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik outlet.
 * @param outletId ID outlet yang shift aktifnya dicari.
 * @returns Baris shift terbuka bila ada, atau `null`.
 */
export async function findOpenShiftByOutlet(
  exec: DbExecutor,
  tenantId: string,
  outletId: string,
): Promise<ShiftRow | null> {
  const [row] = await exec
    .select()
    .from(shifts)
    .where(
      and(
        eq(shifts.tenantId, tenantId),
        eq(shifts.outletId, outletId),
        eq(shifts.status, "open"),
      ),
    )
    // Urutkan menurun agar bila ada lebih dari satu catatan historis, yang diambil adalah yang terbaru.
    .orderBy(desc(shifts.openedAt))
    .limit(1);

  return row ?? null;
}

/**
 * Mencari sekaligus mengunci shift berstatus `open` pada satu outlet (`FOR UPDATE`).
 * Dipakai di dalam transaksi saat penutupan shift atau checkout agar status shift
 * tidak bisa berubah oleh request lain sebelum transaksi saat ini selesai.
 *
 * @param exec Objek transaksi aktif (`tx`) atau koneksi database.
 * @param tenantId ID tenant pemilik outlet.
 * @param outletId ID outlet yang shift aktifnya ingin dikunci.
 * @returns Baris shift terbuka yang terkunci bila ada, atau `null`.
 */
export async function findOpenShiftByOutletForUpdate(
  exec: DbExecutor,
  tenantId: string,
  outletId: string,
): Promise<ShiftRow | null> {
  const [row] = await exec
    .select()
    .from(shifts)
    .where(
      and(
        eq(shifts.tenantId, tenantId),
        eq(shifts.outletId, outletId),
        eq(shifts.status, "open"),
      ),
    )
    .orderBy(desc(shifts.openedAt))
    .limit(1)
    // Kunci baris shift aktif sampai transaksi commit atau rollback.
    .for("update");

  return row ?? null;
}

/**
 * Mengambil satu data shift berdasarkan ID di dalam ruang lingkup tenant.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik shift.
 * @param shiftId ID shift yang dicari.
 * @returns Baris shift bila ditemukan, atau `null`.
 */
export async function findShiftById(
  exec: DbExecutor,
  tenantId: string,
  shiftId: string,
): Promise<ShiftRow | null> {
  const [row] = await exec
    .select()
    .from(shifts)
    .where(and(eq(shifts.tenantId, tenantId), eq(shifts.id, shiftId)))
    .limit(1);

  return row ?? null;
}

/**
 * Menutup shift secara atomik hanya bila statusnya masih `open`.
 * Syarat `status = 'open'` di klausa `WHERE` dan pemeriksaan `affectedRows > 0`
 * mencegah dua request tutup shift paralel saling menimpa hasil rekonsiliasi kas.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param input Identitas shift beserta kas seharusnya, kas aktual, selisih, catatan, dan waktu tutup.
 * @returns `true` bila shift berhasil ditutup, atau `false` bila sudah tertutup/tidak ditemukan.
 */
export async function closeShift(
  exec: DbExecutor,
  input: {
    tenantId: string;
    shiftId: string;
    expectedCash: number;
    actualCash: number;
    cashDifference: number;
    closingNote?: string | null;
    closedAt: Date;
  },
): Promise<boolean> {
  const [result] = await exec
    .update(shifts)
    .set({
      status: "closed",
      expectedCash: input.expectedCash,
      actualCash: input.actualCash,
      cashDifference: input.cashDifference,
      closingNote: input.closingNote ?? null,
      closedAt: input.closedAt,
    })
    .where(
      and(
        eq(shifts.tenantId, input.tenantId),
        eq(shifts.id, input.shiftId),
        // Hanya perbarui jika status masih `open` sehingga penutupan ganda tertolak di tingkat DB.
        eq(shifts.status, "open"),
      ),
    );

  return result.affectedRows > 0;
}
