/**
 * Route Handler API Katalog Item (`GET /api/items` dan `POST /api/items`).
 *
 * File ini menggunakan konvensi Next.js 16 App Router: nama fungsi yang diekspor
 * (`GET`, `POST`) otomatis dipetakan ke metode HTTP pada path `/api/items`.
 *
 * Ringkasan alur keamanan dan pemrosesan:
 * - Seluruh akses data dibatasi ke tenant aktif melalui `TenantContext`.
 * - `GET` boleh diakses role dengan izin `items:view` (`owner` dan `cashier`).
 * - `POST` dilindungi pemeriksaan CSRF same-origin, dibatasi hanya untuk
 *   role `owner`, divalidasi dengan Zod (`createItemSchema`), lalu diproses
 *   di lapisan service (`catalog.service.ts`) secara transaksional.
 * - Semua error (`ValidationError`, `AuthError`, `ForbiddenError`,
 *   `ConflictError`, maupun error tak terduga) diteruskan ke `handleApiError`
 *   agar format respons JSON dan kode status HTTP selalu konsisten.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ValidationError } from "@/lib/auth/errors";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { createItemSchema } from "@/lib/validators/catalog";
import { createItem, listItems } from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

/** Skema Zod untuk memastikan query parameter `categoryId` berformat UUID valid. */
const categoryIdQuerySchema = z.uuid("ID kategori tidak valid");

/**
 * Mengurai query parameter boolean opsional (`"true"` atau `"false"`) secara ketat.
 *
 * Nilai kosong atau tidak dikirim (`null` / `""`) diperlakukan sebagai `false`.
 * Nilai selain `"true"` dan `"false"` ditolak dengan `ValidationError` (HTTP 400)
 * agar tidak terjadi koersi diam-diam dari input yang salah ketik.
 *
 * @param rawValue Nilai mentah dari `URLSearchParams.get(...)`.
 * @param paramName Nama parameter untuk disisipkan pada pesan error.
 * @returns `true` jika `"true"`, selain itu `false` saat kosong atau `"false"`.
 * @throws {ValidationError} Jika nilai bukan `""`, `"true"`, atau `"false"`.
 */
function parseBooleanQueryParam(
  rawValue: string | null,
  paramName: string,
): boolean {
  if (rawValue === null || rawValue === "") {
    return false;
  }
  if (rawValue === "true") {
    return true;
  }
  if (rawValue === "false") {
    return false;
  }
  throw new ValidationError(
    `Parameter ${paramName} harus bernilai "true" atau "false".`,
  );
}

/**
 * Mengambil daftar ringkasan item katalog milik tenant yang sedang login.
 *
 * Query parameter (semua opsional):
 * - `search`: kata kunci pencarian pada nama item, SKU, atau barcode
 *   (wildcard `LIKE` di-escape di lapisan service).
 * - `categoryId`: UUID kategori untuk menyaring item; string kosong diabaikan.
 * - `includeInactive`: `"true" | "false"` (default `false`, hanya item aktif).
 * - `favoriteOnly`: `"true" | "false"` (default `false`, bila `true` hanya favorit).
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ items: ItemSummaryDto[] }` (diurutkan favorit dulu lalu nama ASC).
 * - `400 Bad Request`: `categoryId` bukan UUID valid atau flag boolean tidak valid
 *   (`{ error, code: "VALIDATION_ERROR" }`).
 * - `401 Unauthorized`: pengguna belum login atau sesi tidak valid
 *   (`{ error, code: "UNAUTHORIZED" }`).
 * - `403 Forbidden`: role pengguna tidak memiliki izin `items:view`
 *   (`{ error, code: "FORBIDDEN" }`).
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi URL dan query string.
 * @returns `NextResponse` JSON berisi daftar item atau detail error terstandar.
 */
