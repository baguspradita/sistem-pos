import type { Database } from "@/db";

/** Koneksi biasa atau transaksi, supaya repository bisa dipakai di keduanya. */
export type DbExecutor = Pick<
  Database,
  "select" | "insert" | "update" | "delete"
>;
