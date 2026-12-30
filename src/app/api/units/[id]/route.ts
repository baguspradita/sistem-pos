/**
 * @file src/app/api/units/[id]/route.ts
 * Route Handler API Pembaruan Satuan (`PATCH /api/units/:id`).
 *
 * File ini menggunakan segmen dinamis `[id]` pada Next.js 16 App Router.
 * Di Next.js 16, `context.params` berbentuk `Promise` sehingga wajib di-`await`
 * sebelum nilainya divalidasi sebagai UUID.
 *
 * Ringkasan alur keamanan dan pemrosesan:
 * - Dilindungi cek CSRF same-origin dan khusus role `owner`.
 * - Path param `id` divalidasi dengan Zod UUID agar input tidak sah ditolak cepat (400).
 * - Pembaruan berjalan atomik dengan lock baris (`FOR UPDATE`) serta audit log di `catalog.service.ts`.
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
import { updateUnitSchema } from "@/lib/validators/catalog";
import { updateUnit } from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

/** Skema Zod untuk memvalidasi path parameter `id` satuan agar wajib berformat UUID. */
const unitIdParamSchema = z.uuid("ID satuan tidak valid");

/**
 * Memperbarui data satuan produk milik tenant secara parsial.
 *
 * Keamanan dan input:
 * - Wajib lulus pemeriksaan CSRF same-origin dan memiliki role `owner`.
 * - Path param `id`: UUID satuan milik tenant (diambil melalui `await context.params`).
 * - Body JSON (`Content-Type: application/json`), divalidasi `updateUnitSchema`
 *   (minimal satu kolom wajib dikirim):
 *   - `name`: string 1..50 karakter setelah trim (opsional, unik case-insensitive per tenant).
 *   - `symbol`: string 1..16 karakter setelah trim (opsional).
 *   - `allowDecimal`: boolean untuk status dukungan desimal (opsional).
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ unit: UnitDto }`.
 * - `400 Bad Request`: `id` bukan UUID, `Content-Type` salah, JSON rusak, atau validasi Zod gagal.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin, role bukan `owner`, atau satuan bukan milik tenant.
 * - `404 Not Found`: satuan tidak ditemukan.
 * - `409 Conflict`: nama baru bentrok dengan satuan lain dalam tenant yang sama.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan body JSON.
 * @param context Konteks rute dinamis Next.js 16 berisi `params` berbentuk `Promise<{ id: string }>`.
 * @returns `NextResponse` JSON berisi satuan hasil pembaruan atau detail error terstandar.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    // 1. Perlindungan CSRF: tolak permintaan mutasi dari origin luar.
    assertSameOriginRequest(request);
    // 2. Autentikasi dan RBAC: hanya role owner yang boleh memperbarui satuan.
    const session = await requireRole(["owner"]);
    // 3. Konvensi Next.js 16: `context.params` wajib di-await sebelum membaca `id`.
    const { id } = await context.params;

    // 4. Validasi format UUID path param sebelum parsing body atau query database.
    const parsedId = unitIdParamSchema.safeParse(id);
    if (!parsedId.success) {
      throw new ValidationError("ID satuan tidak valid.");
    }

    // 5. Parsing dan validasi body JSON parsial memakai `updateUnitSchema`.
    const input = await parseJsonBody(request, updateUnitSchema);
    // 6. Siapkan konteks tenant beserta metadata audit request untuk isolasi pembaruan per usaha.
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    // 7. Delegasikan update terkunci (`FOR UPDATE`), cek duplikat nama, dan audit log ke service.
    const unit = await updateUnit(ctx, parsedId.data, input);

    // 8. Kembalikan data satuan terbaru dengan status 200 OK.
    return NextResponse.json({ unit }, { status: 200 });
  } catch (error) {
    // 9. Petakan error domain ke kode status dan payload JSON terstandar.
    return handleApiError(error);
  }
}
