/**
 * @file src/app/api/payment-methods/[id]/route.ts
 * Route Handler Next.js 16 App Router untuk segmen dinamis
 * `PATCH /api/payment-methods/:id`.
 *
 * Memperbarui metode pembayaran milik tenant secara parsial. Parameter rute
 * `context.params` bertipe `Promise` sesuai konvensi Next.js 16 sehingga wajib
 * di-`await` dan divalidasi sebagai UUID sebelum diteruskan ke service.
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
  parseJsonBody,
  parseUuidParam,
} from "@/lib/http/api-response";
import { updatePaymentMethodSchema } from "@/lib/validators/payment-method";
import { updatePaymentMethod } from "@/services/payment-method.service";
import { toTenantContext } from "@/services/tenant-context";

/**
 * Memperbarui nama, status referensi, status aktif, atau urutan metode pembayaran.
 *
 * Keamanan dan input:
 * - CSRF: wajib lolos `assertSameOriginRequest`.
 * - RBAC: wajib login sebagai `owner` (`requireRole(["owner"])`).
 * - Path param `id`: UUID metode pembayaran (diambil melalui `await context.params`).
 * - Body JSON (`Content-Type: application/json`), divalidasi `updatePaymentMethodSchema`
 *   (minimal satu field wajib dikirim): `name`, `requiresReference`, `isActive`, `sortOrder`.
 *   Kolom `type` (`cash`/`non_cash`) tidak dapat diubah demi menjaga histori transaksi.
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ paymentMethod: PaymentMethodDto }`.
 * - `400 Bad Request`: `id` bukan UUID, body tidak valid, atau mencoba menonaktifkan
 *   satu-satunya metode pembayaran aktif yang tersisa.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin, role bukan `owner`, atau tanpa izin
 *   `payment_methods:manage`.
 * - `404 Not Found`: metode pembayaran tidak ditemukan pada tenant ini.
 * - `409 Conflict`: nama baru bentrok (case-insensitive) dengan metode lain milik tenant.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan body JSON.
 * @param context Konteks rute dinamis Next.js 16 berisi `params: Promise<{ id: string }>`.
 * @returns `NextResponse` JSON berisi `{ paymentMethod }` terbaru atau error terstandar.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    // 1. Perlindungan CSRF: tolak mutasi lintas origin sebelum query sesi/DB.
    assertSameOriginRequest(request);
    // 2. Autentikasi dan RBAC: hanya owner yang boleh mengubah konfigurasi pembayaran.
    const session = await requireRole(["owner"]);
    // 3. Konvensi Next.js 16: `await context.params`, lalu validasi format UUID `id`.
    const { id } = await context.params;
    const paymentMethodId = parseUuidParam(
      id,
      "ID metode pembayaran tidak valid.",
    );

    // 4. Parsing dan validasi body JSON parsial dengan Zod.
    const input = await parseJsonBody(request, updatePaymentMethodSchema);
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    // 5. Service mengunci seluruh metode tenant (FOR UPDATE) agar metode aktif terakhir terjaga.
    const paymentMethod = await updatePaymentMethod(ctx, paymentMethodId, input);

    return NextResponse.json({ paymentMethod }, { status: 200 });
  } catch (error) {
    // Pemetaan error terpusat ke format JSON `{ error, code }`.
    return handleApiError(error);
  }
}