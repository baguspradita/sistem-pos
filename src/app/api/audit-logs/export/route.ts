/**
 * @file src/app/api/audit-logs/export/route.ts
 * Route Handler API ekspor data log aktivitas (audit trail) untuk pembuatan PDF
 * di sisi klien (`GET /api/audit-logs/export`).
 *
 * Keamanan dan kinerja:
 * - Khusus pemilik usaha (`requireRole(["owner"])`, izin `audit:view`).
 * - Memakai `listAuditLogsForExport` yang dibatasi `MAX_EXPORT_ROWS` tanpa query
 *   `COUNT(*)` maupun 3 query `SELECT DISTINCT` dropdown filter.
 * - Mengirim respons JSON dengan `Cache-Control: no-store`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { requireRole } from "@/lib/auth/rbac";
import { MAX_EXPORT_ROWS } from "@/lib/constants/limits";
import { handleApiError } from "@/lib/http/api-response";
import {
  findTenantBusinessSettings,
  findTenantReceiptConfig,
} from "@/repositories/tenant.repository";
import { listAuditLogsForExport } from "@/services/audit.service";
import { toTenantContext } from "@/services/tenant-context";

export const dynamic = "force-dynamic";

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
 * Mengembalikan payload JSON terstruktur berisi log aktivitas terfilter agar
 * klien dapat merender dokumen PDF.
 *
 * Query parameter (semua opsional):
 * - `action`: kode aksi audit (maks 64 karakter).
 * - `entityType`: tipe entitas sasaran (maks 64 karakter).
 * - `actorId`: UUID pelaku aksi.
 * - `dateFrom` / `dateTo`: rentang tanggal bisnis inklusif (`YYYY-MM-DD`).
 *
 * @param request Objek permintaan Next.js berisi query string filter audit.
 * @returns Respons HTTP 200 JSON dengan `Cache-Control: no-store` atau error terstandar.
 */
export async function GET(request: NextRequest) {
  try {
    // 1. Autentikasi dan RBAC: hanya pemilik usaha yang boleh mengekspor log audit.
    const session = await requireRole(["owner"]);
    const ctx = toTenantContext(session);
    const searchParams = request.nextUrl.searchParams;

    // 2. Validasi filter yang selaras dengan `GET /api/audit-logs`.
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

    // 3. Ambil baris log audit hingga batas `MAX_EXPORT_ROWS` tanpa query dropdown ekstra.
    const logs = await listAuditLogsForExport(ctx, {
      action,
      entityType,
      actorId,
      dateFrom,
      dateTo,
    });

    // 4. Muat zona waktu dan nama usaha secara paralel setelah cek izin/filter selesai.
    const [tenant, tenantConfig] = await Promise.all([
      findTenantBusinessSettings(db, ctx.tenantId),
      findTenantReceiptConfig(db, ctx.tenantId),
    ]);
    if (!tenant || !tenantConfig) {
      throw new NotFoundError("Pengaturan usaha tidak ditemukan.");
    }

    return NextResponse.json(
      {
        exportedAt: new Date().toISOString(),
        timezone: tenant.timezone,
        tenantName: tenantConfig.name,
        filters: {
          action: action ?? null,
          entityType: entityType ?? null,
          actorId: actorId ?? null,
          dateFrom: dateFrom ?? null,
          dateTo: dateTo ?? null,
        },
        truncated: logs.length >= MAX_EXPORT_ROWS,
        logs,
      },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (error) {
    return handleApiError(error);
  }
}