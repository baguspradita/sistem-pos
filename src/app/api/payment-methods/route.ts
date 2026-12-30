/**
 * @file src/app/api/payment-methods/route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `GET /api/payment-methods`
 * dan `POST /api/payment-methods`.
 *
 * Melayani pembacaan daftar metode pembayaran (untuk layar kasir maupun halaman
 * pengaturan) serta penambahan metode pembayaran baru oleh pemilik usaha (`owner`).
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
  parseBooleanQueryParam,
  parseJsonBody,
} from "@/lib/http/api-response";
import { createPaymentMethodSchema } from "@/lib/validators/payment-method";
import {
  createPaymentMethod,
  listPaymentMethods,
} from "@/services/payment-method.service";
import { toTenantContext } from "@/services/tenant-context";

/**
 * Mengambil daftar metode pembayaran milik tenant aktif.
 *
 * Autentikasi, RBAC, dan CSRF:
 * - Wajib login (`requireAuth`). Service memverifikasi izin `pos:operate` atau
 *   `payment_methods:manage` sehingga kasir tetap bisa memuat opsi checkout.
 * - Tidak memerlukan cek CSRF karena metode baca (`GET`).
 *
 * Query parameter (opsional):
 * - `includeInactive`: `"true" | "false"` (default `false`, hanya metode aktif).
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ paymentMethods: PaymentMethodDto[] }` (urut `sortOrder`, lalu `name`).
 * - `400 Bad Request`: nilai `includeInactive` bukan `"true"` atau `"false"`.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: role tidak memiliki izin melihat metode pembayaran.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi query parameter `includeInactive`.
 * @returns `NextResponse` JSON berisi `{ paymentMethods }` atau error terstandar.
 */
export async function GET(request: NextRequest) {
  try {
    const session = await requireAuth();
    const ctx = toTenantContext(session);
    // Parsing ketat agar nilai boolean salah ketik langsung ditolak dengan HTTP 400.
    const includeInactive = parseBooleanQueryParam(
      request.nextUrl.searchParams.get("includeInactive"),
      "includeInactive",
    );

    const paymentMethods = await listPaymentMethods(ctx, { includeInactive });
    return NextResponse.json({ paymentMethods }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * Menambahkan metode pembayaran baru dalam status aktif untuk tenant pemilik.
 *
 * Keamanan dan input:
 * - CSRF: wajib lolos `assertSameOriginRequest`.
 * - RBAC: wajib login sebagai `owner` (`requireRole(["owner"])`).
 * - Body JSON (`Content-Type: application/json`), divalidasi `createPaymentMethodSchema`:
 *   - `name`: string 1..60 karakter setelah trim (wajib, unik case-insensitive per tenant).
 *   - `type`: `"cash" | "non_cash"` (wajib).
 *   - `requiresReference`: boolean (opsional, default `false`).
 *   - `sortOrder`: bilangan bulat `0..1_000_000` (opsional, default `0`).
 *
 * Kode status dan bentuk respons:
 * - `201 Created`: `{ paymentMethod: PaymentMethodDto }`.
 * - `400 Bad Request`: `Content-Type` salah, JSON rusak, atau validasi Zod gagal.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin atau role bukan `owner`.
 * - `409 Conflict`: nama metode pembayaran sudah terdaftar pada tenant yang sama.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan body JSON.
 * @returns `NextResponse` JSON berisi `{ paymentMethod }` yang baru dibuat atau error terstandar.
 */
export async function POST(request: NextRequest) {
  try {
    // Tolak permintaan lintas origin lebih awal sebelum query sesi maupun DB.
    assertSameOriginRequest(request);
    const session = await requireRole(["owner"]);
    const input = await parseJsonBody(request, createPaymentMethodSchema);
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    // Delegasikan pengecekan nama unik, insert transaksional, dan audit log ke service.
    const paymentMethod = await createPaymentMethod(ctx, input);

    return NextResponse.json({ paymentMethod }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}