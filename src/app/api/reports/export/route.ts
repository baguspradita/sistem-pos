/**
 * @file src/app/api/reports/export/route.ts
 * Route Handler API ekspor data laporan bisnis untuk pembuatan PDF di sisi klien
 * (`GET /api/reports/export`).
 *
 * Keamanan dan konsistensi data:
 * - Khusus pemilik usaha (`requireRole(["owner"])`, izin `reports:view`).
 * - Memakai `getBusinessReport` dengan `recordViewEvent: false` agar unduhan PDF
 *   tidak mencemari metrik kunjungan halaman laporan (`report_viewed`).
 * - Mengirim respons JSON dengan `Cache-Control: no-store`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { NotFoundError } from "@/lib/auth/errors";
import { requireRole } from "@/lib/auth/rbac";
import {
  handleApiError,
  parseOptionalUuidQueryParam,
} from "@/lib/http/api-response";
import { findTenantReceiptConfig } from "@/repositories/tenant.repository";
import {
  assertValidReportType,
  getBusinessReport,
} from "@/services/report.service";
import { toTenantContext } from "@/services/tenant-context";

export const dynamic = "force-dynamic";

/**
 * Mengembalikan payload JSON terstruktur berisi laporan bisnis terfilter agar
 * klien dapat merender dokumen PDF.
 *
 * Query parameter (semua opsional):
 * - `outletId`: UUID outlet target; kosong berarti seluruh outlet dalam cakupan.
 * - `dateFrom` / `dateTo`: tanggal bisnis (`YYYY-MM-DD`, default hari ini di zona waktu tenant).
 * - `reportType`: `"summary" | "items" | "categories" | "shifts"` (default `"summary"`).
 *
 * @param request Objek permintaan Next.js berisi query string filter laporan.
 * @returns Respons HTTP 200 JSON dengan `Cache-Control: no-store` atau error terstandar.
 */
export async function GET(request: NextRequest) {
  try {
    // 1. Autentikasi dan RBAC: laporan bisnis hanya boleh diekspor oleh owner.
    const session = await requireRole(["owner"]);
    const ctx = toTenantContext(session);
    const searchParams = request.nextUrl.searchParams;

    // 2. Validasi UUID outlet dan whitelist `reportType`.
    const outletId = parseOptionalUuidQueryParam(
      searchParams.get("outletId"),
      "ID outlet tidak valid.",
    );
    const dateFrom = searchParams.get("dateFrom")?.trim() || undefined;
    const dateTo = searchParams.get("dateTo")?.trim() || undefined;
    const reportType =
      assertValidReportType(searchParams.get("reportType") ?? undefined) ??
      "summary";

    // 3. Ambil data agregasi tanpa mencatat event `report_viewed` (khusus tampilan UI).
    const report = await getBusinessReport(ctx, {
      dateFrom,
      dateTo,
      outletId,
      reportType,
      recordViewEvent: false,
    });

    const tenantConfig = await findTenantReceiptConfig(db, ctx.tenantId);
    if (!tenantConfig) {
      throw new NotFoundError("Pengaturan usaha tidak ditemukan.");
    }

    return NextResponse.json(
      {
        exportedAt: new Date().toISOString(),
        tenantName: tenantConfig.name,
        report,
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