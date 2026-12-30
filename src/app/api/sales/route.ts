/**
 * @file src/app/api/sales/route.ts
 * Route Handler API Transaksi Penjualan (`GET /api/sales` dan `POST /api/sales`).
 *
 * File ini menggunakan konvensi Next.js 16 App Router: `GET` menyajikan riwayat
 * transaksi outlet (dilayani `sale.service.ts`), sedangkan `POST` menjalankan
 * proses checkout POS end-to-end (dilayani `checkout.service.ts`).
 *
 * Ringkasan alur keamanan dan integritas transaksi:
 * - `GET`: wajib login (`requireAuth`), izin `sales:read` (`owner` dan `cashier`).
 * - `POST`: wajib lulus cek CSRF same-origin, wajib login (`requireAuth`), izin
 *   `pos:operate` (`owner` dan `cashier`). Total, stok, nomor struk harian, dan
 *   pembayaran dihitung ulang serta dikunci secara atomik di sisi server dengan
 *   dukungan `idempotencyKey` agar retry jaringan tidak menggandakan transaksi.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { SALE_STATUSES, type SaleStatus } from "@/db/schema.mysql";
import { ValidationError } from "@/lib/auth/errors";
import { requireAuth } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
  parseJsonBody,
  parseOptionalUuidQueryParam,
} from "@/lib/http/api-response";
import { createSaleSchema } from "@/lib/validators/sale";
import { createSale } from "@/services/checkout.service";
import {
  DEFAULT_SALES_LIST_LIMIT,
  listSales,
  MAX_SALES_LIST_LIMIT,
} from "@/services/sale.service";
import { toTenantContext } from "@/services/tenant-context";

/** Skema Zod untuk memvalidasi query parameter `status` sesuai daftar `SALE_STATUSES`. */
const saleStatusQuerySchema = z.enum(SALE_STATUSES, {
  error: "Status transaksi tidak valid",
});

/**
 * Mengurai query parameter opsional `status` transaksi (`completed` atau `voided`).
 *
 * @param raw Nilai mentah dari `URLSearchParams.get("status")`.
 * @returns Status transaksi valid, atau `undefined` jika tidak dikirim atau kosong.
 * @throws {ValidationError} Jika nilai bukan `completed` maupun `voided` (HTTP 400).
 */
function parseOptionalStatus(raw: string | null): SaleStatus | undefined {
  if (raw === null || raw.trim() === "") {
    return undefined;
  }
  const parsed = saleStatusQuerySchema.safeParse(raw.trim());
  if (!parsed.success) {
    throw new ValidationError("Status transaksi harus completed atau voided.");
  }
  return parsed.data;
}

/**
 * Mengurai query parameter opsional `limit` menjadi bilangan bulat positif dalam rentang aman.
 *
 * @param raw Nilai mentah dari `URLSearchParams.get("limit")`.
 * @returns Nilai `limit` tervalidasi, atau `DEFAULT_SALES_LIST_LIMIT` (50) bila kosong.
 * @throws {ValidationError} Jika bukan digit bulat atau di luar `1..MAX_SALES_LIST_LIMIT` (100).
 */
function parseLimitParam(raw: string | null): number {
  if (raw === null || raw.trim() === "") {
    return DEFAULT_SALES_LIST_LIMIT;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new ValidationError(
      `Parameter limit harus berupa bilangan bulat antara 1 dan ${MAX_SALES_LIST_LIMIT}.`,
    );
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_SALES_LIST_LIMIT) {
    throw new ValidationError(
      `Parameter limit harus antara 1 dan ${MAX_SALES_LIST_LIMIT}.`,
    );
  }
  return parsed;
}

/**
 * Mengambil daftar riwayat transaksi penjualan untuk satu outlet aktif.
 *
 * Query parameter (semua opsional):
 * - `outletId`: UUID outlet target (default outlet aktif sesi bila tunggal).
 * - `status`: `"completed" | "voided"`.
 * - `dateFrom` / `dateTo`: tanggal `YYYY-MM-DD` (zona waktu tenant) atau ISO 8601.
 * - `limit`: bilangan bulat `1..100` (default `50`).
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ outletId: string, sales: SaleListItemDto[] }`.
 * - `400 Bad Request`: `outletId` bukan UUID, `status`/`limit`/tanggal tidak valid,
 *   atau pengguna multi-outlet belum memilih outlet.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: tidak memiliki izin `sales:read` atau outlet terlarang.
 * - `404 Not Found`: pengaturan usaha atau outlet tidak ditemukan.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi URL dan query string filter riwayat.
 * @returns `NextResponse` JSON berisi `{ outletId, sales }` atau detail error terstandar.
 */
