/**
 * @file errors.ts
 * Helper pendeteksi jenis error spesifik MySQL dari exception yang dilempar Drizzle ORM.
 *
 * Drizzle membungkus error asli driver `mysql2` di dalam properti `cause` (terkadang
 * bersarang lebih dari satu tingkat). Karena itu, setiap fungsi menelusuri rantai
 * `error.cause` agar kode error asli MySQL tetap terbaca dengan akurat.
 */

/**
 * Mengecek apakah error disebabkan oleh pelanggaran indeks unik MySQL
 * (`ER_DUP_ENTRY` atau nomor error `1062`), misalnya email atau idempotency key ganda.
 *
 * @param error Objek exception yang tertangkap dari blok `try/catch`.
 * @returns `true` jika ditemukan kode duplicate entry MySQL pada rantai error.
 */
export function isMysqlDuplicateEntryError(error: unknown): boolean {
  let current: unknown = error;
  while (current && typeof current === "object") {
    const err = current as { code?: unknown; errno?: unknown; cause?: unknown };
    if (err.code === "ER_DUP_ENTRY" || err.errno === 1062) {
      return true;
    }
    // Telusuri error pembungkus berikutnya karena Drizzle menyimpan error mysql2 di `cause`.
    current = err.cause;
  }
  return false;
}

/**
 * Mengecek apakah error disebabkan oleh deadlock transaksi InnoDB MySQL
 * (`ER_LOCK_DEADLOCK` atau nomor error `1213`) yang biasanya aman untuk dicoba ulang.
 *
 * @param error Objek exception yang tertangkap dari blok `try/catch`.
 * @returns `true` jika ditemukan kode deadlock MySQL pada rantai error.
 */
export function isMysqlDeadlockError(error: unknown): boolean {
  let current: unknown = error;
  while (current && typeof current === "object") {
    const err = current as { code?: unknown; errno?: unknown; cause?: unknown };
    if (err.code === "ER_LOCK_DEADLOCK" || err.errno === 1213) {
      return true;
    }
    current = err.cause;
  }
  return false;
}