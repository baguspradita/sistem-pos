/**
 * @file scripts/cleanup-auth.ts
 * Utilitas pembersihan data autentikasi kedaluwarsa (`user_sessions` dan `login_attempts`).
 *
 * File ini mengekspor fungsi murni/reusable `cleanupExpiredAuthRecords` agar dapat
 * dipakai ulang oleh CLI (`npm run db:cleanup-auth`) maupun pengujian otomatis (Vitest).
 *
 * Default selalu berjalan dalam mode DRY-RUN (hanya menghitung baris yang memenuhi
 * syarat tanpa menghapus data). Gunakan flag `--apply` untuk benar-benar menghapus.
 *
 * Catatan skema:
 * Pada `src/db/schema.mysql.ts`, tabel `login_attempts` melacak waktu percobaan
 * terakhir melalui kolom `last_attempt_at` (tidak ada kolom `window_started_at`).
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { and, count, isNotNull, isNull, lt, or } from "drizzle-orm";
import { loginAttempts, userSessions } from "@/db/schema.mysql";

/** Jumlah milidetik dalam satu hari (24 jam). */
const MS_PER_DAY = 24 * 60 * 60 * 1000;
/** Masa tenggang default untuk sesi yang sudah dicabut sebelum boleh dihapus. */
export const DEFAULT_REVOKED_GRACE_DAYS = 7;
/** Masa tenggang default untuk catatan percobaan login lama sebelum boleh dihapus. */
export const DEFAULT_EXPIRED_LOGIN_GRACE_DAYS = 1;

/** Opsi pembersihan data autentikasi kedaluwarsa. */
export interface CleanupAuthOptions {
  /** Waktu acuan perhitungan batas kedaluwarsa (default: `new Date()`). */
  now?: Date;
  /** Masa tenggang (hari) sejak `revoked_at` sebelum sesi dicabut dihapus (default: 7). */
  revokedGraceDays?: number;
  /** Masa tenggang (hari) sejak `last_attempt_at` sebelum catatan login lama dihapus (default: 1). */
  expiredLoginGraceDays?: number;
  /** Jika `true`, hapus baris yang cocok; jika `false` (default), hanya lakukan dry-run. */
  apply?: boolean;
}

/** Ringkasan jumlah baris yang ditemukan dan dihapus pada masing-masing tabel. */
export interface CleanupAuthResult {
  dryRun: boolean;
  sessionsFound: number;
  loginAttemptsFound: number;
  sessionsDeleted: number;
  loginAttemptsDeleted: number;
}

/** Hasil parsing argumen CLI untuk script pembersihan auth. */
interface ParsedCliArgs {
  apply: boolean;
  revokedGraceDays: number;
  expiredLoginGraceDays: number;
  help: boolean;
}

/**
 * Memuat file `.env` dari root proyek bila tersedia agar variabel `DATABASE_URL`
 * terbaca sebelum modul database diimpor secara dinamis.
 */
function loadDotEnvIfPresent(): void {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!existsSync(envPath) || typeof process.loadEnvFile !== "function") {
    return;
  }
  try {
    process.loadEnvFile(envPath);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code !== "ENOENT") {
      throw error;
    }
  }
}

/**
 * Memvalidasi parameter masa tenggang (hari) agar selalu berupa angka non-negatif berhingga.
 *
 * @param value Nilai hari yang dikirim pemanggil.
 * @param label Nama parameter untuk pesan error.
 */
function assertNonNegativeDays(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(
      `Nilai ${label} tidak valid. Harus berupa angka non-negatif.`,
    );
  }
}

/**
 * Memindai dan (opsional) menghapus sesi kedaluwarsa/dicabut serta catatan rate limit
 * login yang sudah usang menggunakan query Drizzle berparameter.
 *
 * Kriteria baris yang dibersihkan:
 * - `user_sessions`: `expires_at < now` ATAU (`revoked_at IS NOT NULL` dan
 *   `revoked_at < now - revokedGraceDays`).
 * - `login_attempts`: `last_attempt_at < now - expiredLoginGraceDays` DAN
 *   (`locked_until IS NULL` atau `locked_until < now`).
 *
 * @param options Konfigurasi waktu acuan, masa tenggang hari, dan mode `apply`.
 * @returns Ringkasan dry-run atau jumlah baris yang benar-benar terhapus (`affectedRows`).
 */
