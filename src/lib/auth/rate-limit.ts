/**
 * @file rate-limit.ts
 * Pembatas percobaan (rate limiter) login dan registrasi berbasis tabel MySQL `login_attempts`.
 *
 * Pendekatan penyimpanan di database (bukan memori proses) membuat batas percobaan
 * tetap akurat pada server multi-instance maupun setelah restart aplikasi.
 *
 * Strategi perlindungan yang diterapkan:
 * 1. Login memakai dua ember (bucket) sekaligus: kombinasi `email + IP` (maks 5 kali)
 *    dan cakupan global `email + __global__` (maks 15 kali) agar serangan tetap tertahan
 *    walau penyerang berganti-ganti IP atau menggunakan header proxy yang tidak tepercaya.
 * 2. Registrasi dibatasi per IP memakai email sentinel `__register__` (maks 5 kali per jam).
 * 3. Operasi baca-ubah-simpan memakai transaksi dengan row lock `FOR UPDATE`, urutan kunci
 *    deterministik, serta mekanisme retry saat terjadi deadlock InnoDB (`1213`).
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import { loginAttempts } from "@/db/schema.mysql";
import {
  isMysqlDeadlockError,
  isMysqlDuplicateEntryError,
} from "@/lib/db/errors";

/** Batas maksimum percobaan login per kombinasi email dan IP dalam satu jendela waktu. */
export const MAX_LOGIN_ATTEMPTS = 5;
/** Batas maksimum percobaan login global per email (lintas semua IP). */
export const MAX_GLOBAL_LOGIN_ATTEMPTS = 15;
/** Nilai sentinel pada kolom `ip_address` untuk menghitung percobaan global per email. */
export const GLOBAL_IP_SCOPE = "__global__";
/** Nilai sentinel pada kolom `email` untuk menghitung percobaan registrasi per IP. */
export const REGISTER_RATE_LIMIT_EMAIL = "__register__";
/** Batas maksimum percobaan registrasi usaha baru per IP dalam satu jam. */
export const MAX_REGISTER_ATTEMPTS = 5;
/** Durasi jendela dan penguncian rate limit registrasi: 1 jam (dalam milidetik). */
export const REGISTER_WINDOW_MS = 60 * 60 * 1000;
/** Durasi jendela penghitungan percobaan login gagal: 15 menit (dalam milidetik). */
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
/** Durasi penguncian sementara setelah batas login terlampaui: 15 menit (dalam milidetik). */
export const LOCKOUT_DURATION_MS = 15 * 60 * 1000;
/** Panjang maksimum alamat IPv6 tekstual sesuai ukuran kolom DB. */
const MAX_IP_LENGTH = 45;
/** Batas pengulangan transaksi saat MySQL mengembalikan error deadlock (errno 1213). */
const MAX_DEADLOCK_RETRIES = 6;

/** Hasil pengecekan apakah sebuah permintaan boleh dilanjutkan atau sedang dikunci. */
export interface RateLimitCheckResult {
  allowed: boolean;
  /** Sisa waktu tunggu dalam detik bila `allowed` bernilai `false`. */
  retryAfterSeconds?: number;
}

/** Hasil pencatatan kegagalan login untuk memberi tahu caller apakah akun kini terkunci. */
export interface FailedLoginRecordResult {
  attempts: number;
  locked: boolean;
  /** Durasi tunggu tersisa dalam detik bila `locked` bernilai `true`. */
  retryAfterSeconds?: number;
}

/**
 * Menormalkan email (hapus spasi, huruf kecil, maks 255 karakter) agar variasi
 * huruf besar/kecil tidak membuat ember rate limit terpisah.
 *
 * @param email Alamat email mentah dari input pengguna.
 * @returns Email ternormalisasi untuk kunci pencarian `login_attempts`.
 */
function normalizeEmail(email: string): string {
  return email.trim().toLowerCase().slice(0, 255);
}

/**
 * Menormalkan alamat IP klien dan mencegah input klien menyamar sebagai `GLOBAL_IP_SCOPE`.
 *
 * @param ip Alamat IP hasil ekstraksi request.
 * @returns IP bersih maks 45 karakter, atau `"unknown"` jika kosong atau berisi nilai sentinel.
 */
function normalizeIp(ip: string): string {
  const cleaned = ip.trim();
  if (!cleaned || cleaned === GLOBAL_IP_SCOPE) {
    return "unknown";
  }
  return cleaned.slice(0, MAX_IP_LENGTH);
}

/**
 * Menghitung sisa waktu penguncian dalam satuan detik (dibulatkan ke atas).
 *
 * @param lockedUntil Waktu berakhirnya penguncian dari database, atau `null`.
 * @param nowMs Timestamp saat ini dalam milidetik.
 * @returns Sisa detik minimal `1` jika masih terkunci, atau `null` jika sudah bebas.
 */
