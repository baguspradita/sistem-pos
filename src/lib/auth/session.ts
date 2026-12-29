/**
 * @file session.ts
 * Pengelolaan sesi autentikasi berbasis cookie HTTP-only + JWT HS256 + tabel DB `user_sessions`.
 *
 * Mengapa menggabungkan JWT dan database?
 * - JWT yang ditandatangani (`jose`) memastikan cookie tidak dapat dipalsukan klien
 *   dan memverifikasi klaim standar (`iss`, `aud`, `jti`, `iat`, `exp`).
 * - Pencatatan `jti` di tabel `user_sessions` memungkinkan sesi langsung dicabut
 *   (logout, blokir akun, atau rotasi sesi) tanpa harus menunggu masa aktif JWT habis.
 */
import { and, eq, gt, isNull, ne } from "drizzle-orm";
import { jwtVerify, SignJWT } from "jose";
import { cookies } from "next/headers";
import { cache } from "react";
import { v7 as uuidv7 } from "uuid";
import { db, type Database } from "@/db";
import {
  tenants,
  USER_ROLES,
  userSessions,
  users,
  type TenantTimezone,
  type UserRole,
} from "@/db/schema.mysql";

/** Nama cookie HTTP-only penyimpan token sesi JWT. */
export const SESSION_COOKIE_NAME = "pos_session";
/** Masa berlaku sesi selama 7 hari dalam satuan detik. */
export const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 hari
/** Klaim `iss` (issuer) JWT untuk memastikan token diterbitkan oleh aplikasi ini. */
export const SESSION_ISSUER = "kasirumkm";
/** Klaim `aud` (audience) JWT untuk mencegah token lintas tujuan dipakai sebagai sesi POS. */
export const SESSION_AUDIENCE = "pos-session";
// Nilai contoh bawaan dari template `.env` yang wajib ditolak agar produksi tidak memakai rahasia lemah.
const INSECURE_PLACEHOLDER_SECRETS = new Set([
  "replace-with-64-char-hex-secret",
  "isi_dengan_hasil_acak_minimal_32_byte",
]);
/** Panjang minimum `AUTH_SECRET` (256 bit / 32 byte UTF-8) sesuai rekomendasi HMAC-SHA256. */
const MIN_AUTH_SECRET_BYTES = 32;

/** Data identitas minimum yang disimpan di dalam payload token JWT sesi. */
export interface SessionPayload {
  userId: string;
  tenantId: string;
  role: UserRole;
}

/** Payload JWT yang sudah lolos verifikasi tanda tangan serta memiliki ID sesi (`jti`). */
export interface VerifiedSessionPayload extends SessionPayload {
  jti: string;
}

/** Data sesi lengkap hasil penggabungan token valid dengan data terbaru pengguna dan tenant di DB. */
export interface AuthenticatedSession {
  sessionId: string;
  userId: string;
  tenantId: string;
  role: UserRole;
  name: string;
  email: string;
  tenantName: string;
  timezone: TenantTimezone;
}

/**
 * Menentukan apakah flag `Secure` harus dipasang pada cookie sesi.
 * Flag ini dapat di-override lewat env `SESSION_COOKIE_SECURE` (misalnya `false`
 * saat menguji build production di HTTP lokal), dan default aktif di `NODE_ENV=production`.
 *
 * @returns `true` jika cookie hanya boleh dikirim lewat HTTPS.
 */
export function isSessionCookieSecure(): boolean {
  const configured = process.env.SESSION_COOKIE_SECURE?.trim().toLowerCase();
  if (configured === "false") {
    return false;
  }
  if (configured === "true") {
    return true;
  }
  return process.env.NODE_ENV === "production";
}

/**
 * Membaca dan memvalidasi kunci rahasia `AUTH_SECRET` untuk penandatanganan JWT.
 * Menolak secret kosong, nilai placeholder bawaan, maupun string di bawah 32 byte UTF-8.
 *
 * @returns Representasi byte UTF-8 dari `AUTH_SECRET` yang siap dipakai `jose`.
 * @throws {Error} Jika `AUTH_SECRET` tidak tersedia atau tidak memenuhi standar keamanan.
 */
