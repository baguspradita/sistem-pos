/**
 * @file src/app/api/auth/change-password/route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `POST /api/auth/change-password`.
 * Memungkinkan pengguna yang sedang login (pemilik atau kasir) mengganti kata sandi
 * sendiri setelah memverifikasi kata sandi saat ini, sekaligus mencabut sesi lain.
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractClientIp,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { changePasswordSchema } from "@/lib/validators/auth";
import { changeOwnPassword } from "@/services/auth.service";
import { toTenantContext } from "@/services/tenant-context";

/**
 * Memproses penggantian kata sandi akun milik pengguna yang sedang terautentikasi.
 *
 * Keamanan dan input:
 * - CSRF: wajib lolos `assertSameOriginRequest`.
 * - Autentikasi: wajib login (`requireAuth`); berlaku untuk `owner` maupun `cashier`.
 * - Body JSON (`changePasswordSchema`): `{ currentPassword, newPassword, confirmPassword }`.
 * - Rate limit: ditangani per `change_password:<userId>` + IP di `changeOwnPassword`.
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ message, revokedOtherSessions }`.
 * - `400 Bad Request`: payload tidak valid atau kata sandi saat ini tidak sesuai.
 * - `401 Unauthorized`: belum login, sesi tidak valid, atau akun sudah nonaktif.
 * - `403 Forbidden`: gagal cek CSRF same-origin.
 * - `429 Too Many Requests`: terlalu banyak percobaan gagal (dengan header `Retry-After`).
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan `NextRequest` berisi body JSON penggantian kata sandi.
 * @returns Respons JSON berisi pesan sukses serta jumlah sesi lain yang dicabut.
 */
export async function POST(request: NextRequest) {
  try {
    // 1. Perlindungan CSRF: tolak mutasi lintas origin lebih dulu.
    assertSameOriginRequest(request);
    // 2. Autentikasi: pastikan sesi aktif dan ambil `sessionId` untuk dipertahankan.
    const session = await requireAuth();
    // 3. Validasi body JSON memakai Zod (`changePasswordSchema`).
    const input = await parseJsonBody(request, changePasswordSchema);
    // 4. Ambil IP terverifikasi untuk rate limiter dan pencatatan audit.
    const clientIp = extractClientIp(request);
    const result = await changeOwnPassword(
      toTenantContext(session, {
        ipAddress: clientIp,
        userAgent: request.headers.get("user-agent"),
      }),
      session.sessionId,
      input,
      clientIp,
    );

    return NextResponse.json(
      {
        message: "Kata sandi berhasil diperbarui.",
        revokedOtherSessions: result.revokedOtherSessions,
      },
      { status: 200 },
    );
  } catch (error) {
    // Pemetaan error terpusat tanpa membocorkan detail internal atau kredensial.
    return handleApiError(error);
  }
}