function getRetryAfterSeconds(
  lockedUntil: Date | null,
  nowMs: number,
): number | null {
  if (!lockedUntil || lockedUntil.getTime() <= nowMs) {
    return null;
  }
  return Math.max(1, Math.ceil((lockedUntil.getTime() - nowMs) / 1000));
}

/**
 * Menghitung jumlah percobaan berikutnya dan waktu kunci baru untuk satu baris rate limit.
 * Jika jendela waktu atau masa kunci sebelumnya sudah lewat, penghitung di-reset ke `1`.
 *
 * @param row Status baris `login_attempts` saat ini.
 * @param maxAttempts Batas maksimum percobaan sebelum terkunci.
 * @param windowMs Lama jendela waktu penghitungan (ms).
 * @param lockoutMs Lama penguncian ketika batas tercapai (ms).
 * @param now Waktu eksekusi saat ini.
 * @returns Nilai `attempts` dan `lockedUntil` berikutnya untuk disimpan ke DB.
 */
function computeNextBucketState(
  row: { attempts: number; lockedUntil: Date | null; lastAttemptAt: Date },
  maxAttempts: number,
  windowMs: number,
  lockoutMs: number,
  now: Date,
): { attempts: number; lockedUntil: Date | null } {
  const nowMs = now.getTime();
  const windowExpired = nowMs - row.lastAttemptAt.getTime() > windowMs;
  const lockExpired =
    row.lockedUntil !== null && row.lockedUntil.getTime() <= nowMs;

  const nextAttempts = windowExpired || lockExpired ? 1 : row.attempts + 1;
  const lockedUntil =
    nextAttempts >= maxAttempts ? new Date(nowMs + lockoutMs) : null;

  return {
    attempts: nextAttempts,
    lockedUntil,
  };
}

/**
 * Menjalankan operasi DB dengan percobaan ulang otomatis bila terjadi deadlock MySQL.
 * Jeda acak singkat (jitter 5 sampai 19 ms) membantu mengurai bentrokan antar request paralel.
 *
 * @param operation Fungsi asinkron berisi query atau transaksi MySQL.
 * @returns Hasil dari `operation` bila berhasil.
 */
async function runWithDeadlockRetry<T>(
  operation: () => Promise<T>,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (!isMysqlDeadlockError(error) || attempt >= MAX_DEADLOCK_RETRIES) {
        throw error;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, 5 + Math.floor(Math.random() * 15)),
      );
    }
  }
}

/**
 * Memastikan baris ember awal untuk setiap scope sudah tersedia sebelum transaksi lock.
 * Menggunakan `insert().ignore()` agar aman dipanggil bersamaan tanpa memicu error duplikat.
 *
 * @param normalizedEmail Email atau nilai sentinel yang telah dinormalkan.
 * @param scopes Daftar scope `ipAddress` yang harus ada di DB.
 * @param now Waktu inisialisasi awal.
 */
async function ensureScopeRowsExist(
  normalizedEmail: string,
  scopes: readonly string[],
  now: Date,
): Promise<void> {
  for (const scope of scopes) {
    await runWithDeadlockRetry(() =>
      db
        .insert(loginAttempts)
        .ignore()
        .values({
          id: uuidv7(),
          email: normalizedEmail,
          ipAddress: scope,
          attempts: 0,
          lockedUntil: null,
          lastAttemptAt: now,
        }),
    );
  }
}

/**
 * Memeriksa (tanpa menambah hitungan) apakah kombinasi email dan IP sedang dikunci.
 * Mengecek kedua scope sekaligus (IP spesifik dan `__global__`) dan memilih sisa kunci terlama.
 *
 * @param email Alamat email login.
 * @param ip Alamat IP klien.
 * @returns Status izin akses beserta `retryAfterSeconds` bila masih terkunci.
 */
export async function checkLoginRateLimit(
  email: string,
  ip: string,
): Promise<RateLimitCheckResult> {
  const normalizedEmail = normalizeEmail(email);
  const normalizedIp = normalizeIp(ip);

  const rows = await db
    .select({
      attempts: loginAttempts.attempts,
      lockedUntil: loginAttempts.lockedUntil,
      lastAttemptAt: loginAttempts.lastAttemptAt,
    })
    .from(loginAttempts)
    .where(
      and(
        eq(loginAttempts.email, normalizedEmail),
        inArray(loginAttempts.ipAddress, [normalizedIp, GLOBAL_IP_SCOPE]),
      ),
    );

  const nowMs = Date.now();
  let maxRetryAfterSeconds = 0;
  for (const record of rows) {
    const retryAfter = getRetryAfterSeconds(record.lockedUntil, nowMs);
    if (retryAfter !== null && retryAfter > maxRetryAfterSeconds) {
      maxRetryAfterSeconds = retryAfter;
    }
  }

  if (maxRetryAfterSeconds > 0) {
    return {
      allowed: false,
      retryAfterSeconds: maxRetryAfterSeconds,
    };
  }

  return { allowed: true };
}