export async function GET(request: NextRequest) {
  try {
    // 1. Autentikasi: pastikan pengguna login sebelum membaca riwayat transaksi.
    const session = await requireAuth();
    // 2. Bangun konteks tenant untuk isolasi data usaha.
    const ctx = toTenantContext(session);
    const searchParams = request.nextUrl.searchParams;

    // 3. Parsing dan validasi ketat setiap query parameter filter sebelum memanggil service.
    const outletId = parseOptionalUuidQueryParam(
      searchParams.get("outletId"),
      "ID outlet tidak valid.",
    );
    const status = parseOptionalStatus(searchParams.get("status"));
    const dateFrom = searchParams.get("dateFrom")?.trim() || undefined;
    const dateTo = searchParams.get("dateTo")?.trim() || undefined;
    const limit = parseLimitParam(searchParams.get("limit"));

    // 4. Delegasikan cek izin `sales:read`, konversi tanggal bisnis, dan query anti N+1 ke service.
    const result = await listSales(ctx, {
      outletId,
      status,
      dateFrom,
      dateTo,
      limit,
    });

    // 5. Kembalikan daftar transaksi beserta ringkasan pembayaran dengan status 200 OK.
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    // 6. Pemetaan error terpusat ke status HTTP dan format JSON terstandar.
    return handleApiError(error);
  }
}

/**
 * Memproses transaksi checkout POS baru (tunai maupun non-tunai) secara atomik.
 *
 * Keamanan dan body JSON (`Content-Type: application/json`), divalidasi `createSaleSchema`:
 * - Wajib lulus pemeriksaan CSRF same-origin (`assertSameOriginRequest`) dan login.
 * - `outletId`: UUID outlet target (opsional).
 * - `idempotencyKey`: string unik 16..64 karakter `[A-Za-z0-9_-]` agar retry tidak menggandakan struk.
 * - `clientTotal`: bilangan bulat Rupiah pembanding terhadap harga server terbaru.
 * - `items`: array 1..100 baris `{ itemId, quantity }` tanpa duplikasi `itemId`.
 * - `payment`: `{ methodId, cashReceived?, referenceNumber? }`.
 * - Seluruh kalkulasi harga, pengurangan stok, penomoran struk harian, audit log, dan
 *   analytics dijalankan dalam satu transaksi DB di `checkout.service.ts`.
 *
 * Kode status dan bentuk respons:
 * - `201 Created`: `{ sale: CheckoutSaleDto }` (termasuk saat replay `idempotencyKey` yang sudah sukses).
 * - `400 Bad Request`: `Content-Type` salah, JSON rusak, validasi Zod gagal, metode pembayaran nonaktif,
 *   item nonaktif, kuantitas desimal melanggar satuan, atau rincian pembayaran tidak valid.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin, tanpa izin `pos:operate`, atau outlet terlarang.
 * - `404 Not Found`: pengaturan usaha, outlet, atau salah satu item tidak ditemukan.
 * - `409 Conflict`: shift belum dibuka (bila modul shift aktif) atau stok tidak mencukupi.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan payload checkout.
 * @returns `NextResponse` JSON berisi transaksi hasil checkout atau detail error terstandar.
 */
export async function POST(request: NextRequest) {
  try {
    // 1. Perlindungan CSRF: tolak permintaan checkout lintas origin lebih awal.
    assertSameOriginRequest(request);
    // 2. Autentikasi: pastikan pengguna login (izin `pos:operate` diverifikasi di checkout service).
    const session = await requireAuth();
    // 3. Parsing dan validasi ketat payload checkout memakai Zod (`createSaleSchema`).
    const input = await parseJsonBody(request, createSaleSchema);
    // 4. Bangun konteks tenant beserta metadata audit request untuk isolasi transaksi per usaha.
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    // 5. Delegasikan checkout atomik (idempotency, lock shift/item/stok, nomor struk, audit) ke service.
    const sale = await createSale(ctx, input);

    // 6. Kembalikan detail transaksi dengan status 201 Created.
    return NextResponse.json({ sale }, { status: 201 });
  } catch (error) {
    // 7. Pemetaan error terpusat (400/401/403/404/409/500) tanpa membocorkan detail internal.
    return handleApiError(error);
  }
}
