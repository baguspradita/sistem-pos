/**
 * @file route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `GET` dan `PATCH /api/tenant/settings`.
 * Mengelola pembacaan serta pembaruan pengaturan usaha (profil, struk thermal, URL logo/QRIS,
 * toggle modul aktif, dan status onboarding) dalam cakupan tenant pengguna.
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { updateTenantSettingsSchema } from "@/lib/validators/auth";
import {
  getTenantSettings,
  updateTenantSettings,
} from "@/services/tenant.service";
import { toTenantContext } from "@/services/tenant-context";

/**
 * Mengambil pengaturan usaha aktif milik tenant pengguna saat ini.
 *
 * - Autentikasi: wajib login (`requireAuth`, dapat diakses `owner` maupun `cashier`).
 * - CSRF: tidak diperlukan untuk request baca `GET`.
 * - Respons sukses `200`: `{ settings }` (objek `TenantSettingsDto`).
 * - Error via `handleApiError`: `401` (belum login), `404` (tenant tidak ditemukan), `500`.
 *
 * @returns Respons JSON berisi objek `settings` atau error terstandar.
 */
export async function GET() {
  try {
    const session = await requireAuth();
    // Bungkus sesi menjadi `TenantContext` agar service selalu memfilter `tenantId`.
    const ctx = toTenantContext(session);
    const settings = await getTenantSettings(ctx);
    return NextResponse.json({ settings }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * Memperbarui sebagian pengaturan usaha (partial update) dengan penguncian baris tenant.
 *
 * - Autentikasi & RBAC: wajib login dan berperan `owner` (`requireRole(["owner"])`).
 * - CSRF: wajib lolos `assertSameOriginRequest` karena memodifikasi data server.
 * - Payload JSON (`updateTenantSettingsSchema`): minimal satu field opsional dari `name`,
 *   `phone`, `address`, `logoUrl`, `qrisImageUrl`, `qrisPayload`, `receiptWidth` (58|80),
 *   `receiptHeader`, `receiptFooter`, `moduleStock`, `moduleShift`, `moduleCustomer`,
 *   `moduleTax`, atau `onboardingCompleted`.
 * - Respons sukses `200`: `{ settings }` (konfigurasi terbaru setelah pembaruan).
 * - Error via `handleApiError`: `400` (payload kosong/tidak valid), `401` (belum login),
 *   `403` (lintas origin atau bukan `owner`), `404` (tenant tidak ditemukan), `500`.
 *
 * @param request Objek permintaan HTTP `NextRequest` berisi perubahan pengaturan.
 * @returns Respons JSON berisi `settings` terbaru atau detail error.
 */
export async function PATCH(request: NextRequest) {
  try {
    // Tolak mutasi lintas origin sebelum menyentuh sesi maupun database.
    assertSameOriginRequest(request);
    const session = await requireRole(["owner"]);
    const input = await parseJsonBody(request, updateTenantSettingsSchema);
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    const settings = await updateTenantSettings(ctx, input);
    return NextResponse.json({ settings }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}