/**
 * Memesan satu slot percobaan login secara atomik untuk scope IP dan scope global.
 * Dipanggil sebelum verifikasi password agar lonjakan request paralel tidak lolos
 * melewati batas maksimum akibat race condition.
 *
 * @param email Alamat email login.
 * @param ip Alamat IP klien.
 * @returns `{ allowed: true }` jika slot berhasil dipakai, atau `{ allowed: false, retryAfterSeconds }` bila terkunci.
 */
export async function consumeLoginAttemptSlot(
  email: string,
  ip: string,
): Promise<RateLimitCheckResult> {
  const normalizedEmail = normalizeEmail(email);
  const normalizedIp = normalizeIp(ip);
  const now = new Date();
  const nowMs = now.getTime();
  // Urutkan scope secara leksikografis agar urutan row lock selalu sama dan mencegah deadlock InnoDB.
  const scopes = [normalizedIp, GLOBAL_IP_SCOPE].sort();

  await ensureScopeRowsExist(normalizedEmail, scopes, now);

  return runWithDeadlockRetry(() =>
    db.transaction(async (tx) => {
      const selectLockedRows = async () =>
        tx
          .select()
          .from(loginAttempts)
          .where(
            and(
              eq(loginAttempts.email, normalizedEmail),
              inArray(loginAttempts.ipAddress, scopes),
            ),
          )
          .orderBy(asc(loginAttempts.ipAddress))
          .for("update");

      let lockedRows = await selectLockedRows();

      // Buat ulang baris jika ada proses reset paralel yang menghapusnya di antara pre-insert dan FOR UPDATE.
      if (lockedRows.length < scopes.length) {
        const present = new Set(lockedRows.map((row) => row.ipAddress));
        const missing = scopes.filter((scope) => !present.has(scope));
        for (const scope of missing) {
          await tx
            .insert(loginAttempts)
            .ignore()
            .values({
              id: uuidv7(),
              email: normalizedEmail,
              ipAddress: scope,
              attempts: 0,
              lockedUntil: null,
              lastAttemptAt: now,
            });
        }
        lockedRows = await selectLockedRows();
      }

      // Bila salah satu ember (IP atau global) masih terkunci, tolak tanpa menambah hitungan.
      let maxRetryAfterSeconds = 0;
      for (const row of lockedRows) {
        const retryAfter = getRetryAfterSeconds(row.lockedUntil, nowMs);
        if (retryAfter !== null && retryAfter > maxRetryAfterSeconds) {
          maxRetryAfterSeconds = retryAfter;
        }
      }

      if (maxRetryAfterSeconds > 0) {
        return {
          allowed: false,
          retryAfterSeconds: maxRetryAfterSeconds,
        };
      }

      // Naikkan hitungan pada kedua ember memakai batas masing-masing (global lebih longgar dari per-IP).
      for (const row of lockedRows) {
        const maxForScope =
          row.ipAddress === GLOBAL_IP_SCOPE
            ? MAX_GLOBAL_LOGIN_ATTEMPTS
            : MAX_LOGIN_ATTEMPTS;
        const nextState = computeNextBucketState(
          row,
          maxForScope,
          RATE_LIMIT_WINDOW_MS,
          LOCKOUT_DURATION_MS,
          now,
        );

        await tx
          .update(loginAttempts)
          .set({
            attempts: nextState.attempts,
            lockedUntil: nextState.lockedUntil,
            lastAttemptAt: now,
          })
          .where(eq(loginAttempts.id, row.id));
      }

      return { allowed: true };
    }),
  );
}

/**
 * Mencatat satu kegagalan login pada ember spesifik `email + IP`.
 * Berbeda dari `consumeLoginAttemptSlot`, fungsi ini hanya memperbarui baris scope IP
 * (bukan `__global__`) dan menangani benturan insert awal via `ER_DUP_ENTRY`.
 *
 * @param email Alamat email login yang gagal.
 * @param ip Alamat IP klien.
 * @returns Jumlah percobaan terbaru serta status penguncian.
 */
