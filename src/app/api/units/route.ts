/**
 * @file src/app/api/units/route.ts
 * Route Handler API Satuan Produk (`GET /api/units` dan `POST /api/units`).
 *
 * File ini menggunakan konvensi Next.js 16 App Router: fungsi `GET` dan `POST`
 * yang diekspor otomatis menangani request pada endpoint `/api/units`.
 *
 * Ringkasan alur keamanan dan pemrosesan:
 * - Seluruh operasi dibatasi pada tenant aktif via `TenantContext`.
 * - `GET` boleh diakses pengguna dengan izin `items:view` (`owner` dan `cashier`).
 * - `POST` dilindungi cek CSRF same-origin, dibatasi hanya untuk role `owner`,
 *   divalidasi dengan `createUnitSchema`, lalu disimpan secara atomik beserta audit log.
 * - Semua kegagalan dipetakan terpusat melalui `handleApiError`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { createUnitSchema } from "@/lib/validators/catalog";
import { createUnit, listUnits } from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

/**
 * Mengambil daftar seluruh satuan produk (mis. Pcs, Kg, Gelas) milik tenant aktif.
 *
 * Autentikasi dan RBAC:
 * - Wajib login (`requireAuth`); izin `items:view` diverifikasi di service (`owner` dan `cashier`).
 * - Hasil diurutkan alfabetis berdasarkan nama satuan.
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ units: UnitDto[] }`.
 * - `401 Unauthorized`: pengguna belum login atau sesi tidak valid.
 * - `403 Forbidden`: role pengguna tidak memiliki izin `items:view`.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @returns `NextResponse` JSON berisi daftar satuan atau detail error terstandar.
 */
export async function GET() {
  try {
    // 1. Autentikasi: pastikan cookie sesi pengguna valid.
    const session = await requireAuth();
    // 2. Bangun konteks tenant untuk isolasi data usaha.
    const ctx = toTenantContext(session);
    // 3. Delegasikan pengecekan izin `items:view` dan pembacaan daftar satuan ke service.
    const units = await listUnits(ctx);
    // 4. Kembalikan daftar satuan dengan status 200 OK.
    return NextResponse.json({ units }, { status: 200 });
  } catch (error) {
    // 5. Pemetaan error terpusat ke format JSON `{ error, code }`.
    return handleApiError(error);
  }
}

/**
 * Membuat satuan produk baru untuk tenant milik pengguna yang sedang login.
 *
 * Keamanan dan validasi:
 * - Wajib lulus pemeriksaan CSRF same-origin (`assertSameOriginRequest`).
 * - Khusus role `owner` (`requireRole(["owner"])`).
 * - Body JSON (`Content-Type: application/json`), divalidasi `createUnitSchema`:
 *   - `name`: string 1..50 karakter setelah trim (wajib, unik case-insensitive per tenant).
 *   - `symbol`: string 1..16 karakter setelah trim (wajib).
 *   - `allowDecimal`: boolean untuk menandai izin kuantitas pecahan (wajib).
 *
 * Kode status dan bentuk respons:
 * - `201 Created`: `{ unit: UnitDto }`.
 * - `400 Bad Request`: `Content-Type` salah, JSON rusak, atau validasi Zod gagal (disertai `details`).
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin atau role bukan `owner`.
 * - `409 Conflict`: nama satuan sudah terdaftar pada tenant yang sama.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan body JSON.
 * @returns `NextResponse` JSON berisi satuan yang baru dibuat atau detail error terstandar.
 */
export async function POST(request: NextRequest) {
  try {
    // 1. Perlindungan CSRF: tolak mutasi lintas origin sebelum menyentuh sesi/DB.
    assertSameOriginRequest(request);
    // 2. Autentikasi dan RBAC: pastikan pengguna login (401) dan memiliki role owner (403).
    const session = await requireRole(["owner"]);
    // 3. Parsing dan validasi body JSON memakai Zod (`createUnitSchema`).
    const input = await parseJsonBody(request, createUnitSchema);
    // 4. Siapkan konteks tenant beserta metadata audit request untuk isolasi data per usaha.
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    // 5. Delegasikan cek duplikat nama, insert satuan, dan pencatatan audit log ke service.
    const unit = await createUnit(ctx, input);
    // 6. Kembalikan satuan baru dengan status 201 Created.
    return NextResponse.json({ unit }, { status: 201 });
  } catch (error) {
    // 7. Petakan error domain (400/401/403/409/500) melalui helper terpusat.
    return handleApiError(error);
  }
}
