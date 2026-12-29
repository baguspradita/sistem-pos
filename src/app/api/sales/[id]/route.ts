/**
 * @file src/app/api/sales/[id]/route.ts
 * Route Handler API Detail Transaksi Penjualan (`GET /api/sales/:id`).
 *
 * File ini menggunakan segmen dinamis `[id]` pada Next.js 16 App Router.
 * Parameter rute `context.params` berbentuk `Promise` sehingga wajib di-`await`
 * lalu divalidasi sebagai UUID memakai `parseUuidParam`.
 *
 * Ringkasan alur keamanan dan data:
 * - Wajib login (`requireAuth`); izin `sales:read` (`owner` dan `cashier`) diperiksa di service.
 * - Mengembalikan snapshot historis item, pembayaran, serta pengaturan struk tenant
 *   sehingga tampilan detail dan cetak ulang struk tetap akurat walau katalog berubah.
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { handleApiError, parseUuidParam } from "@/lib/http/api-response";
import { getSaleDetail } from "@/services/sale.service";
import { toTenantContext } from "@/services/tenant-context";

/**
 * Mengambil detail lengkap satu transaksi penjualan beserta snapshot item, pembayaran,
 * dan konfigurasi struk usaha.
 *
 * Autentikasi dan input:
 * - Wajib login (`requireAuth`); izin `sales:read` diperiksa di `sale.service.ts`.
 * - Path param `id`: UUID transaksi milik tenant (diambil melalui `await context.params`).
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ sale, items, payments, tenant }` (`SaleDetailResultDto`).
 * - `400 Bad Request`: `id` bukan UUID valid.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: tidak memiliki izin `sales:read`.
 * - `404 Not Found`: transaksi atau pengaturan usaha tidak ditemukan pada tenant ini.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param _request Objek permintaan Next.js (tidak dipakai karena input hanya path param `id`).
 * @param context Konteks rute dinamis Next.js 16 berisi `params` berbentuk `Promise<{ id: string }>`.
 * @returns `NextResponse` JSON berisi detail transaksi lengkap atau detail error terstandar.
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    // 1. Autentikasi: pastikan cookie sesi pengguna valid.
    const session = await requireAuth();
    // 2. Konvensi Next.js 16: await `context.params` lalu validasi UUID transaksi.
    const { id } = await context.params;
    const saleId = parseUuidParam(id, "ID transaksi tidak valid.");

    // 3. Bangun konteks tenant untuk isolasi data usaha.
    const ctx = toTenantContext(session);
    // 4. Delegasikan cek izin `sales:read` dan pengambilan detail snapshot ke service.
    const detail = await getSaleDetail(ctx, saleId);

    // 5. Kembalikan detail transaksi lengkap dengan status 200 OK.
    return NextResponse.json(detail, { status: 200 });
  } catch (error) {
    // 6. Pemetaan error terpusat ke status HTTP dan format JSON terstandar.
    return handleApiError(error);
  }
}