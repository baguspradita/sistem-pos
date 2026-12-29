/**
 * @file index.ts
 * Titik masuk koneksi database MySQL menggunakan `mysql2/promise` dan Drizzle ORM.
 *
 * File ini membuat satu connection pool MySQL bersama (`pool`) dan instance Drizzle
 * (`db`) yang terikat ke skema relasional `schema.mysql.ts`. Di mode pengembangan
 * Next.js, instance disimpan di `globalThis` agar fitur Hot Module Replacement (HMR)
 * tidak membuka pool koneksi baru setiap kali file berubah.
 */
import { drizzle, type MySql2Database } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import * as schema from "./schema.mysql";

/** Tipe database Drizzle yang sudah membawa definisi tabel dan relasi aplikasi. */
export type Database = MySql2Database<typeof schema>;

// Menyimpan pool dan instance Drizzle pada globalThis saat development
// agar reload modul (HMR) memakai ulang koneksi yang sama, bukan membocorkan koneksi.
const globalForDb = globalThis as unknown as {
  mysqlPool: mysql.Pool | undefined;
  drizzleDb: Database | undefined;
};

/** Batas jumlah koneksi pool default bila env `DB_POOL_LIMIT` tidak diisi atau tidak valid. */
const DEFAULT_DB_POOL_LIMIT = 10;
/** Batas minimum koneksi pool agar aplikasi selalu memiliki minimal satu koneksi aktif. */
const MIN_DB_POOL_LIMIT = 1;
/** Batas maksimum koneksi pool untuk mencegah kehabisan slot koneksi di server MySQL. */
const MAX_DB_POOL_LIMIT = 100;

/**
 * Mem-parsing nilai string `DB_POOL_LIMIT` menjadi jumlah koneksi pool yang aman.
 * Hanya menerima bilangan bulat positif murni dalam rentang 1 sampai 100; selain itu
 * otomatis kembali ke nilai default (`10`).
 *
 * @param raw Nilai mentah dari variabel lingkungan `process.env.DB_POOL_LIMIT`.
 * @returns Jumlah maksimum koneksi pool yang valid.
 */
export function parseDbPoolLimit(raw?: string): number {
  const trimmed = raw?.trim();
  // Tolak nilai kosong atau mengandung karakter non-digit (seperti "10abc" atau "-5").
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return DEFAULT_DB_POOL_LIMIT;
  }

  const parsed = Number.parseInt(trimmed, 10);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < MIN_DB_POOL_LIMIT ||
    parsed > MAX_DB_POOL_LIMIT
  ) {
    return DEFAULT_DB_POOL_LIMIT;
  }

  return parsed;
}

/**
 * Membuat connection pool MySQL baru berdasarkan `DATABASE_URL` dan `DB_POOL_LIMIT`.
 *
 * @returns Pool koneksi `mysql2/promise` yang siap dipakai oleh Drizzle ORM.
 * @throws Error bila variabel lingkungan `DATABASE_URL` belum dikonfigurasi.
 */
function createMysqlPool(): mysql.Pool {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("DATABASE_URL environment variable is not set");
  }

  const poolLimit = parseDbPoolLimit(process.env.DB_POOL_LIMIT);

  return mysql.createPool({
    uri: databaseUrl,
    // Tunggu di antrean jika semua koneksi sedang terpakai, alih-alih langsung gagal.
    waitForConnections: true,
    connectionLimit: poolLimit,
    // Selaraskan jumlah koneksi idle maksimum dengan ukuran pool.
    maxIdle: poolLimit,
    // Tutup koneksi menganggur setelah 60 detik (60.000 ms) agar hemat sumber daya.
    idleTimeout: 60000,
    // 0 berarti panjang antrean permintaan koneksi tidak dibatasi secara kaku.
    queueLimit: 0,
    // Kirim paket keep-alive TCP agar koneksi ke DB jarak jauh tidak diputus firewall.
    enableKeepAlive: true,
    keepAliveInitialDelay: 0,
    // Paksa interpretasi waktu sebagai UTC agar konsisten dengan kolom `DATETIME(3)` UTC.
    timezone: "Z",
    // Izinkan angka besar (misalnya BIGINT) dibaca tanpa kehilangan struktur dasar di driver.
    supportBigNumbers: true,
  });
}

/** Pool koneksi MySQL bersama (singleton di mode development). */
export const pool = globalForDb.mysqlPool ?? createMysqlPool();
/** Instance Drizzle ORM utama yang dipakai seluruh repository dan service. */
export const db: Database =
  globalForDb.drizzleDb ?? drizzle(pool, { schema, mode: "default" });

// Di production modul hanya dievaluasi sekali per proses, jadi cache global hanya perlu di luar production.
if (process.env.NODE_ENV !== "production") {
  globalForDb.mysqlPool = pool;
  globalForDb.drizzleDb = db;
}

/** Re-export seluruh definisi skema agar pemanggil bisa mengimpor `db` dan `schema` dari `@/db`. */
export { schema };
