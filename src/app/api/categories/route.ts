/**
 * @file src/app/api/categories/route.ts
 * Route Handler API Kategori Katalog (`GET /api/categories` dan `POST /api/categories`).
 *
 * File ini memakai konvensi Next.js 16 App Router: fungsi yang diekspor
 * (`GET`, `POST`) otomatis dipetakan ke metode HTTP pada path `/api/categories`.
 *
 * Ringkasan alur keamanan dan pemrosesan:
 * - Seluruh data dibatasi ke tenant aktif melalui `TenantContext`.
 * - `GET` boleh diakses pengguna yang sudah login dengan izin `items:view` (`owner` dan `cashier`).
 * - `POST` dilindungi pemeriksaan CSRF same-origin, dibatasi hanya untuk role `owner`,
 *   divalidasi dengan Zod (`createCategorySchema`), lalu disimpan secara atomik beserta audit log
 *   di `catalog.service.ts`.
 * - Semua error diteruskan ke `handleApiError` agar respons `{ error, code }` selalu seragam.
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { createCategorySchema } from "@/lib/validators/catalog";
import { createCategory, listCategories } from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

/**
 * Mengambil seluruh kategori katalog milik tenant yang sedang login.
 *
 * Autentikasi dan RBAC:
 * - Wajib login (`requireAuth`); izin `items:view` diperiksa di lapisan service (`owner` dan `cashier`).
 * - Diurutkan berdasarkan `sortOrder` naik lalu nama kategori secara alfabetis.
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ categories: CategoryDto[] }`.
 * - `401 Unauthorized`: belum login atau sesi tidak valid (`{ error, code: "UNAUTHORIZED" }`).
 * - `403 Forbidden`: role pengguna tidak memiliki izin `items:view` (`{ error, code: "FORBIDDEN" }`).
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @returns `NextResponse` JSON berisi daftar kategori atau detail error terstandar.
 */
export async function GET() {
  try {
    // 1. Autentikasi: pastikan cookie sesi valid sebelum mengakses database.
    const session = await requireAuth();
    // 2. Bangun konteks tenant untuk isolasi data multi-tenant.
    const ctx = toTenantContext(session);
    // 3. Delegasikan pengecekan izin `items:view` dan query daftar kategori ke service.
    const categories = await listCategories(ctx);
    // 4. Kembalikan daftar kategori dengan status 200 OK.
    return NextResponse.json({ categories }, { status: 200 });
  } catch (error) {
    // 5. Petakan error domain maupun error tak terduga ke respons HTTP JSON seragam.
    return handleApiError(error);
  }
}

/**
 * Membuat kategori katalog baru pada tenant milik pengguna yang sedang login.
 *
 * Keamanan dan validasi:
 * - Memeriksa CSRF same-origin (`assertSameOriginRequest`) sebelum menyentuh sesi/DB.
 * - Hanya boleh diakses role `owner` (`requireRole(["owner"])`).
 * - Body JSON (`Content-Type: application/json`) divalidasi oleh `createCategorySchema`:
 *   - `name`: string 1..80 karakter setelah trim (wajib, unik case-insensitive per tenant).
 *   - `sortOrder`: integer `0..1_000_000` (opsional, default `0`).
 *
 * Kode status dan bentuk respons:
 * - `201 Created`: `{ category: CategoryDto }`.
 * - `400 Bad Request`: `Content-Type` salah, JSON rusak, atau validasi Zod gagal (disertai `details`).
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin atau role bukan `owner`.
 * - `409 Conflict`: nama kategori sudah terdaftar pada tenant yang sama.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan body JSON.
 * @returns `NextResponse` JSON berisi kategori yang baru dibuat atau detail error terstandar.
 */
export async function POST(request: NextRequest) {
  try {
    // 1. Perlindungan CSRF: tolak permintaan mutasi lintas origin sebelum query sesi/DB.
    assertSameOriginRequest(request);
    // 2. Autentikasi dan RBAC: pastikan pengguna login (401) dan berperan owner (403).
    const session = await requireRole(["owner"]);
    // 3. Parsing dan validasi body JSON memakai Zod (`createCategorySchema`).
    const input = await parseJsonBody(request, createCategorySchema);
    // 4. Siapkan konteks tenant beserta metadata audit request untuk isolasi data usaha.
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    // 5. Delegasikan pengecekan duplikat, insert kategori, dan audit log atomik ke service.
    const category = await createCategory(ctx, input);
    // 6. Kembalikan kategori baru dengan status 201 Created.
    return NextResponse.json({ category }, { status: 201 });
  } catch (error) {
    // 7. Pemetaan error terpusat (400/401/403/409/500) tanpa membocorkan detail internal.
    return handleApiError(error);
  }
}
