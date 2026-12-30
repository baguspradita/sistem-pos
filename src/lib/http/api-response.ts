/**
 * @file api-response.ts
 * Kumpulan helper HTTP bersama untuk route handler API Next.js.
 *
 * Tanggung jawab utama modul ini:
 * 1. Perlindungan CSRF berbasis pemeriksaan kesamaan origin (`assertSameOriginRequest`).
 * 2. Ekstraksi IP klien yang aman terhadap pemalsuan header (`extractClientIp`).
 * 3. Parsing dan validasi ketat body JSON, path param UUID, serta query param.
 * 4. Pemetaan error domain (`AppError`) menjadi respons JSON terstandar (`handleApiError`).
 */
import { isIP } from "node:net";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  AppError,
  ForbiddenError,
  RateLimitError,
  ValidationError,
} from "@/lib/auth/errors";

import { UNVERIFIED_DIRECT_IP } from "@/lib/constants/audit-labels";
import type { RequestAuditMeta } from "@/services/tenant-context";

// Re-export agar pemanggil server-side tetap dapat mengimpor konstanta ini dari `api-response`.
export { UNVERIFIED_DIRECT_IP };

/**
 * Membaca jumlah reverse proxy tepercaya dari env `TRUSTED_PROXY_COUNT`.
 * Nilai tidak valid atau negatif otomatis diperlakukan sebagai `0` (mode aman).
 *
 * @returns Bilangan bulat `>= 0` yang menyatakan jumlah hop proxy di depan aplikasi.
 */
