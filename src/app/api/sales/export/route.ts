/**
 * @file src/app/api/sales/export/route.ts
 * Route Handler API ekspor data riwayat transaksi penjualan untuk pembuatan PDF
 * di sisi klien (`GET /api/sales/export`).
 *
 * Keamanan dan konsistensi data:
 * - Wajib login (`requireAuth`) dan memiliki izin `sales:read` (`owner` dan `cashier`).
 * - Memakai filter outlet, status, dan rentang tanggal yang identik dengan `GET /api/sales`.
 * - Dibatasi `MAX_EXPORT_ROWS` dan mengirim `Cache-Control: no-store`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { SALE_STATUSES, type SaleStatus } from "@/db/schema.mysql";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { requireAuth } from "@/lib/auth/rbac";
import { MAX_EXPORT_ROWS } from "@/lib/constants/limits";
import {
  handleApiError,
  parseOptionalUuidQueryParam,
} from "@/lib/http/api-response";
import {
  findTenantBusinessSettings,
  findTenantReceiptConfig,
} from "@/repositories/tenant.repository";
import { listUserOutlets } from "@/services/outlet-context";
import { listSalesForExport } from "@/services/sale.service";
import { toTenantContext } from "@/services/tenant-context";

export const dynamic = "force-dynamic";

/** Skema Zod untuk memvalidasi query parameter `status` sesuai daftar `SALE_STATUSES`. */
const saleStatusQuerySchema = z.enum(SALE_STATUSES, {
  error: "Status transaksi tidak valid",
});

/**
 * Mengurai query parameter opsional `status` transaksi (`completed` atau `voided`).
 *
 * @param raw Nilai mentah dari `URLSearchParams.get("status")`.
 * @returns Status transaksi valid, atau `undefined` jika tidak dikirim atau kosong.
 * @throws {ValidationError} Jika nilai bukan `completed` maupun `voided` (HTTP 400).
 */
function parseOptionalStatus(raw: string | null): SaleStatus | undefined {
  if (raw === null || raw.trim() === "") {
    return undefined;
  }
  const parsed = saleStatusQuerySchema.safeParse(raw.trim());
  if (!parsed.success) {
    throw new ValidationError("Status transaksi harus completed atau voided.");
  }
  return parsed.data;
}

/**
 * Mengembalikan payload JSON terstruktur berisi riwayat transaksi penjualan
 * terfilter agar klien dapat merender dokumen PDF.
 *
 * Query parameter (semua opsional):
 * - `outletId`: UUID outlet target (default outlet aktif bila tunggal).
 * - `status`: `"completed" | "voided"`.
 * - `dateFrom` / `dateTo`: tanggal `YYYY-MM-DD` (zona waktu tenant) atau ISO 8601.
 *
 * @param request Objek permintaan Next.js berisi query string filter ekspor.
 * @returns Respons HTTP 200 JSON dengan `Cache-Control: no-store` atau error terstandar.
 */
export async function GET(request: NextRequest) {
  try {
    // 1. Autentikasi: pastikan pengguna login sebelum mengekspor riwayat transaksi.
    const session = await requireAuth();
    const ctx = toTenantContext(session);
    const searchParams = request.nextUrl.searchParams;

    // 2. Validasi query filter yang sama persis dengan `GET /api/sales`.
    const outletId = parseOptionalUuidQueryParam(
      searchParams.get("outletId"),
      "ID outlet tidak valid.",
    );
    const status = parseOptionalStatus(searchParams.get("status"));
    const dateFrom = searchParams.get("dateFrom")?.trim() || undefined;
    const dateTo = searchParams.get("dateTo")?.trim() || undefined;

    // 3. Jalankan service ekspor terlebih dahulu agar cek izin `sales:read` dan outlet tuntas.
    const result = await listSalesForExport(ctx, {
      outletId,
      status,
      dateFrom,
      dateTo,
    });

    // 4. Muat zona waktu, nama usaha, dan daftar outlet secara paralel (tanpa N+1).
    const [tenant, tenantConfig, outlets] = await Promise.all([
      findTenantBusinessSettings(db, ctx.tenantId),
      findTenantReceiptConfig(db, ctx.tenantId),
      listUserOutlets(ctx),
    ]);

    if (!tenant || !tenantConfig) {
      throw new NotFoundError("Pengaturan usaha tidak ditemukan.");
    }

    const outletName =
      outlets.find((outlet) => outlet.id === result.outletId)?.name ??
      result.outletId;

    return NextResponse.json(
      {
        exportedAt: new Date().toISOString(),
        timezone: tenant.timezone,
        tenantName: tenantConfig.name,
        outletName,
        filters: {
          status: status ?? null,
          dateFrom: dateFrom ?? null,
          dateTo: dateTo ?? null,
        },
        truncated: result.sales.length >= MAX_EXPORT_ROWS,
        sales: result.sales,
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