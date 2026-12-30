/**
 * @file src/app/api/items/[id]/route.ts
 * Route Handler API Detail dan Pembaruan Item Katalog
 * (`GET /api/items/:id` dan `PATCH /api/items/:id`).
 *
 * File ini menggunakan segmen dinamis `[id]` pada Next.js 16 App Router.
 * Parameter rute `context.params` bertipe `Promise` sehingga selalu di-`await`
 * lalu divalidasi sebagai UUID sebelum diteruskan ke lapisan service.
 *
 * Ringkasan alur keamanan dan pemrosesan:
 * - `GET` dapat diakses role berizin `items:view` (`owner` dan `cashier`) untuk membaca
 *   detail item lengkap beserta riwayat perubahan harga.
 * - `PATCH` dilindungi cek CSRF same-origin, dibatasi hanya untuk role `owner`,
 *   mendukung pembaruan parsial (termasuk `autoGenerateSku`), mencatat riwayat harga
 *   bila harga berubah, serta menulis audit log.
 * - Seluruh error dipetakan seragam oleh `handleApiError`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ValidationError } from "@/lib/auth/errors";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { updateItemSchema } from "@/lib/validators/catalog";
import { getItemDetail, updateItem } from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

/** Skema Zod untuk memastikan path parameter `id` item berformat UUID yang valid. */
const itemIdParamSchema = z.uuid("ID item tidak valid");

/**
 * Memvalidasi path parameter `id` item menjadi string UUID yang sah.
 *
 * @param rawId Nilai mentah `id` dari `await context.params`.
 * @returns String UUID item yang sudah lolos validasi Zod.
 * @throws {ValidationError} Jika `rawId` bukan UUID yang valid (HTTP 400).
 */
function parseItemId(rawId: string): string {
  const parsedId = itemIdParamSchema.safeParse(rawId);
  if (!parsedId.success) {
    throw new ValidationError("ID item tidak valid.");
  }
  return parsedId.data;
}

/**
 * Mengambil detail lengkap satu item katalog beserta satuan, kategori, total stok,
 * dan riwayat perubahan harganya.
 *
 * Autentikasi dan RBAC:
 * - Wajib login (`requireAuth`); izin `items:view` diverifikasi di service (`owner` dan `cashier`).
 * - Path param `id`: UUID item milik tenant (diambil melalui `await context.params`).
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ item: ItemDetailDto }` (mencakup `unit`, `category`, dan `priceHistory`).
 * - `400 Bad Request`: `id` bukan UUID yang valid.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: tidak memiliki izin `items:view` atau item bukan milik tenant.
 * - `404 Not Found`: item tidak ditemukan pada tenant ini.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param _request Objek permintaan Next.js (tidak dipakai karena seluruh input berasal dari URL).
 * @param context Konteks rute dinamis Next.js 16 berisi `params` berbentuk `Promise<{ id: string }>`.
 * @returns `NextResponse` JSON berisi detail item atau detail error terstandar.
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    // 1. Autentikasi: pastikan pengguna memiliki sesi login aktif.
    const session = await requireAuth();
    // 2. Konvensi Next.js 16: `context.params` wajib di-await sebelum membaca `id`.
    const { id } = await context.params;
    // 3. Validasi format UUID path param agar ID salah langsung ditolak dengan HTTP 400.
    const itemId = parseItemId(id);
    // 4. Bangun konteks tenant untuk isolasi data usaha.
    const ctx = toTenantContext(session);
    // 5. Delegasikan cek izin `items:view` dan query detail + riwayat harga ke service.
    const item = await getItemDetail(ctx, itemId);

    // 6. Kembalikan detail item dengan status 200 OK.
    return NextResponse.json({ item }, { status: 200 });
  } catch (error) {
    // 7. Pemetaan error terpusat ke format JSON `{ error, code }`.
    return handleApiError(error);
  }
}

/**
 * Memperbarui data item katalog secara parsial untuk tenant aktif.
 *
 * Keamanan dan input:
 * - Wajib lulus pemeriksaan CSRF same-origin dan memiliki role `owner`.
 * - Path param `id`: UUID item milik tenant (diambil melalui `await context.params`).
 * - Body JSON (`Content-Type: application/json`), divalidasi `updateItemSchema`
 *   (minimal satu kolom wajib dikirim): `type`, `name`, `sku`, `barcode`, `imageUrl`,
 *   `categoryId`, `unitId`, `price`, `trackStock`, `isFavorite`, `isActive`, `autoGenerateSku`.
 * - Di service: `jasa` selalu memaksa `trackStock = false`, perubahan harga menambah baris
 *   `price_history`, dan `autoGenerateSku: true` mengunci `tenants -> items` agar bebas deadlock.
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ item: ItemSummaryDto }`.
 * - `400 Bad Request`: `id` bukan UUID, `Content-Type` salah, JSON rusak, validasi Zod gagal,
 *   URL foto tidak aman, atau `unitId`/`categoryId` bukan milik tenant.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin, role bukan `owner`, atau item bukan milik tenant.
 * - `404 Not Found`: item tidak ditemukan.
 * - `409 Conflict`: SKU atau barcode baru sudah digunakan item lain dalam tenant yang sama.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan body JSON.
 * @param context Konteks rute dinamis Next.js 16 berisi `params` berbentuk `Promise<{ id: string }>`.
 * @returns `NextResponse` JSON berisi ringkasan item terbaru atau detail error terstandar.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    // 1. Perlindungan CSRF: tolak mutasi lintas origin sebelum query sesi/DB.
    assertSameOriginRequest(request);
    // 2. Autentikasi dan RBAC: hanya role owner yang berhak mengubah item katalog.
    const session = await requireRole(["owner"]);
    // 3. Konvensi Next.js 16: await `context.params` lalu validasi UUID item.
    const { id } = await context.params;
    const itemId = parseItemId(id);
    // 4. Parsing dan validasi body JSON parsial dengan Zod (`updateItemSchema`).
    const input = await parseJsonBody(request, updateItemSchema);
    // 5. Bangun konteks tenant beserta metadata audit request agar pembaruan dan pengecekan FK terisolasi per usaha.
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    // 6. Delegasikan update transaksional (auto-SKU opsional, riwayat harga, audit log) ke service.
    const item = await updateItem(ctx, itemId, input);

    // 7. Kembalikan ringkasan item hasil pembaruan dengan status 200 OK.
    return NextResponse.json({ item }, { status: 200 });
  } catch (error) {
    // 8. Pemetaan error terpusat ke status HTTP dan format respons yang konsisten.
    return handleApiError(error);
  }
}