export async function cleanupExpiredAuthRecords(
  options: CleanupAuthOptions = {},
): Promise<CleanupAuthResult> {
  const now = options.now ?? new Date();
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new Error("Nilai now harus berupa objek Date yang valid.");
  }

  const revokedGraceDays =
    options.revokedGraceDays ?? DEFAULT_REVOKED_GRACE_DAYS;
  const expiredLoginGraceDays =
    options.expiredLoginGraceDays ?? DEFAULT_EXPIRED_LOGIN_GRACE_DAYS;
  const apply = options.apply ?? false;

  assertNonNegativeDays(revokedGraceDays, "revokedGraceDays");
  assertNonNegativeDays(expiredLoginGraceDays, "expiredLoginGraceDays");

  const revokedCutoff = new Date(now.getTime() - revokedGraceDays * MS_PER_DAY);
  const staleLoginCutoff = new Date(
    now.getTime() - expiredLoginGraceDays * MS_PER_DAY,
  );

  // Impor DB secara dinamis agar `.env` sempat dimuat terlebih dahulu saat dijalankan lewat CLI
  // dan agar modul ini aman diimpor tanpa membuka pool di lingkungan pengujian tertentu.
  const { db } = await import("@/db");

  const expiredSessionsCondition = or(
    lt(userSessions.expiresAt, now),
    and(
      isNotNull(userSessions.revokedAt),
      lt(userSessions.revokedAt, revokedCutoff),
    ),
  );

  const staleLoginAttemptsCondition = and(
    lt(loginAttempts.lastAttemptAt, staleLoginCutoff),
    or(
      isNull(loginAttempts.lockedUntil),
      lt(loginAttempts.lockedUntil, now),
    ),
  );

  if (!apply) {
    const [sessionCountRow] = await db
      .select({ total: count() })
      .from(userSessions)
      .where(expiredSessionsCondition);
    const [loginAttemptCountRow] = await db
      .select({ total: count() })
      .from(loginAttempts)
      .where(staleLoginAttemptsCondition);

    return {
      dryRun: true,
      sessionsFound: Number(sessionCountRow?.total ?? 0),
      loginAttemptsFound: Number(loginAttemptCountRow?.total ?? 0),
      sessionsDeleted: 0,
      loginAttemptsDeleted: 0,
    };
  }

  const [sessionDeleteResult] = await db
    .delete(userSessions)
    .where(expiredSessionsCondition);
  const [loginDeleteResult] = await db
    .delete(loginAttempts)
    .where(staleLoginAttemptsCondition);

  const sessionsDeleted = Number(sessionDeleteResult.affectedRows ?? 0);
  const loginAttemptsDeleted = Number(loginDeleteResult.affectedRows ?? 0);

  return {
    dryRun: false,
    sessionsFound: sessionsDeleted,
    loginAttemptsFound: loginAttemptsDeleted,
    sessionsDeleted,
    loginAttemptsDeleted,
  };
}

/** Menampilkan panduan penggunaan CLI. */
function printUsage(): void {
  console.log("Penggunaan: npm run db:cleanup-auth -- [opsi]");
  console.log("");
  console.log("Opsi:");
  console.log(
    "  --apply                      Hapus data auth yang memenuhi syarat (default: dry-run aman)",
  );
  console.log(
    `  --revoked-grace-days=<n>     Masa tenggang hari sejak revoked_at (default: ${DEFAULT_REVOKED_GRACE_DAYS})`,
  );
  console.log(
    `  --login-grace-days=<n>       Masa tenggang hari sejak last_attempt_at (default: ${DEFAULT_EXPIRED_LOGIN_GRACE_DAYS})`,
  );
  console.log("  --help, -h                   Tampilkan panduan ini");
}

/**
 * Mem-parsing argumen bilangan bulat non-negatif bertipe `--flag=<n>`.
 *
 * @param arg Argumen mentah CLI.
 * @param prefix Prefiks flag lengkap dengan tanda `=`.
 */
function parseNonNegativeIntFlag(arg: string, prefix: string): number {
  const rawValue = arg.slice(prefix.length).trim();
  if (!/^\d+$/.test(rawValue)) {
    throw new Error(
      `Nilai ${prefix}${rawValue} tidak valid. Harus berupa bilangan bulat non-negatif.`,
    );
  }
  const parsed = Number.parseInt(rawValue, 10);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(
      `Nilai ${prefix}${rawValue} berada di luar batas bilangan bulat aman.`,
    );
  }
  return parsed;
}

