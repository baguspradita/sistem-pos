/**
 * @file src/app/api/shifts/open/route.ts
 * Route Handler API Buka Shift Kasir (`POST /api/shifts/open`).
 *
 * File ini menggunakan konvensi Next.js 16 App Router untuk membuka shift baru
 * pada outlet aktif dengan modal awal uang tunai di laci (`openingCash`).
 *
 * Ringkasan alur keamanan dan konsistensi:
 * - Dilindungi pemeriksaan CSRF same-origin dan autentikasi sesi (`requireAuth`).
 * - Izin `shift:manage` (`owner` dan `cashier`), validasi akses outlet, serta penguncian
 *   baris outlet (`FOR UPDATE`) untuk mencegah dua shift terbuka sekaligus dikelola di
 *   `shift.service.ts`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { openShiftSchema } from "@/lib/validators/shift";
import { openShift } from "@/services/shift.service";
import { toTenantContext } from "@/services/tenant-context";

/**
 * Membuka shift kasir baru pada outlet aktif.
 *
 * Keamanan dan body JSON (`Content-Type: application/json`), divalidasi `openShiftSchema`:
 * - Wajib lulus pemeriksaan CSRF same-origin (`assertSameOriginRequest`) dan login.
 * - `outletId`: UUID outlet target (opsional; jika kosong, diambil dari outlet aktif sesi).
 * - `openingCash`: bilangan bulat Rupiah `0..MAX_MONEY_AMOUNT` sebagai modal awal laci (wajib).
 *
 * Kode status dan bentuk respons:
 * - `201 Created`: `{ shift: ShiftDto }` dengan `status: "open"`.
 * - `400 Bad Request`: `Content-Type` salah, JSON rusak, validasi Zod gagal, atau outlet belum dipilih.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin, tanpa izin `shift:manage`, atau outlet terlarang.
 * - `404 Not Found`: outlet tidak ditemukan atau sudah tidak aktif.
 * - `409 Conflict`: masih ada shift berstatus `open` di outlet tersebut.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan body JSON.
 * @returns `NextResponse` JSON berisi shift yang baru dibuka atau detail error terstandar.
 */
export async function POST(request: NextRequest) {
  try {
    // 1. Perlindungan CSRF: tolak permintaan lintas origin sebelum query sesi/DB.
    assertSameOriginRequest(request);
    // 2. Autentikasi: pastikan pengguna login (izin `shift:manage` dicek di lapisan service).
    const session = await requireAuth();
    // 3. Parsing dan validasi body JSON memakai Zod (`openShiftSchema`).
    const input = await parseJsonBody(request, openShiftSchema);
    // 4. Bangun konteks tenant beserta metadata audit request untuk isolasi data usaha.
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    // 5. Delegasikan pembukaan shift atomik (lock outlet `FOR UPDATE`, audit log) ke service.
    const shift = await openShift(ctx, input);

    // 6. Kembalikan shift baru dengan status 201 Created.
    return NextResponse.json({ shift }, { status: 201 });
  } catch (error) {
    // 7. Pemetaan error terpusat ke status HTTP dan format `{ error, code }` yang seragam.
    return handleApiError(error);
  }
}