function getTrustedProxyCount(): number {
  const raw = process.env.TRUSTED_PROXY_COUNT?.trim();
  if (!raw || !/^\d+$/.test(raw)) {
    return 0;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * Mengambil nilai hop ke-N dari kanan pada header berformat daftar koma (seperti `X-Forwarded-For`).
 * Mengapa dari kanan? Karena klien dapat menyisipkan nilai palsu di sisi kiri, sedangkan
 * reverse proxy tepercaya selalu menambahkan entri sebenarnya di ujung kanan.
 *
 * @param rawValue Nilai mentah header HTTP.
 * @param trustedProxyCount Jumlah proxy tepercaya di depan server aplikasi.
 * @returns Nilai hop tepercaya, atau `null` bila jumlah hop tidak mencukupi.
 */
function readTrustedHeaderHop(
  rawValue: string | null,
  trustedProxyCount: number,
): string | null {
  if (!rawValue || trustedProxyCount <= 0) {
    return null;
  }

  const hops = rawValue
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (hops.length < trustedProxyCount) {
    return null;
  }

  return hops[hops.length - trustedProxyCount] ?? null;
}

/**
 * Menentukan origin resmi aplikasi yang diharapkan untuk validasi CSRF same-origin.
 * Urutan prioritas: `APP_ORIGIN` eksplisit -> header forwarded dari proxy tepercaya
 * (jika `TRUSTED_PROXY_COUNT > 0`) -> header `Host` -> `request.nextUrl.origin`.
 *
 * @param request Objek permintaan Next.js.
 * @returns String origin kanonis (misalnya `https://pos.contoh.id`).
 * @throws {ForbiddenError} Bila header `Host` mengandung karakter mencurigakan atau tidak valid.
 */
export function resolveExpectedOrigin(request: NextRequest): string {
  const configuredOrigin = process.env.APP_ORIGIN?.trim();
  if (configuredOrigin) {
    try {
      const parsed = new URL(configuredOrigin);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.origin;
      }
    } catch {
      // Abaikan nilai APP_ORIGIN yang tidak valid lalu lanjut memakai header request.
    }
  }

  const trustedProxyCount = getTrustedProxyCount();
  const rawHost =
    trustedProxyCount > 0
      ? (readTrustedHeaderHop(
          request.headers.get("x-forwarded-host"),
          trustedProxyCount,
        ) ?? request.headers.get("host")?.trim())
      : request.headers.get("host")?.trim();

  const rawProto =
    trustedProxyCount > 0
      ? readTrustedHeaderHop(
          request.headers.get("x-forwarded-proto"),
          trustedProxyCount,
        )?.toLowerCase()
      : undefined;

  const protocol =
    rawProto === "http" || rawProto === "https"
      ? `${rawProto}:`
      : request.nextUrl.protocol;

  if (rawHost) {
    // Tolak spasi atau delimiter URL agar header Host tidak bisa memanipulasi hasil `new URL()`.
    if (/[\s/?#@]/.test(rawHost)) {
      throw new ForbiddenError("Header Host permintaan tidak valid.");
    }
    try {
      return new URL(`${protocol}//${rawHost}`).origin;
    } catch {
      throw new ForbiddenError("Header Host permintaan tidak valid.");
    }
  }

  return request.nextUrl.origin;
}

/**
 * Memastikan permintaan mutasi (POST/PUT/PATCH/DELETE) berasal dari origin yang sama (anti-CSRF).
 * Lapisan pemeriksaan berurutan:
 * 1. `Sec-Fetch-Site`: bila dikirim browser, harus bernilai `"same-origin"`.
 * 2. `Origin`: bila ada, tolak `"null"` dan wajib sama dengan `expectedOrigin`.
 * 3. `Referer`: fallback jika `Origin` tidak disertakan, origin-nya wajib cocok.
 * 4. Jika semua header pembukti tidak ada (kecuali `Sec-Fetch-Site: same-origin`), tolak permintaan.
 *
 * @param request Objek permintaan Next.js yang akan diperiksa.
 * @throws {ForbiddenError} Bila terindikasi permintaan lintas situs atau header origin tidak sah.
 */
export function assertSameOriginRequest(request: NextRequest): void {
  const expectedOrigin = resolveExpectedOrigin(request);

  const secFetchSite = request.headers
    .get("sec-fetch-site")
    ?.trim()
    .toLowerCase();
  if (secFetchSite && secFetchSite !== "same-origin") {
    throw new ForbiddenError("Permintaan lintas situs tidak diizinkan.");
  }

  const originHeader = request.headers.get("origin")?.trim();
  if (originHeader) {
    if (originHeader === "null") {
      throw new ForbiddenError("Origin permintaan tidak valid.");
    }
    let parsedOrigin: string;
    try {
      parsedOrigin = new URL(originHeader).origin;
    } catch {
      throw new ForbiddenError("Origin permintaan tidak valid.");
    }
    if (parsedOrigin !== expectedOrigin) {
      throw new ForbiddenError("Permintaan lintas origin tidak diizinkan.");
    }
    return;
  }

  const refererHeader = request.headers.get("referer")?.trim();
  if (refererHeader) {
    let parsedRefererOrigin: string;
    try {
      parsedRefererOrigin = new URL(refererHeader).origin;
    } catch {
      throw new ForbiddenError("Referer permintaan tidak valid.");
    }
    if (parsedRefererOrigin !== expectedOrigin) {
      throw new ForbiddenError("Permintaan lintas origin tidak diizinkan.");
    }
    return;
  }

  if (secFetchSite === "same-origin") {
    return;
  }

  throw new ForbiddenError(
    "Permintaan ditolak: header Origin atau Referer diperlukan.",
  );
}

/**
 * Membaca dan memvalidasi body request JSON terhadap skema Zod.
 * Memeriksa tipe MIME secara ketat (`application/json`) dan mengelompokkan error Zod
 * ke dalam peta `details` per field agar mudah ditampilkan di form frontend.
 *
 * @param request Objek permintaan Next.js.
 * @param schema Skema Zod tujuan untuk memvalidasi dan mengetik payload.
 * @returns Data bertipe `T` yang telah lolos validasi skema.
 * @throws {ValidationError} Bila Content-Type salah, JSON rusak, atau skema gagal.
 */
export async function parseJsonBody<T>(
  request: NextRequest,
  schema: z.ZodType<T>,
): Promise<T> {
  const contentType = request.headers.get("content-type");
  // Ambil bagian MIME sebelum parameter opsional seperti `; charset=utf-8`.
  const mimeType = contentType?.split(";")[0]?.trim().toLowerCase();
  if (mimeType !== "application/json") {
    throw new ValidationError(
      "Header Content-Type harus berupa application/json.",
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    throw new ValidationError("Format JSON tidak valid.");
  }

  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    const details: Record<string, string[]> = {};
    for (const issue of parsed.error.issues) {
      // Gunakan kunci `_form` untuk error validasi tingkat objek/form tanpa nama field spesifik.
      const key = issue.path.length > 0 ? issue.path.join(".") : "_form";
      if (!details[key]) {
        details[key] = [];
      }
      details[key].push(issue.message);
    }

    const firstMessage =
      parsed.error.issues[0]?.message ?? "Data yang dikirim tidak valid.";
    throw new ValidationError(firstMessage, details);
  }

  return parsed.data;
}

/**
 * Memvalidasi parameter string wajib agar berformat UUID yang sah.
 *
 * @param raw Nilai string mentah dari path param atau query param.
 * @param errorMessage Pesan kesalahan `ValidationError` bila format bukan UUID.
 * @returns String UUID tervalidasi.
 */
export function parseUuidParam(raw: string, errorMessage: string): string {
  const parsed = z.uuid(errorMessage).safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError(errorMessage);
  }
  return parsed.data;
}

/**
 * Memvalidasi query param UUID opsional; mengembalikan `undefined` bila tidak dikirim atau kosong.
 *
 * @param raw Nilai mentah dari `searchParams.get(...)`.
 * @param errorMessage Pesan kesalahan bila parameter diisi tetapi bukan UUID valid.
 * @returns String UUID tervalidasi atau `undefined`.
 */
export function parseOptionalUuidQueryParam(
  raw: string | null,
  errorMessage: string,
): string | undefined {
  if (raw === null || raw.trim() === "") {
    return undefined;
  }
  return parseUuidParam(raw.trim(), errorMessage);
}

/**
 * Mem-parsing query param boolean secara ketat (hanya `"true"`, `"false"`, atau kosong).
 * Nilai kosong dianggap `false`, sedangkan nilai ambigu seperti `"1"` atau `"yes"` ditolak.
 *
 * @param rawValue Nilai mentah dari `searchParams.get(...)`.
 * @param paramName Nama parameter untuk keperluan pesan error yang jelas.
 * @returns Nilai boolean hasil parsing.
 * @throws {ValidationError} Bila nilai selain `"true"`, `"false"`, atau string kosong.
 */
export function parseBooleanQueryParam(
  rawValue: string | null,
  paramName: string,
): boolean {
  if (rawValue === null || rawValue === "") {
    return false;
  }
  if (rawValue === "true") {
    return true;
  }
  if (rawValue === "false") {
    return false;
  }
  throw new ValidationError(
    `Parameter ${paramName} harus bernilai "true" atau "false".`,
  );
}

/**
 * Mengekstrak alamat IP klien dari header reverse proxy tepercaya untuk rate limiting dan audit.
 * Bila `TRUSTED_PROXY_COUNT` bernilai `0` atau nilai header bukan IPv4/IPv6 valid (`isIP`),
 * fungsi mengembalikan `UNVERIFIED_DIRECT_IP` agar header kiriman klien tidak bisa disalahgunakan.
 *
 * @param request Objek permintaan Next.js.
 * @returns Alamat IP tervalidasi atau `UNVERIFIED_DIRECT_IP`.
 */
export function extractClientIp(request: NextRequest): string {
  const trustedProxyCount = getTrustedProxyCount();
  if (trustedProxyCount <= 0) {
    return UNVERIFIED_DIRECT_IP;
  }

  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    const hops = forwardedFor
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (hops.length >= trustedProxyCount) {
      const candidate = hops[hops.length - trustedProxyCount];
      // `isIP` dari `node:net` mengembalikan 4 (IPv4), 6 (IPv6), atau 0 bila format tidak valid.
      if (candidate && isIP(candidate) !== 0) {
        return candidate;
      }
    }
    return UNVERIFIED_DIRECT_IP;
  }

  // Fallback ke `X-Real-IP` hanya aman bila aplikasi tepat di belakang satu reverse proxy.
  if (trustedProxyCount === 1) {
    const realIp = request.headers.get("x-real-ip")?.trim();
    if (realIp && isIP(realIp) !== 0) {
      return realIp;
    }
  }

  return UNVERIFIED_DIRECT_IP;
}

