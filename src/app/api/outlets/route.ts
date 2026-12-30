/**
 * @file src/app/api/outlets/route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `GET /api/outlets` dan
 * `POST /api/outlets`.
 *
 * Menangani pembacaan daftar cabang/outlet beserta kuota paket langganan
 * (*entitlement*) dan pembuatan outlet baru khusus pemilik usaha (`owner`).
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { createOutletSchema } from "@/lib/validators/outlet";
import {
  createOutlet,
  listOutletsWithEntitlement,
} from "@/services/outlet.service";
import { toTenantContext } from "@/services/tenant-context";

/**
 * Mengambil daftar outlet yang dapat diakses pengguna beserta ringkasan kuota paket.
 *
 * Autentikasi, RBAC, dan CSRF:
 * - Wajib login (`requireAuth`): `owner` melihat seluruh outlet aktif tenant,
 *   sedangkan `cashier` hanya melihat outlet yang ditugaskan kepadanya.
 * - Tidak memerlukan cek CSRF karena metode baca (`GET`).
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ outlets, plan, maxOutlets, activeOutletCount, canCreateOutlet }`.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `404 Not Found`: data usaha (tenant) tidak ditemukan.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @returns `NextResponse` JSON berisi daftar outlet dan metadata kuota atau error terstandar.
 */
export async function GET() {
  try {
    const session = await requireAuth();
    const ctx = toTenantContext(session);
    // Delegasikan pembacaan paralel outlet dan kuota paket ke layanan outlet.
    const result = await listOutletsWithEntitlement(ctx);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    // Pemetaan error terpusat ke status HTTP dan format JSON yang konsisten.
    return handleApiError(error);
  }
}

/**
 * Membuat outlet (cabang) baru untuk tenant aktif dengan penegakan kuota paket.
 *
 * Keamanan dan input:
 * - CSRF: wajib lolos `assertSameOriginRequest`.
 * - RBAC: wajib login sebagai `owner` (`requireRole(["owner"])`).
 * - Body JSON (`Content-Type: application/json`), divalidasi `createOutletSchema`:
 *   - `name`: string 2..160 karakter setelah trim (wajib).
 *   - `address`: teks maks 500 karakter atau `null` (opsional).
 *   - `phone`: teks maks 32 karakter atau `null` (opsional).
 *
 * Kode status dan bentuk respons:
 * - `201 Created`: `{ outlet, plan, maxOutlets, activeOutletCount, canCreateOutlet }`.
 * - `400 Bad Request`: `Content-Type` salah, JSON rusak, atau validasi Zod gagal.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin, role bukan `owner`, atau paket/kuota
 *   outlet penuh (`OUTLET_LIMIT_REACHED`).
 * - `404 Not Found`: data tenant tidak ditemukan saat mengunci baris kuota.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan body JSON.
 * @returns `NextResponse` JSON berisi outlet baru beserta sisa kuota atau error terstandar.
 */
export async function POST(request: NextRequest) {
  try {
    // Tolak mutasi lintas origin lebih dulu sebelum menyentuh sesi maupun database.
    assertSameOriginRequest(request);
    const session = await requireRole(["owner"]);
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    const input = await parseJsonBody(request, createOutletSchema);
    // Pembuatan outlet di service mengunci baris tenant (FOR UPDATE) agar kuota bebas race condition.
    const result = await createOutlet(ctx, input);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}