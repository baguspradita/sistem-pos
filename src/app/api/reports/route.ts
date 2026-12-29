/**
 * @file src/app/api/reports/route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `GET /api/reports`.
 *
 * Menyediakan data laporan bisnis (ringkasan omzet, tren harian, item,
 * kategori, metode pembayaran, dan shift) khusus pemilik usaha (`owner`).
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import {
  handleApiError,
  parseOptionalUuidQueryParam,
} from "@/lib/http/api-response";
import {
  assertValidReportType,
  getBusinessReport,
} from "@/services/report.service";
import { toTenantContext } from "@/services/tenant-context";

/**
 * Mengambil laporan bisnis berdasarkan rentang tanggal bisnis, outlet, dan jenis laporan.
 *
 * Autentikasi, RBAC, dan CSRF:
 * - Wajib login sebagai `owner` (`requireRole(["owner"])`; service juga memverifikasi
 *   izin `reports:view`).
 * - Tidak memerlukan cek CSRF karena metode baca (`GET`).
 *
 * Query parameter (semua opsional):
 * - `outletId`: UUID outlet milik tenant; kosong berarti seluruh outlet dalam cakupan pengguna.
 * - `dateFrom`: tanggal mulai bisnis (`YYYY-MM-DD`, default hari ini zona waktu tenant).
 * - `dateTo`: tanggal akhir bisnis (`YYYY-MM-DD`, default hari ini zona waktu tenant).
 * - `reportType`: `"summary" | "items" | "categories" | "shifts"`.
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ report }` berisi hasil agregasi laporan dari `getBusinessReport`.
 * - `400 Bad Request`: `outletId` bukan UUID valid, `reportType` di luar whitelist,
 *   atau rentang tanggal tidak valid.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: role bukan `owner`, tidak memiliki izin `reports:view`, atau outlet
 *   bukan milik tenant/di luar cakupan.
 * - `404 Not Found`: data tenant atau outlet tidak ditemukan.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi query string filter laporan.
 * @returns `NextResponse` JSON berisi `{ report }` atau detail error terstandar.
 */
export async function GET(request: NextRequest) {
  try {
    // 1. Autentikasi dan RBAC: laporan bisnis hanya boleh dibaca oleh owner.
    const session = await requireRole(["owner"]);
    const ctx = toTenantContext(session);
    const searchParams = request.nextUrl.searchParams;

    // 2. Validasi UUID outlet opsional serta whitelist jenis laporan.
    const outletId = parseOptionalUuidQueryParam(
      searchParams.get("outletId"),
      "ID outlet tidak valid.",
    );
    const dateFrom = searchParams.get("dateFrom")?.trim() || undefined;
    const dateTo = searchParams.get("dateTo")?.trim() || undefined;
    const reportType = assertValidReportType(
      searchParams.get("reportType") ?? undefined,
    );

    // 3. Delegasikan konversi zona waktu bisnis ke UTC dan query agregasi paralel ke service.
    const report = await getBusinessReport(ctx, {
      dateFrom,
      dateTo,
      outletId,
      reportType,
    });

    return NextResponse.json({ report }, { status: 200 });
  } catch (error) {
    // Pemetaan error terpusat ke format JSON `{ error, code }`.
    return handleApiError(error);
  }
}