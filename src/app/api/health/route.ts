/**
 * @file src/app/api/health/route.ts
 * Route Handler API Pemeriksaan Kesehatan Sistem (`GET /api/health`).
 *
 * Endpoint ini sengaja tidak memakai autentikasi agar load balancer, uptime monitor,
 * maupun orkestrator container dapat mengecek kesiapan aplikasi dan koneksi database.
 *
 * Catatan keamanan untuk pemula:
 * - Hanya menjalankan query ringan `SELECT 1` dengan batas waktu 3 detik agar permintaan
 *   tidak menggantung ketika server database melambat atau terputus.
 * - Respons gagal tidak pernah menampilkan stack trace, URL koneksi, nama host, maupun
 *   kredensial database. Detail aman hanya dicatat ke log server.
 * - Header `Cache-Control: no-store` mencegah proxy/CDN menyimpan status sehat palsu.
 */
import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";

/** Batas waktu maksimum (ms) untuk pemeriksaan konektivitas database. */
const DB_HEALTH_TIMEOUT_MS = 3000;
/** Nama error internal untuk membedakan kegagalan timeout dari error driver DB. */
const HEALTH_TIMEOUT_ERROR_NAME = "HealthCheckTimeoutError";
/** Header respons agar status health check tidak pernah di-cache. */
const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;
/** Pola nama error sederhana yang aman ditulis ke log server. */
const SAFE_ERROR_NAME_PATTERN = /^[A-Za-z0-9_]+$/;

/** Pastikan route ini selalu dievaluasi ulang pada setiap permintaan HTTP. */
export const dynamic = "force-dynamic";

/**
 * Mengekstrak ringkasan alasan error yang aman untuk log server tanpa membocorkan
 * stack trace, string koneksi, maupun kredensial database.
 *
 * @param error Exception yang tertangkap saat menjalankan `SELECT 1`.
 * @returns String deskriptif singkat yang aman dicatat di log server.
 */
function getSafeErrorReason(error: unknown): string {
  if (error instanceof Error && error.name === HEALTH_TIMEOUT_ERROR_NAME) {
    return error.message;
  }

  // Telusuri rantai `cause` karena Drizzle membungkus error asli mysql2 di dalamnya.
  let current: unknown = error;
  while (current && typeof current === "object") {
    const err = current as {
      code?: unknown;
      errno?: unknown;
      cause?: unknown;
    };
    const safeCode =
      typeof err.code === "string" && SAFE_ERROR_NAME_PATTERN.test(err.code)
        ? err.code
        : undefined;
    const safeErrno =
      typeof err.errno === "number" && Number.isFinite(err.errno)
        ? err.errno
        : undefined;

    if (safeCode !== undefined && safeErrno !== undefined) {
      return `Database error (code=${safeCode}, errno=${safeErrno})`;
    }
    if (safeCode !== undefined) {
      return `Database error (code=${safeCode})`;
    }
    if (safeErrno !== undefined) {
      return `Database error (errno=${safeErrno})`;
    }

    current = err.cause;
  }

  if (error instanceof Error && SAFE_ERROR_NAME_PATTERN.test(error.name)) {
    return `Database error (name=${error.name})`;
  }

  return "Unknown database error";
}

/**
 * Menjalankan `SELECT 1` dengan batas waktu ketat dan membersihkan timer setelah selesai
 * agar tidak meninggalkan handle timer menggantung di proses Node.js.
 *
 * @param timeoutMs Batas waktu tunggu dalam milidetik.
 */
async function pingDatabaseWithTimeout(timeoutMs: number): Promise<void> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      const timeoutError = new Error(
        `Database health check timed out after ${timeoutMs}ms`,
      );
      timeoutError.name = HEALTH_TIMEOUT_ERROR_NAME;
      reject(timeoutError);
    }, timeoutMs);
  });

  // Pasang penangkap kosong agar jika timeout menang dan query gagal belakangan,
  // Node.js tidak memicu event `unhandledRejection`.
  const queryPromise = db.execute(sql`SELECT 1`);
  queryPromise.catch(() => undefined);

  try {
    await Promise.race([queryPromise, timeoutPromise]);
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}

/**
 * Memeriksa status operasional aplikasi dan konektivitas database MySQL.
 *
 * Kode status dan bentuk respons:
 * - `200 OK` (`Cache-Control: no-store`):
 *   `{ status: "ok", database: "ok", timestamp: string }`.
 * - `503 Service Unavailable` (`Cache-Control: no-store`):
 *   `{ status: "error", database: "unavailable", timestamp: string }`.
 *
 * @returns `NextResponse` JSON berisi status layanan dan timestamp UTC ISO-8601.
 */
export async function GET() {
  try {
    await pingDatabaseWithTimeout(DB_HEALTH_TIMEOUT_MS);

    return NextResponse.json(
      {
        status: "ok",
        database: "ok",
        timestamp: new Date().toISOString(),
      },
      {
        status: 200,
        headers: NO_STORE_HEADERS,
      },
    );
  } catch (error) {
    // Catat hanya metadata aman; jangan cetak objek error mentah, stack, atau URL koneksi.
    console.error(
      `[health] Pemeriksaan database gagal: ${getSafeErrorReason(error)}`,
    );

    return NextResponse.json(
      {
        status: "error",
        database: "unavailable",
        timestamp: new Date().toISOString(),
      },
      {
        status: 503,
        headers: NO_STORE_HEADERS,
      },
    );
  }
}