export function getAuthSecret(): Uint8Array {
  const rawSecret = process.env.AUTH_SECRET;
  if (!rawSecret || rawSecret.trim().length === 0) {
    throw new Error(
      "AUTH_SECRET environment variable is not set. Configure AUTH_SECRET before signing or verifying sessions.",
    );
  }

  const trimmedSecret = rawSecret.trim();
  if (INSECURE_PLACEHOLDER_SECRETS.has(trimmedSecret.toLowerCase())) {
    throw new Error(
      "AUTH_SECRET must not use the default placeholder value. Configure a strong random secret.",
    );
  }

  // Hitung panjang byte UTF-8 sebenarnya (bukan sekadar `.length` karakter UTF-16).
  const encoded = new TextEncoder().encode(trimmedSecret);
  if (encoded.length < MIN_AUTH_SECRET_BYTES) {
    throw new Error(
      `AUTH_SECRET must be at least ${MIN_AUTH_SECRET_BYTES} UTF-8 bytes.`,
    );
  }

  return encoded;
}

/**
 * Type guard untuk memastikan klaim `role` pada JWT cocok dengan enum `USER_ROLES`.
 *
 * @param value Nilai mentah klaim `role` hasil decode JWT.
 * @returns `true` jika nilai adalah peran pengguna yang valid.
 */
function isUserRole(value: unknown): value is UserRole {
  return typeof value === "string" && (USER_ROLES as readonly string[]).includes(value);
}

/**
 * Menandatangani payload sesi menjadi string JWT dengan algoritma HS256.
 * Bila `jti` tidak disediakan, fungsi membuat UUIDv7 baru sebagai identitas unik token.
 *
 * @param payload Identitas pengguna, tenant, peran, dan `jti` opsional.
 * @returns String JWT siap disimpan di cookie sesi.
 */