export async function GET(request: NextRequest) {
  try {
    // 1. Autentikasi: pastikan cookie sesi valid sebelum menyentuh data apa pun.
    const session = await requireAuth();
    // 2. Bangun konteks tenant (tenantId, userId, role) untuk isolasi multi-tenant.
    const ctx = toTenantContext(session);

    // 3. Ambil dan normalisasi query parameter filter dari URL.
    const searchParams = request.nextUrl.searchParams;
    const rawSearch = searchParams.get("search") ?? undefined;
    const rawCategoryId = searchParams.get("categoryId");

    // 4. Validasi UUID kategori hanya jika parameternya dikirim dan tidak kosong.
    let categoryId: string | undefined;
    if (rawCategoryId !== null && rawCategoryId.trim() !== "") {
      const parsedCategory = categoryIdQuerySchema.safeParse(rawCategoryId);
      if (!parsedCategory.success) {
        throw new ValidationError("ID kategori tidak valid.");
      }
      categoryId = parsedCategory.data;
    }

    // 5. Parsing ketat untuk flag boolean agar nilai invalid menghasilkan HTTP 400.
    const includeInactive = parseBooleanQueryParam(
      searchParams.get("includeInactive"),
      "includeInactive",
    );
    const favoriteOnly = parseBooleanQueryParam(
      searchParams.get("favoriteOnly"),
      "favoriteOnly",
    );

    // 6. Delegasikan otorisasi izin `items:view` dan query katalog (beserta total stok) ke service.
    const items = await listItems(ctx, {
      search: rawSearch,
      categoryId,
      includeInactive,
      favoriteOnly,
    });

    // 7. Kembalikan payload JSON terbungkus objek `{ items }` dengan status 200.
    return NextResponse.json({ items }, { status: 200 });
  } catch (error) {
    // 8. Pemetaan error terpusat ke status HTTP dan format `{ error, code }` yang seragam.
    return handleApiError(error);
  }
}

/**
 * Membuat item katalog baru (barang atau jasa) pada tenant pemilik yang sedang login.
 *
 * Body JSON (header `Content-Type: application/json` wajib), divalidasi `createItemSchema`:
 * - `type`: `"barang" | "jasa"` (wajib).
 * - `name`: string 1..160 karakter setelah trim (wajib).
 * - `unitId`: UUID satuan milik tenant (wajib).
 * - `price`: bilangan bulat Rupiah `0..1_000_000_000` (wajib).
 * - `categoryId`: UUID kategori milik tenant atau `null` (opsional).
 * - `sku`: teks maks 64 karakter atau `null` (opsional; kosong = SKU otomatis dari prefiks kategori).
 * - `barcode`: teks maks 64 karakter atau `null` (opsional).
 * - `imageUrl`: path `/images/menu/...`, path foto internal, URL `https://`, atau `null` (opsional).
 * - `trackStock`: boolean (opsional; untuk `jasa` dipaksa `false`, untuk `barang` default `true`).
 * - `isFavorite`: boolean (opsional, default `false`).
 *
 * Efek samping di service (satu transaksi DB):
 * - Kunci baris tenant (`FOR UPDATE`) untuk menserialisasi penomoran SKU dan cek keunikan.
 * - Simpan item baru, catat entri awal `price_history`, `audit_logs`, dan `analytics_events`.
 *
 * Kode status dan bentuk respons:
 * - `201 Created`: `{ item: ItemSummaryDto }`.
 * - `400 Bad Request`: `Content-Type` salah, JSON rusak, validasi Zod gagal (disertai `details`),
 *   atau `unitId`/`categoryId` bukan milik tenant.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal pemeriksaan CSRF same-origin atau role bukan `owner`.
 * - `409 Conflict`: SKU atau barcode sudah dipakai item lain dalam tenant yang sama.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan body JSON.
 * @returns `NextResponse` JSON berisi item yang baru dibuat atau detail error terstandar.
 */
export async function POST(request: NextRequest) {
  try {
    // 1. Perlindungan CSRF: tolak permintaan mutasi lintas origin lebih dulu sebelum query sesi/DB.
    assertSameOriginRequest(request);
    // 2. Autentikasi dan RBAC: pastikan pengguna login (401) dan memiliki role owner (403).
    const session = await requireRole(["owner"]);
    // 3. Parsing dan validasi body JSON memakai Zod (`createItemSchema`); gagal -> 400 dengan `details`.
    const input = await parseJsonBody(request, createItemSchema);
    // 4. Siapkan konteks tenant agar penyimpanan dan validasi relasi terisolasi per usaha.
    const ctx = toTenantContext(session);
    // 5. Jalankan pembuatan item transaksional (auto-SKU, cek unik SKU/barcode, riwayat harga, audit).
    const item = await createItem(ctx, input);
    // 6. Kembalikan item hasil pembuatan lengkap dengan status 201 Created.
    return NextResponse.json({ item }, { status: 201 });
  } catch (error) {
    // 7. Pemetaan error terpusat (400/401/403/409/500) tanpa membocorkan detail internal.
    return handleApiError(error);
  }
}
