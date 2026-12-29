/**
 * @file src/app/api/items/next-sku/route.ts
 * Route Handler API Pratinjau SKU Otomatis (`GET /api/items/next-sku`).
 *
 * File ini menggunakan konvensi Next.js 16 App Router untuk menyediakan contoh
 * kode SKU berurutan berikutnya pada form tambah/edit item tanpa menulis ke database
 * maupun mengunci baris tenant.
 *
 * Catatan penting untuk pemula:
 * - Nilai pratinjau bersifat sementara; saat item benar-benar disimpan (`POST /api/items`
 *   atau `PATCH /api/items/:id`), SKU final tetap dihitung ulang secara atomik di bawah lock.
 * - Respons diberi header `Cache-Control: no-store` agar browser/proxy tidak menyimpan
 *   pratinjau SKU lama yang sudah tidak akurat setelah ada item baru.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ValidationError } from "@/lib/auth/errors";
import { requireRole } from "@/lib/auth/rbac";
import { handleApiError } from "@/lib/http/api-response";
import { previewNextAutoSku } from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

/** Skema Zod untuk memvalidasi query parameter opsional `categoryId` sebagai UUID. */
const categoryIdQuerySchema = z.uuid("ID kategori tidak valid");

/**
 * Menghasilkan pratinjau kandidat SKU otomatis berikutnya berdasarkan kategori opsional.
 *
 * Autentikasi dan input:
 * - Khusus role `owner` (`requireRole(["owner"])`).
 * - Query parameter opsional `categoryId`: UUID kategori milik tenant; bila kosong atau
 *   tidak dikirim, prefix SKU memakai fallback default dari `deriveCategorySkuPrefix`.
 *
 * Kode status dan bentuk respons:
 * - `200 OK` (header `Cache-Control: no-store`): `{ sku: string, prefix: string }`.
 * - `400 Bad Request`: `categoryId` bukan UUID valid atau bukan milik tenant.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: role bukan `owner`.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi URL dan query string `categoryId`.
 * @returns `NextResponse` JSON berisi pratinjau `{ sku, prefix }` tanpa caching atau detail error.
 */
export async function GET(request: NextRequest) {
  try {
    // 1. Autentikasi dan RBAC: hanya role owner yang boleh meminta pratinjau SKU.
    const session = await requireRole(["owner"]);
    // 2. Bangun konteks tenant agar prefix dan nomor urut hanya membaca katalog usaha ini.
    const ctx = toTenantContext(session);

    // 3. Validasi UUID `categoryId` hanya bila parameter dikirim dan tidak kosong.
    const rawCategoryId = request.nextUrl.searchParams.get("categoryId");
    let categoryId: string | undefined;
    if (rawCategoryId !== null && rawCategoryId.trim() !== "") {
      const parsedCategory = categoryIdQuerySchema.safeParse(rawCategoryId);
      if (!parsedCategory.success) {
        throw new ValidationError("ID kategori tidak valid.");
      }
      categoryId = parsedCategory.data;
    }

    // 4. Delegasikan perhitungan pratinjau SKU read-only (tanpa lock/insert) ke service.
    const { sku, prefix } = await previewNextAutoSku(ctx, categoryId);
    // 5. Nonaktifkan cache agar form selalu menerima kandidat SKU terbaru dari server.
    return NextResponse.json(
      { sku, prefix },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (error) {
    // 6. Pemetaan error terpusat ke status HTTP dan format JSON terstandar.
    return handleApiError(error);
  }
}
