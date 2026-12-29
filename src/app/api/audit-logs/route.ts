/**
 * @file src/app/api/audit-logs/route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `GET /api/audit-logs`.
 *
 * Menyediakan pembacaan jejak audit (*audit trail*) tenant secara *append-only*
 * khusus untuk pemilik usaha (`owner`) dengan filter aksi, tipe entitas, pelaku,
 * rentang tanggal bisnis, serta paginasi berbasis `page` dan `limit`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { ValidationError } from "@/lib/auth/errors";
import { requireRole } from "@/lib/auth/rbac";
import { handleApiError } from "@/lib/http/api-response";
import {
  DEFAULT_AUDIT_LOGS_LIMIT,
  listAuditLogs,
  MAX_AUDIT_LOGS_LIMIT,
  MAX_AUDIT_LOGS_PAGE,
} from "@/services/audit.service";
import { toTenantContext } from "@/services/tenant-context";

/**
 * Mengurai query parameter bilangan bulat positif secara ketat (tanpa koersi diam-diam).
 *
 * Nilai kosong atau tidak dikirim memakai `defaultValue`. Karakter non-digit
 * (termasuk tanda minus, spasi di tengah, atau desimal) langsung ditolak dengan
 * `ValidationError` (HTTP 400).
 *
 * @param raw Nilai mentah dari `URLSearchParams.get(...)`.
 * @param paramName Nama parameter untuk pesan error validasi.
 * @param defaultValue Nilai bawaan bila parameter kosong atau tidak dikirim.
 * @param maxValue Batas atas opsional untuk mencegah nilai paginasi terlalu besar.
 * @returns Bilangan bulat aman minimal 1 dan maksimal `maxValue` (bila diisi).
 * @throws {ValidationError} Jika format bukan digit bulat atau di luar rentang yang diizinkan.
 */
function parsePositiveIntParam(
  raw: string | null,
  paramName: string,
  defaultValue: number,
  maxValue?: number,
): number {
  if (raw === null || raw.trim() === "") {
    return defaultValue;
  }
  const trimmed = raw.trim();
  // Hanya terima digit murni agar nilai seperti "1abc" atau "-2" tidak lolos `parseInt`.
  if (!/^\d+$/.test(trimmed)) {
    throw new ValidationError(
      maxValue !== undefined
        ? `Parameter ${paramName} harus berupa bilangan bulat antara 1 dan ${maxValue}.`
        : `Parameter ${paramName} harus berupa bilangan bulat positif.`,
    );
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < 1 ||
    (maxValue !== undefined && parsed > maxValue)
  ) {
    throw new ValidationError(
      maxValue !== undefined
        ? `Parameter ${paramName} harus antara 1 dan ${maxValue}.`
        : `Parameter ${paramName} harus minimal 1.`,
    );
  }
  return parsed;
}

/**
 * Mengurai filter teks opsional dari query string dengan batas panjang 64 karakter.
 *
 * @param raw Nilai mentah dari `URLSearchParams.get(...)`.
 * @param paramName Nama parameter untuk pesan error validasi.
 * @returns String hasil trim, atau `undefined` jika kosong/tidak dikirim.
 * @throws {ValidationError} Jika panjang teks melebihi 64 karakter.
 */
function parseOptionalFilterText(
  raw: string | null,
  paramName: string,
): string | undefined {
  if (raw === null || raw.trim() === "") {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length > 64) {
    throw new ValidationError(`Parameter ${paramName} maksimal 64 karakter.`);
  }
  return trimmed;
}

/**
 * Mengambil daftar log audit tenant dengan filter opsional dan paginasi.
 *
 * Autentikasi, RBAC, dan CSRF:
 * - Wajib login sebagai `owner` (`requireRole(["owner"])`).
 * - Tidak memerlukan cek CSRF karena metode baca (`GET`).
 *
 * Query parameter (semua opsional):
 * - `action`: kode aksi audit (maks 64 karakter).
 * - `entityType`: tipe entitas sasaran (maks 64 karakter).
 * - `actorId`: UUID pelaku aksi (maks 64 karakter di route, divalidasi UUID di service).
 * - `dateFrom`: tanggal mulai bisnis (`YYYY-MM-DD`).
 * - `dateTo`: tanggal akhir bisnis inklusif (`YYYY-MM-DD`).
 * - `page`: nomor halaman `1..MAX_AUDIT_LOGS_PAGE` (default `1`).
 * - `limit`: jumlah baris per halaman `1..MAX_AUDIT_LOGS_LIMIT` (default `DEFAULT_AUDIT_LOGS_LIMIT`).
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ auditLogs: AuditLogListResult }` (berisi `items` dan metadata paginasi/filter).
 * - `400 Bad Request`: parameter paginasi, panjang teks, UUID `actorId`, atau rentang tanggal tidak valid.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: role bukan `owner` atau tidak memiliki izin `audit:view`.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi query string filter dan paginasi.
 * @returns `NextResponse` JSON berisi `{ auditLogs }` atau detail error terstandar.
 */
export async function GET(request: NextRequest) {
  try {
    // 1. Autentikasi dan RBAC: hanya pemilik usaha yang boleh membaca jejak audit.
    const session = await requireRole(["owner"]);
    const ctx = toTenantContext(session);
    const searchParams = request.nextUrl.searchParams;

    // 2. Normalisasi dan validasi filter teks, tanggal bisnis, serta batas paginasi.
    const action = parseOptionalFilterText(
      searchParams.get("action"),
      "action",
    );
    const entityType = parseOptionalFilterText(
      searchParams.get("entityType"),
      "entityType",
    );
    const actorId = parseOptionalFilterText(
      searchParams.get("actorId"),
      "actorId",
    );
    const dateFrom = searchParams.get("dateFrom")?.trim() || undefined;
    const dateTo = searchParams.get("dateTo")?.trim() || undefined;
    const page = parsePositiveIntParam(
      searchParams.get("page"),
      "page",
      1,
      MAX_AUDIT_LOGS_PAGE,
    );
    const limit = parsePositiveIntParam(
      searchParams.get("limit"),
      "limit",
      DEFAULT_AUDIT_LOGS_LIMIT,
      MAX_AUDIT_LOGS_LIMIT,
    );

    // 3. Delegasikan isolasi tenant, izin `audit:view`, konversi zona waktu, dan query ke service.
    const auditLogs = await listAuditLogs(ctx, {
      action,
      entityType,
      actorId,
      dateFrom,
      dateTo,
      page,
      limit,
    });

    return NextResponse.json({ auditLogs }, { status: 200 });
  } catch (error) {
    // Pemetaan terpusat agar seluruh error memakai format `{ error, code }` yang seragam.
    return handleApiError(error);
  }
}