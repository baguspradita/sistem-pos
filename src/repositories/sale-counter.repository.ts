/**
 * @file sale-counter.repository.ts
 * Repository untuk menghasilkan nomor urut struk harian yang aman dari bentrok.
 *
 * Nomor urut tidak dihitung memakai `COUNT(*) + 1` atau `MAX(...) + 1` karena cara
 * itu rawan menghasilkan nomor kembar saat dua kasir menekan tombol bayar bersamaan.
 * Di sini kita memakai tabel counter khusus dengan perintah atomik MySQL
 * `INSERT ... ON DUPLICATE KEY UPDATE`.
 */
import { and, eq, sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { saleCounters } from "@/db/schema.mysql";
import type { DbExecutor } from "./types";

/**
 * Mengambil nomor urut struk berikutnya untuk satu outlet pada satu tanggal bisnis.
 * `INSERT ... ON DUPLICATE KEY UPDATE` berjalan atomik di tingkat baris MySQL
 * berdasarkan unique key `(tenantId, outletId, dateKey)`, sehingga dua checkout
 * paralel pasti memperoleh nomor urut yang berbeda tanpa saling menimpa.
 *
 * @param exec Koneksi database atau objek transaksi aktif (disarankan di dalam transaksi checkout).
 * @param tenantId ID tenant pemilik outlet.
 * @param outletId ID outlet tempat transaksi berlangsung.
 * @param dateKey Kunci tanggal bisnis (misalnya format `YYYYMMDD` atau `YYYY-MM-DD`).
 * @returns Nomor urut terbaru (mulai dari 1 untuk tanggal bisnis baru).
 * @throws Error bila baris counter tidak ditemukan setelah operasi upsert.
 */
export async function nextSaleNumber(
  exec: DbExecutor,
  tenantId: string,
  outletId: string,
  dateKey: string,
): Promise<number> {
  await exec
    .insert(saleCounters)
    .values({
      // Gunakan UUIDv7 yang terurut berdasarkan waktu agar penyisipan ke indeks InnoDB lebih rapi.
      id: uuidv7(),
      tenantId,
      outletId,
      dateKey,
      // Bila kombinasi tenant + outlet + tanggal belum ada, mulai penghitung dari angka 1.
      lastNumber: 1,
    })
    // Bila baris untuk tanggal tersebut sudah ada, naikkan `lastNumber` sebesar 1 langsung di SQL
    // (bukan dibaca ke JS lalu ditulis ulang) sehingga bebas race condition.
    .onDuplicateKeyUpdate({
      set: {
        lastNumber: sql`${saleCounters.lastNumber} + 1`,
        updatedAt: new Date(),
      },
    });

  // Baca kembali nilai terbaru yang baru saja di-insert atau di-increment dalam koneksi/transaksi yang sama.
  const [row] = await exec
    .select({ lastNumber: saleCounters.lastNumber })
    .from(saleCounters)
    .where(
      and(
        eq(saleCounters.tenantId, tenantId),
        eq(saleCounters.outletId, outletId),
        eq(saleCounters.dateKey, dateKey),
      ),
    )
    .limit(1);

  // Jaga-jaga jika kondisi tak terduga menghapus baris tepat sebelum pembacaan.
  if (!row) {
    throw new Error("Nomor struk gagal dibuat");
  }

  return row.lastNumber;
}