export async function recordFailedLogin(
  email: string,
  ip: string,
): Promise<FailedLoginRecordResult> {
  const normalizedEmail = normalizeEmail(email);
  const normalizedIp = normalizeIp(ip);
  const now = new Date();
  const nowMs = now.getTime();

  return db.transaction(async (tx) => {
    const selectForUpdate = async () =>
      tx
        .select()
        .from(loginAttempts)
        .where(
          and(
            eq(loginAttempts.email, normalizedEmail),
            eq(loginAttempts.ipAddress, normalizedIp),
          ),
        )
        .for("update")
        .limit(1);

    let existing = (await selectForUpdate())[0];

    if (!existing) {
      try {
        await tx.insert(loginAttempts).values({
          id: uuidv7(),
          email: normalizedEmail,
          ipAddress: normalizedIp,
          attempts: 1,
          lockedUntil: null,
          lastAttemptAt: now,
        });
        return { attempts: 1, locked: false };
      } catch (error) {
        if (!isMysqlDuplicateEntryError(error)) {
          throw error;
        }
        // Request paralel berhasil menyisipkan baris terlebih dahulu; kunci lalu lanjutkan kenaikan hitungan.
        existing = (await selectForUpdate())[0];
        if (!existing) {
          throw error;
        }
      }
    }

    const existingRetryAfter = getRetryAfterSeconds(existing.lockedUntil, nowMs);
    if (existingRetryAfter !== null) {
      return {
        attempts: existing.attempts,
        locked: true,
        retryAfterSeconds: existingRetryAfter,
      };
    }

    const nextState = computeNextBucketState(
      existing,
      MAX_LOGIN_ATTEMPTS,
      RATE_LIMIT_WINDOW_MS,
      LOCKOUT_DURATION_MS,
      now,
    );

    await tx
      .update(loginAttempts)
      .set({
        attempts: nextState.attempts,
        lockedUntil: nextState.lockedUntil,
        lastAttemptAt: now,
      })
      .where(eq(loginAttempts.id, existing.id));

    if (nextState.lockedUntil) {
      return {
        attempts: nextState.attempts,
        locked: true,
        retryAfterSeconds: Math.ceil(LOCKOUT_DURATION_MS / 1000),
      };
    }

    return {
      attempts: nextState.attempts,
      locked: false,
    };
  });
}

/**
 * Menghapus catatan rate limit (scope IP dan `__global__`) setelah pengguna berhasil login.
 *
 * @param email Alamat email yang berhasil masuk.
 * @param ip Alamat IP klien.
 */
export async function resetLoginRateLimit(
  email: string,
  ip: string,
): Promise<void> {
  const normalizedEmail = normalizeEmail(email);
  const normalizedIp = normalizeIp(ip);

  await db
    .delete(loginAttempts)
    .where(
      and(
        eq(loginAttempts.email, normalizedEmail),
        inArray(loginAttempts.ipAddress, [normalizedIp, GLOBAL_IP_SCOPE]),
      ),
    );
}

/**
 * Memeriksa dan langsung mengonsumsi satu slot percobaan registrasi usaha berdasarkan IP.
 * Menggunakan jendela sekaligus durasi penguncian 1 jam (`REGISTER_WINDOW_MS`).
 *
 * @param ip Alamat IP pengirim request registrasi.
 * @returns Status apakah registrasi diperbolehkan beserta `retryAfterSeconds` bila dibatasi.
 */
export async function checkRegisterRateLimit(
  ip: string,
): Promise<RateLimitCheckResult> {
  const normalizedIp = normalizeIp(ip);
  const now = new Date();
  const nowMs = now.getTime();

  await ensureScopeRowsExist(REGISTER_RATE_LIMIT_EMAIL, [normalizedIp], now);

  return runWithDeadlockRetry(() =>
    db.transaction(async (tx) => {
      const selectForUpdate = async () =>
        tx
          .select()
          .from(loginAttempts)
          .where(
            and(
              eq(loginAttempts.email, REGISTER_RATE_LIMIT_EMAIL),
              eq(loginAttempts.ipAddress, normalizedIp),
            ),
          )
          .for("update")
          .limit(1);

      let rows = await selectForUpdate();
      // Pastikan baris ada kembali bila terhapus secara paralel sebelum lock diperoleh.
      if (!rows[0]) {
        await tx
          .insert(loginAttempts)
          .ignore()
          .values({
            id: uuidv7(),
            email: REGISTER_RATE_LIMIT_EMAIL,
            ipAddress: normalizedIp,
            attempts: 0,
            lockedUntil: null,
            lastAttemptAt: now,
          });
        rows = await selectForUpdate();
      }

      const existing = rows[0];
      if (!existing) {
        return { allowed: true };
      }

      const retryAfter = getRetryAfterSeconds(existing.lockedUntil, nowMs);
      if (retryAfter !== null) {
        return {
          allowed: false,
          retryAfterSeconds: retryAfter,
        };
      }

      const nextState = computeNextBucketState(
        existing,
        MAX_REGISTER_ATTEMPTS,
        REGISTER_WINDOW_MS,
        REGISTER_WINDOW_MS,
        now,
      );

      await tx
        .update(loginAttempts)
        .set({
          attempts: nextState.attempts,
          lockedUntil: nextState.lockedUntil,
          lastAttemptAt: now,
        })
        .where(eq(loginAttempts.id, existing.id));

      return { allowed: true };
    }),
  );
}