/**
 * Mem-parsing daftar argumen CLI menjadi opsi eksekusi yang tervalidasi.
 *
 * @param argv Daftar argumen setelah nama script (`process.argv.slice(2)`).
 */
function parseCliArgs(argv: string[]): ParsedCliArgs {
  let apply = false;
  let revokedGraceDays = DEFAULT_REVOKED_GRACE_DAYS;
  let expiredLoginGraceDays = DEFAULT_EXPIRED_LOGIN_GRACE_DAYS;
  let help = false;

  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--apply") {
      apply = true;
      continue;
    }
    if (arg.startsWith("--revoked-grace-days=")) {
      revokedGraceDays = parseNonNegativeIntFlag(
        arg,
        "--revoked-grace-days=",
      );
      continue;
    }
    if (arg.startsWith("--login-grace-days=")) {
      expiredLoginGraceDays = parseNonNegativeIntFlag(
        arg,
        "--login-grace-days=",
      );
      continue;
    }
    throw new Error(`Opsi tidak dikenal: ${arg}`);
  }

  return { apply, revokedGraceDays, expiredLoginGraceDays, help };
}

/** Mencetak ringkasan hasil pembersihan ke stdout tanpa mencetak data rahasia. */
function printSummary(
  result: CleanupAuthResult,
  options: { revokedGraceDays: number; expiredLoginGraceDays: number },
): void {
  const modeLabel = result.dryRun
    ? "DRY-RUN (tidak ada baris yang dihapus)"
    : "APPLY (baris kedaluwarsa telah dihapus)";

  console.log("=== Ringkasan Pembersihan Tabel Auth ===");
  console.log(`Mode:                    ${modeLabel}`);
  console.log(`Grace revoked session:   ${options.revokedGraceDays} hari`);
  console.log(`Grace login attempts:    ${options.expiredLoginGraceDays} hari`);
  console.log(`user_sessions ditemukan:  ${result.sessionsFound}`);
  console.log(`login_attempts ditemukan: ${result.loginAttemptsFound}`);

  if (result.dryRun) {
    if (result.sessionsFound > 0 || result.loginAttemptsFound > 0) {
      console.log(
        "\nJalankan ulang dengan --apply untuk menghapus data yang ditemukan.",
      );
    } else {
      console.log("\nTidak ada data auth kedaluwarsa yang perlu dihapus.");
    }
    return;
  }

  console.log(`user_sessions dihapus:   ${result.sessionsDeleted}`);
  console.log(`login_attempts dihapus:  ${result.loginAttemptsDeleted}`);
}

/** Titik masuk eksekusi CLI untuk `npm run db:cleanup-auth`. */
async function main(): Promise<void> {
  loadDotEnvIfPresent();

  let args: ParsedCliArgs;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}\n`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  if (args.help) {
    printUsage();
    return;
  }

  try {
    const result = await cleanupExpiredAuthRecords({
      apply: args.apply,
      revokedGraceDays: args.revokedGraceDays,
      expiredLoginGraceDays: args.expiredLoginGraceDays,
    });
    printSummary(result, {
      revokedGraceDays: args.revokedGraceDays,
      expiredLoginGraceDays: args.expiredLoginGraceDays,
    });
  } finally {
    if (process.env.DATABASE_URL) {
      const dbModule = await import("@/db").catch(() => null);
      await dbModule?.pool.end().catch(() => undefined);
    }
  }
}

/** Menentukan apakah file ini dijalankan langsung sebagai script utama (bukan diimpor). */
function isMainModule(): boolean {
  const entryPath = process.argv[1];
  if (!entryPath) {
    return false;
  }
  return import.meta.url === pathToFileURL(path.resolve(entryPath)).href;
}

if (isMainModule()) {
  main().catch((error) => {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    const safeHint =
      typeof code === "string" && /^[A-Za-z0-9_]+$/.test(code)
        ? ` (code=${code})`
        : "";
    console.error(`Gagal menjalankan pembersihan auth${safeHint}.`);
    process.exitCode = 1;
  });
}