export async function signSessionToken(
  payload: SessionPayload & { jti?: string },
): Promise<string> {
  const secret = getAuthSecret();
  const jti = payload.jti ?? uuidv7();
  return new SignJWT({
    userId: payload.userId,
    tenantId: payload.tenantId,
    role: payload.role,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setJti(jti)
    .setIssuer(SESSION_ISSUER)
    .setAudience(SESSION_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE_SECONDS}s`)
    .sign(secret);
}

/**
 * Memverifikasi tanda tangan, klaim wajib, dan struktur payload dari token JWT sesi.
 * Kegagalan verifikasi (kedaluwarsa, rusak, atau salah secret) mengembalikan `null`
 * alih-alih melempar exception agar caller mudah menganggap pengguna belum login.
 *
 * @param token Nilai cookie sesi mentah.
 * @returns Payload terverifikasi atau `null` jika token tidak valid.
 */
export async function verifySessionToken(
  token: string,
): Promise<VerifiedSessionPayload | null> {
  if (!token) {
    return null;
  }

  const secret = getAuthSecret();

  try {
    // Batasi algoritma secara eksplisit ke HS256 dan wajibkan klaim identitas/waktu.
    const { payload } = await jwtVerify(token, secret, {
      algorithms: ["HS256"],
      issuer: SESSION_ISSUER,
      audience: SESSION_AUDIENCE,
      requiredClaims: ["jti", "exp", "iat"],
    });

    // Pastikan seluruh klaim kustom bertipe benar sebelum dipakai sebagai identitas.
    if (
      typeof payload.jti !== "string" ||
      payload.jti.trim().length === 0 ||
      typeof payload.userId !== "string" ||
      typeof payload.tenantId !== "string" ||
      !isUserRole(payload.role)
    ) {
      return null;
    }

    return {
      jti: payload.jti,
      userId: payload.userId,
      tenantId: payload.tenantId,
      role: payload.role,
    };
  } catch {
    return null;
  }
}

/**
 * Membuat sesi baru di database (`user_sessions`) lalu mengirim cookie HTTP-only ke klien.
 * `jti` yang sama dipakai sebagai primary key baris sesi agar bisa dicabut kapan saja.
 *
 * @param payload Identitas pengguna, tenant, dan peran yang akan dibuatkan sesi.
 */
export async function createSessionCookie(
  payload: SessionPayload,
): Promise<void> {
  const jti = uuidv7();
  const expiresAt = new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000);
  const token = await signSessionToken({ ...payload, jti });

  await db.insert(userSessions).values({
    id: jti,
    tenantId: payload.tenantId,
    userId: payload.userId,
    expiresAt,
    revokedAt: null,
  });

  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    // `httpOnly` mencegah JavaScript di browser membaca token (mitigasi pencurian via XSS).
    httpOnly: true,
    // `sameSite: "lax"` membantu menahan serangan CSRF pada permintaan lintas situs.
    sameSite: "lax",
    secure: isSessionCookieSecure(),
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

/**
 * Menghapus cookie sesi dari browser dengan menimpanya menggunakan nilai kosong dan `maxAge: 0`.
 * Atribut cookie harus sama dengan saat pembuatan agar browser benar-benar menimpanya.
 */
export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: isSessionCookieSecure(),
    path: "/",
    maxAge: 0,
  });
}

/**
 * Mencabut sesi aktif di database (`revokedAt = now`) lalu menghapus cookie pada browser.
 * Token yang sudah disimpan pihak lain tidak akan bisa dipakai ulang walau belum kedaluwarsa.
 */
export async function revokeCurrentSession(): Promise<void> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;

  if (token) {
    const verified = await verifySessionToken(token);
    if (verified) {
      // Batasi pembaruan dengan userId, tenantId, dan revokedAt IS NULL agar idempoten dan aman.
      await db
        .update(userSessions)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(userSessions.id, verified.jti),
            eq(userSessions.userId, verified.userId),
            eq(userSessions.tenantId, verified.tenantId),
            isNull(userSessions.revokedAt),
          ),
        );
    }
  }

  await clearSessionCookie();
}

/**
 * Mencabut seluruh sesi aktif milik pengguna tertentu di dalam satu tenant.
 * Dapat dipanggil memakai koneksi `db` utama maupun objek transaksi `tx` agar
 * perubahan kata sandi dan pencabutan sesi berjalan dalam satu transaksi atomik.
 *
 * @param executor Koneksi database atau objek transaksi yang mendukung operasi `update`.
 * @param tenantId ID usaha (tenant) pemilik akun.
 * @param userId ID pengguna yang sesi aktifnya akan dicabut.
 * @param options Opsi tambahan; `exceptSessionId` mempertahankan satu sesi agar tetap aktif.
 * @returns Jumlah baris sesi aktif yang berhasil dicabut.
 */
export async function revokeUserSessions(
  executor: Pick<Database, "update">,
  tenantId: string,
  userId: string,
  options?: { exceptSessionId?: string },
): Promise<number> {
  const conditions = [
    eq(userSessions.tenantId, tenantId),
    eq(userSessions.userId, userId),
    isNull(userSessions.revokedAt),
  ];

  // Kecualikan sesi yang sedang dipakai saat pengguna mengganti kata sandi sendiri.
  if (options?.exceptSessionId) {
    conditions.push(ne(userSessions.id, options.exceptSessionId));
  }

  const [resultHeader] = await executor
    .update(userSessions)
    .set({ revokedAt: new Date() })
    .where(and(...conditions));

  return Number(
    (resultHeader as { affectedRows?: number } | undefined)?.affectedRows ?? 0,
  );
}

/**
 * Mengambil dan memvalidasi sesi pengguna dari cookie request saat ini.
 * Selain memverifikasi JWT, fungsi juga mengecek ke DB agar perubahan peran, nama,
 * status aktif akun, maupun pencabutan sesi langsung berlaku tanpa menunggu logout.
 * Dibungkus `React.cache()` agar beberapa pemanggilan dalam satu request Server Component
 * (mis. layout dan page) cukup menjalankan satu query database.
 *
 * @returns Objek `AuthenticatedSession` bila sesi sah dan akun aktif, atau `null`.
 */
export const getSession = cache(
  async (): Promise<AuthenticatedSession | null> => {
    const cookieStore = await cookies();
    const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
    if (!token) {
      return null;
    }

    const verified = await verifySessionToken(token);
    if (!verified) {
      return null;
    }

    const now = new Date();

    // Pastikan baris sesi di DB belum dicabut dan belum kedaluwarsa, sekaligus ambil data user dan tenant aktif.
    const rows = await db
      .select({
        userId: users.id,
        tenantId: users.tenantId,
        role: users.role,
        name: users.name,
        email: users.email,
        isActive: users.isActive,
        tenantName: tenants.name,
        timezone: tenants.timezone,
      })
      .from(userSessions)
      .innerJoin(
        users,
        and(
          eq(userSessions.userId, users.id),
          eq(userSessions.tenantId, users.tenantId),
        ),
      )
      .innerJoin(tenants, eq(users.tenantId, tenants.id))
      .where(
        and(
          eq(userSessions.id, verified.jti),
          eq(userSessions.userId, verified.userId),
          eq(userSessions.tenantId, verified.tenantId),
          isNull(userSessions.revokedAt),
          gt(userSessions.expiresAt, now),
        ),
      )
      .limit(1);

    const row = rows[0];
    // Tolak akses jika baris sesi tidak ditemukan atau akun pengguna sudah dinonaktifkan.
    if (!row || !row.isActive) {
      return null;
    }

    return {
      sessionId: verified.jti,
      userId: row.userId,
      tenantId: row.tenantId,
      role: row.role,
      name: row.name,
      email: row.email,
      tenantName: row.tenantName,
      timezone: row.timezone,
    };
  },
);