/**
 * @file src/app/api/categories/[id]/route.ts
 * Route Handler API Pembaruan Kategori (`PATCH /api/categories/:id`).
 *
 * File ini menggunakan segmen dinamis `[id]` pada Next.js 16 App Router.
 * Di Next.js 16, `context.params` bertipe `Promise`, sehingga wajib di-`await`
 * sebelum nilainya dibaca dan divalidasi sebagai UUID.
 *
 * Ringkasan alur keamanan dan pemrosesan:
 * - Dilindungi cek CSRF same-origin dan dibatasi hanya untuk role `owner`.
 * - Path param `id` divalidasi ketat dengan Zod UUID agar input tidak valid langsung ditolak (400).
 * - Pembaruan dilakukan parsial dan atomik dengan penguncian baris (`FOR UPDATE`) serta audit log.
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
import { updateCategorySchema } from "@/lib/validators/catalog";
import { updateCategory } from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

/** Skema Zod untuk memvalidasi path parameter `id` kategori agar wajib berformat UUID. */
const categoryIdParamSchema = z.uuid("ID kategori tidak valid");

/**
 * Memperbarui data kategori katalog milik tenant secara parsial.
 *
 * Keamanan dan input:
 * - Wajib lulus pemeriksaan CSRF same-origin dan memiliki role `owner`.
 * - Path param `id`: UUID kategori milik tenant (diambil melalui `await context.params`).
 * - Body JSON (`Content-Type: application/json`), divalidasi `updateCategorySchema`
 *   (minimal satu kolom wajib dikirim):
 *   - `name`: string 1..80 karakter setelah trim (opsional, unik case-insensitive per tenant).
 *   - `sortOrder`: integer `0..1_000_000` (opsional).
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ category: CategoryDto }`.
 * - `400 Bad Request`: `id` bukan UUID, `Content-Type` salah, JSON rusak, atau validasi Zod gagal.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin, role bukan `owner`, atau kategori bukan milik tenant.
 * - `404 Not Found`: kategori tidak ditemukan.
 * - `409 Conflict`: nama baru bentrok dengan kategori lain pada tenant yang sama.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan body JSON.
 * @param context Konteks rute dinamis Next.js 16 berisi `params` berbentuk `Promise<{ id: string }>`.
 * @returns `NextResponse` JSON berisi kategori hasil pembaruan atau detail error terstandar.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    // 1. Perlindungan CSRF: pastikan mutasi datang dari origin aplikasi yang sama.
    assertSameOriginRequest(request);
    // 2. Autentikasi dan RBAC: hanya role owner yang boleh mengubah kategori.
    const session = await requireRole(["owner"]);
    // 3. Konvensi Next.js 16: `context.params` wajib di-await sebelum membaca `id`.
    const { id } = await context.params;

    // 4. Validasi UUID pada path param agar ID cacat berhenti di HTTP 400 tanpa query DB.
    const parsedId = categoryIdParamSchema.safeParse(id);
    if (!parsedId.success) {
      throw new ValidationError("ID kategori tidak valid.");
    }

    // 5. Parsing dan validasi body JSON parsial dengan `updateCategorySchema`.
    const input = await parseJsonBody(request, updateCategorySchema);
    // 6. Siapkan konteks tenant beserta metadata audit request agar query update terisolasi per usaha.
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    // 7. Delegasikan update terkunci (`FOR UPDATE`), cek duplikat nama, dan audit log ke service.
    const category = await updateCategory(ctx, parsedId.data, input);

    // 8. Kembalikan kategori terbaru dengan status 200 OK.
    return NextResponse.json({ category }, { status: 200 });
  } catch (error) {
    // 9. Petakan error domain ke kode status dan format `{ error, code }` yang seragam.
    return handleApiError(error);
  }
}
