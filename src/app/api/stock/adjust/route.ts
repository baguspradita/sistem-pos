/**
 * @file src/app/api/stock/adjust/route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `POST /api/stock/adjust`.
 *
 * Menangani pencatatan barang masuk (`purchase_in`) dan penyesuaian stok manual
 * (`adjustment`) oleh pemilik usaha (`owner`) secara transaksional melalui `stock.service.ts`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { adjustStockSchema } from "@/lib/validators/stock";
import { adjustStock } from "@/services/stock.service";
import { toTenantContext } from "@/services/tenant-context";

/**
 * Mencatat mutasi stok manual (barang masuk atau penyesuaian/opname) pada satu outlet.
 *
 * Keamanan dan input:
 * - CSRF: wajib lolos `assertSameOriginRequest`.
 * - RBAC: wajib login sebagai `owner` (`requireRole(["owner"])`; izin `stock:manage`).
 * - Body JSON (`Content-Type: application/json`), divalidasi `adjustStockSchema`:
 *   - `outletId`: UUID outlet tujuan (opsional; kosong = outlet aktif dari sesi).
 *   - `itemId`: UUID item bertipe `barang` dengan `trackStock = true` (wajib).
 *   - `type`: `"purchase_in"` (delta wajib `> 0`) atau `"adjustment"` (delta tidak boleh `0`).
 *   - `quantityDelta`: string angka desimal bertanda maks 3 angka desimal (wajib).
 *   - `reason`: alasan mutasi 3..255 karakter setelah trim (wajib).
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ adjustment: StockAdjustmentResultDto }`.
 * - `400 Bad Request`: `Content-Type` salah, JSON rusak, format/tanda delta salah,
 *   item bukan barang terlacak stok, atau kuantitas desimal pada satuan bulat.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin, role bukan `owner`, atau tanpa izin `stock:manage`.
 * - `404 Not Found`: item atau outlet tidak ditemukan pada tenant ini.
 * - `409 Conflict`: mutasi akan membuat saldo stok negatif atau gagal memperbarui baris stok.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan body JSON.
 * @returns `NextResponse` JSON berisi `{ adjustment }` atau detail error terstandar.
 */
export async function POST(request: NextRequest) {
  try {
    // 1. Perlindungan CSRF: tolak mutasi lintas origin sebelum menyentuh sesi/DB.
    assertSameOriginRequest(request);
    // 2. Autentikasi dan RBAC: penyesuaian stok manual khusus role owner.
    const session = await requireRole(["owner"]);
    // 3. Parsing dan validasi body JSON memakai Zod (`adjustStockSchema`).
    const input = await parseJsonBody(request, adjustStockSchema);
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    // 4. Delegasikan lock `items -> stock_levels`, anti stok negatif, ledger, dan audit ke service.
    const adjustment = await adjustStock(ctx, input);

    return NextResponse.json({ adjustment }, { status: 200 });
  } catch (error) {
    // Pemetaan error terpusat (400/401/403/404/409/500) tanpa membocorkan detail internal.
    return handleApiError(error);
  }
}