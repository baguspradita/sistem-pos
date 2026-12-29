/**
 * @file src/app/api/stock/route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `GET /api/stock`.
 *
 * Menampilkan ringkasan saldo stok terkini barang terlacak serta riwayat mutasi
 * terbaru (`stock_ledger`) pada outlet yang dipilih atau outlet aktif pengguna.
 */
import { NextResponse, type NextRequest } from "next/server";
import { ValidationError } from "@/lib/auth/errors";
import { requireAuth } from "@/lib/auth/rbac";
import {
  handleApiError,
  parseBooleanQueryParam,
  parseOptionalUuidQueryParam,
} from "@/lib/http/api-response";
import { listStockOverview } from "@/services/stock.service";
import { toTenantContext } from "@/services/tenant-context";

/** Batas panjang maksimum kata kunci pencarian stok setelah di-trim. */
const MAX_SEARCH_LENGTH = 120;

/**
 * Mengambil ringkasan stok barang dan riwayat buku besar stok terbaru untuk satu outlet.
 *
 * Autentikasi, RBAC, dan CSRF:
 * - Wajib login (`requireAuth`). Service memverifikasi izin `items:view` atau `stock:manage`
 *   (tersedia bagi `owner` dan `cashier`).
 * - Tidak memerlukan cek CSRF karena metode baca (`GET`).
 *
 * Query parameter (semua opsional):
 * - `outletId`: UUID outlet tujuan; kosong berarti memakai outlet aktif pengguna.
 * - `search`: kata kunci pencarian nama, SKU, atau barcode barang (maks 120 karakter setelah trim).
 * - `includeLedger`: `"true"` (default) atau `"false"`; bila `"false"`, query `stock_ledger` dilewati.
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ outletId, items: StockItemLevelDto[], ledger: StockLedgerEntryDto[] }`.
 * - `400 Bad Request`: `outletId` bukan UUID yang valid, `search` lebih dari 120 karakter,
 *   atau `includeLedger` bukan `"true"`/`"false"`.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: tidak memiliki izin melihat stok atau outlet di luar cakupan pengguna.
 * - `404 Not Found`: outlet tidak ditemukan pada tenant ini.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi query string `outletId`, `search`, dan `includeLedger`.
 * @returns `NextResponse` JSON berisi ringkasan stok dan ledger atau error terstandar.
 */
export async function GET(request: NextRequest) {
  try {
    // 1. Autentikasi: pastikan sesi login aktif sebelum membaca stok tenant.
    const session = await requireAuth();
    const ctx = toTenantContext(session);
    const searchParams = request.nextUrl.searchParams;

    // 2. Validasi UUID `outletId` hanya bila dikirim; kosong memakai outlet aktif di service.
    const outletId = parseOptionalUuidQueryParam(
      searchParams.get("outletId"),
      "ID outlet tidak valid.",
    );
    // Trim dan batasi panjang kata kunci pencarian agar filter LIKE tetap terkendali.
    const rawSearch = searchParams.get("search")?.trim();
    if (rawSearch && rawSearch.length > MAX_SEARCH_LENGTH) {
      throw new ValidationError(
        `Kata kunci pencarian maksimal ${MAX_SEARCH_LENGTH} karakter.`,
      );
    }
    const search = rawSearch && rawSearch.length > 0 ? rawSearch : undefined;
    // Biarkan parameter kosong memakai default `true` karena `parseBooleanQueryParam(null)` mengembalikan `false`.
    const rawIncludeLedger = searchParams.get("includeLedger");
    const includeLedger =
      rawIncludeLedger === null || rawIncludeLedger === ""
        ? true
        : parseBooleanQueryParam(rawIncludeLedger, "includeLedger");

    // 3. Delegasikan otorisasi, resolusi outlet, dan query saldo + ledger terbaru ke service.
    const overview = await listStockOverview(ctx, {
      outletId,
      search,
      includeLedger,
    });
    return NextResponse.json(overview, { status: 200 });
  } catch (error) {
    // Pemetaan error terpusat ke format JSON `{ error, code }`.
    return handleApiError(error);
  }
}