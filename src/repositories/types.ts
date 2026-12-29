/**
 * @file types.ts
 * Definisi tipe eksekutor database bersama untuk seluruh file repository.
 *
 * File ini mengisolasi kontrak akses database agar fungsi-fungsi query di dalam
 * `src/repositories/` tidak terikat langsung pada koneksi global `db`. Dengan cara
 * ini, fungsi repository yang sama bisa dipanggil di luar transaksi maupun di dalam
 * blok `db.transaction(async (tx) => ...)`.
 */
import type { Database } from "@/db";

/**
 * Kontrak koneksi database minimal yang dibutuhkan repository.
 * `Pick<Database, ...>` hanya mengambil empat operasi CRUD inti (`select`,
 * `insert`, `update`, `delete`), sehingga cocok untuk instance koneksi biasa
 * (`db`) maupun objek transaksi (`tx`).
 */
export type DbExecutor = Pick<
  Database,
  "select" | "insert" | "update" | "delete"
>;
