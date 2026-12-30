/**
 * @file src/app/api/shifts/close/route.ts
 * Route Handler API Tutup Shift Kasir (`POST /api/shifts/close`).
 *
 * File ini menggunakan konvensi Next.js 16 App Router untuk menutup shift yang
 * sedang terbuka, menghitung selisih kas fisik (`actualCash - expectedCash`), dan
 * mencatat audit log serta event analytics `shift_closed`.
 *
 * Ringkasan alur keamanan dan konsistensi:
 * - Dilindungi cek CSRF same-origin dan wajib login (`requireAuth`).
 * - Izin `shift:manage` (`owner` dan `cashier`), penguncian baris shift (`FOR UPDATE`),
 *   serta kewajiban mengisi `note` saat terdapat selisih kas ditangani di `shift.service.ts`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { closeShiftSchema } from "@/lib/validators/shift";
import { closeShift } from "@/services/shift.service";
import { toTenantContext } from "@/services/tenant-context";

/**
 * Menutup shift kasir yang sedang terbuka pada outlet aktif secara atomik.
 *
 * Keamanan dan body JSON (`Content-Type: application/json`), divalidasi `closeShiftSchema`:
 * - Wajib lulus pemeriksaan CSRF same-origin (`assertSameOriginRequest`) dan login.
 * - `outletId`: UUID outlet target (opsional; default memakai outlet aktif sesi).
 * - `actualCash`: bilangan bulat Rupiah `0..MAX_MONEY_AMOUNT` hasil hitung kas fisik (wajib).
 * - `note`: string maks 500 karakter setelah trim (opsional bila pas, wajib bila ada selisih kas).
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ shift: ShiftDto }` dengan `status: "closed"`, `cashSales`, `expectedCash`,
 *   `actualCash`, dan `cashDifference`.
 * - `400 Bad Request`: `Content-Type` salah, JSON rusak, validasi Zod gagal, atau `note` kosong
 *   ketika `cashDifference !== 0`.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin, tanpa izin `shift:manage`, atau outlet terlarang.
 * - `409 Conflict`: tidak ada shift terbuka di outlet tersebut atau sudah ditutup request paralel.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan body JSON.
 * @returns `NextResponse` JSON berisi ringkasan shift yang telah ditutup atau detail error terstandar.
 */
export async function POST(request: NextRequest) {
  try {
    // 1. Perlindungan CSRF: tolak permintaan mutasi dari origin luar.
    assertSameOriginRequest(request);
    // 2. Autentikasi: pastikan sesi aktif (izin `shift:manage` diverifikasi di service).
    const session = await requireAuth();
    // 3. Parsing dan validasi body JSON memakai Zod (`closeShiftSchema`).
    const input = await parseJsonBody(request, closeShiftSchema);
    // 4. Bangun konteks tenant beserta metadata audit request untuk isolasi data usaha.
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    // 5. Delegasikan penutupan atomik (lock shift, hitung selisih, wajib catatan, audit) ke service.
    const shift = await closeShift(ctx, input);

    // 6. Kembalikan ringkasan penutupan shift dengan status 200 OK.
    return NextResponse.json({ shift }, { status: 200 });
  } catch (error) {
    // 7. Pemetaan error terpusat ke status HTTP dan format JSON terstandar.
    return handleApiError(error);
  }
}