/**
 * Mengekstrak metadata audit request (`ipAddress` terverifikasi dan `userAgent`)
 * untuk diteruskan ke `toTenantContext(session, auditMeta)` pada route handler mutasi.
 *
 * @param request Objek permintaan Next.js.
 * @returns Objek `RequestAuditMeta` berisi `ipAddress` dan `userAgent`.
 */
export function extractRequestAuditMeta(
  request: NextRequest,
): RequestAuditMeta {
  return {
    ipAddress: extractClientIp(request),
    userAgent: request.headers.get("user-agent"),
  };
}

/**
 * Mengubah exception dari route handler menjadi objek `NextResponse` JSON yang konsisten.
 * - `RateLimitError` menyertakan field `retryAfterSeconds` dan header HTTP `Retry-After`.
 * - Subclass `AppError` lainnya mengembalikan status, pesan, kode, dan `details` opsional.
 * - Error tak terduga dicatat ke log server dan disembunyikan di balik pesan HTTP `500` umum
 *   agar detail teknis/stack trace tidak bocor ke klien.
 *
 * @param error Exception yang tertangkap di blok `catch` route handler.
 * @returns Respons JSON terstandar untuk dikirim kembali ke klien.
 */
export function handleApiError(error: unknown): NextResponse {
  if (error instanceof RateLimitError) {
    return NextResponse.json(
      {
        error: error.message,
        code: error.code,
        retryAfterSeconds: error.retryAfterSeconds,
      },
      {
        status: error.statusCode,
        headers: {
          "Retry-After": String(error.retryAfterSeconds),
        },
      },
    );
  }

  if (error instanceof AppError) {
    return NextResponse.json(
      {
        error: error.message,
        code: error.code,
        ...(error.details ? { details: error.details } : {}),
      },
      { status: error.statusCode },
    );
  }

  console.error("Unhandled API error:", error);
  return NextResponse.json(
    {
      error: "Terjadi kesalahan pada server.",
      code: "INTERNAL_SERVER_ERROR",
    },
    { status: 500 },
  );
}