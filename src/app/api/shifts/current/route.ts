/**
 * @file src/app/api/shifts/current/route.ts
 * Route Handler API Status Shift Kasir Aktif (`GET /api/shifts/current`).
 *
 * File ini menggunakan konvensi Next.js 16 App Router untuk membaca shift yang
 * sedang berstatus `open` pada outlet aktif beserta estimasi kas laci berjalan
 * (`expectedCash = openingCash + cashSales`).
 *
 * Ringkasan alur keamanan:
 * - Wajib login (`requireAuth`); izin `shift:manage` (`owner` dan `cashier`) serta
 *   keanggotaan outlet diverifikasi di `shift.service.ts`.
 * - Query parameter opsional `outletId` divalidasi sebagai UUID bila diisi.
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import {
  handleApiError,
  parseOptionalUuidQueryParam,
} from "@/lib/http/api-response";
import { getCurrentShift } from "@/services/shift.service";
import { toTenantContext } from "@/services/tenant-context";

/**
 * Mengambil informasi shift kasir yang sedang terbuka pada outlet aktif.
 *
 * Query parameter:
 * - `outletId` (opsional): UUID outlet target; wajib dikirim bila pengguna ditugaskan
 *   ke lebih dari satu outlet.
 *
 * Autentikasi dan RBAC:
 * - Wajib login (`requireAuth`); izin `shift:manage` diperiksa di `shift.service.ts`.
 * - Perhitungan `cashSales` hanya menjumlahkan pembayaran tunai dari transaksi `completed`.
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ outletId: string, shift: ShiftDto | null }`.
 * - `400 Bad Request`: `outletId` bukan UUID valid atau pengguna multi-outlet belum memilih outlet.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: tidak memiliki izin `shift:manage` atau outlet bukan miliknya.
 * - `404 Not Found`: outlet tidak ditemukan atau tidak aktif.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi URL dan query string `outletId`.
 * @returns `NextResponse` JSON berisi `{ outletId, shift }` atau detail error terstandar.
 */
export async function GET(request: NextRequest) {
  try {
    // 1. Autentikasi: pastikan pengguna memiliki sesi login aktif.
    const session = await requireAuth();
    // 2. Bangun konteks tenant untuk isolasi data usaha.
    const ctx = toTenantContext(session);
    // 3. Validasi opsional UUID `outletId` (string kosong diperlakukan sebagai undefined).
    const outletId = parseOptionalUuidQueryParam(
      request.nextUrl.searchParams.get("outletId"),
      "ID outlet tidak valid.",
    );

    // 4. Delegasikan resolusi outlet, cek izin `shift:manage`, dan hitung kas berjalan ke service.
    const result = await getCurrentShift(ctx, outletId);
    // 5. Kembalikan `{ outletId, shift }` (shift bernilai null bila belum ada shift dibuka).
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    // 6. Pemetaan error terpusat ke status HTTP dan format JSON terstandar.
    return handleApiError(error);
  }
}