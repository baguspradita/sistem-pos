/**
 * @file src/app/api/sales/[id]/void/route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `POST /api/sales/:id/void`.
 *
 * Menangani pembatalan transaksi penjualan (*void*) oleh pemilik usaha (`owner`)
 * beserta pengembalian stok atomik melalui ledger kompensasi `void_return`.
 * Parameter dinamis `context.params` bertipe `Promise` sehingga selalu di-`await`
 * dan divalidasi sebagai UUID sebelum diteruskan ke `void.service.ts`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ValidationError } from "@/lib/auth/errors";
import { requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { voidSaleSchema } from "@/lib/validators/sale";
import { toTenantContext } from "@/services/tenant-context";
import { voidSale } from "@/services/void.service";

/** Skema Zod untuk memastikan path parameter `id` transaksi berformat UUID valid. */
const saleIdParamSchema = z.uuid("ID transaksi tidak valid");

/**
 * Memvalidasi path parameter `id` transaksi penjualan menjadi UUID yang sah.
 *
 * @param rawId Nilai mentah `id` hasil `await context.params`.
 * @returns String UUID transaksi yang lolos validasi Zod.
 * @throws {ValidationError} Jika `rawId` bukan UUID yang valid (HTTP 400).
 */
function parseSaleId(rawId: string): string {
  const parsedId = saleIdParamSchema.safeParse(rawId);
  if (!parsedId.success) {
    throw new ValidationError("ID transaksi tidak valid.");
  }
  return parsedId.data;
}

/**
 * Membatalkan transaksi penjualan berstatus `completed` dan memulihkan stok item terkait.
 *
 * Keamanan dan input:
 * - CSRF: wajib lolos `assertSameOriginRequest`.
 * - RBAC: wajib login sebagai `owner` (`requireRole(["owner"])`; izin `sales:void`).
 * - Path param `id`: UUID transaksi (diambil melalui `await context.params`).
 * - Body JSON (`Content-Type: application/json`), divalidasi `voidSaleSchema`:
 *   - `reason`: alasan pembatalan 3..500 karakter setelah trim (wajib).
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ sale: VoidSaleResultDto }` (berisi `status: "voided"`, `voidReason`,
 *   `voidedBy`, `voidedAt`, dan `restoredItemsCount`).
 * - `400 Bad Request`: `id` bukan UUID, `Content-Type` salah, JSON rusak, atau alasan tidak valid.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin, role bukan `owner`, atau tanpa izin `sales:void`.
 * - `404 Not Found`: transaksi tidak ditemukan pada tenant ini.
 * - `409 Conflict`: transaksi sudah dibatalkan sebelumnya (anti double-void) atau
 *   data stok outlet gagal dipulihkan.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan body alasan void.
 * @param context Konteks rute dinamis Next.js 16 berisi `params: Promise<{ id: string }>`.
 * @returns `NextResponse` JSON berisi `{ sale }` berstatus `voided` atau error terstandar.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    // 1. Perlindungan CSRF: tolak mutasi lintas origin lebih dulu.
    assertSameOriginRequest(request);
    // 2. Autentikasi dan RBAC: pembatalan transaksi hanya boleh dilakukan owner.
    const session = await requireRole(["owner"]);
    // 3. Konvensi Next.js 16: `await context.params` lalu validasi UUID transaksi.
    const { id } = await context.params;
    const saleId = parseSaleId(id);
    // 4. Validasi alasan pembatalan memakai Zod (`voidSaleSchema`).
    const input = await parseJsonBody(request, voidSaleSchema);
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    // 5. Delegasikan penguncian transaksi, guard anti double-void, dan return stok ke service.
    const sale = await voidSale(ctx, saleId, input);

    return NextResponse.json({ sale }, { status: 200 });
  } catch (error) {
    // Pemetaan error terpusat (400/401/403/404/409/500) tanpa membocorkan detail internal.
    return handleApiError(error);
  }
}
