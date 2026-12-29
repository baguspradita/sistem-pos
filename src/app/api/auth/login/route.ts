/**
 * @file route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `POST /api/auth/login`.
 * Memvalidasi kredensial pengguna lewat `auth.service` lalu memasang cookie sesi
 * HTTP-only (`pos_session`) agar permintaan berikutnya terautentikasi.
 */
import { NextResponse, type NextRequest } from "next/server";
import { createSessionCookie } from "@/lib/auth/session";
import {
  extractClientIp,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { loginSchema } from "@/lib/validators/auth";
import { authenticateUser } from "@/services/auth.service";

/**
 * Memproses login pengguna dengan email dan kata sandi.
 *
 * - Autentikasi: publik (tidak memerlukan sesi aktif).
 * - CSRF: tidak memanggil `assertSameOriginRequest` karena pengguna belum punya sesi;
 *   perlindungan brute-force ditangani oleh rate limiter di `authenticateUser`.
 * - Payload JSON (`loginSchema`): `{ email, password }`.
 * - Respons sukses `200`: `{ user, tenant }` sekaligus header `Set-Cookie` untuk sesi 7 hari.
 * - Error via `handleApiError`: `400` (payload tidak valid), `401` (kredensial salah),
 *   `403` (akun tidak aktif), `429` (rate limit), `500` (error tak terduga).
 *
 * @param request Objek permintaan HTTP `NextRequest` berisi body JSON login.
 * @returns Respons JSON berisi ringkasan profil `user` dan `tenant` atau detail error.
 */
export async function POST(request: NextRequest) {
  try {
    const input = await parseJsonBody(request, loginSchema);
    // Ambil IP terverifikasi dari reverse proxy tepercaya untuk rate limit dan audit log.
    const clientIp = extractClientIp(request);
    const result = await authenticateUser(input, clientIp, {
      ipAddress: clientIp,
      userAgent: request.headers.get("user-agent"),
    });

    // Simpan baris sesi di tabel `user_sessions` lalu kirim cookie HTTP-only bertanda tangan JWT.
    await createSessionCookie({
      userId: result.user.id,
      tenantId: result.tenant.id,
      role: result.user.role,
    });

    return NextResponse.json(
      {
        user: result.user,
        tenant: result.tenant,
      },
      { status: 200 },
    );
  } catch (error) {
    // Ubah error domain (`AppError`) ke respons JSON baku dan sembunyikan stack trace `500`.
    return handleApiError(error);
  }
}