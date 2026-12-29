/**
 * @file route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `POST /api/auth/register`.
 * Mendaftarkan usaha (tenant) baru beserta akun pemilik (`owner`) secara atomik,
 * lalu langsung membuat cookie sesi agar pemilik bisa masuk ke aplikasi.
 */
import { NextResponse, type NextRequest } from "next/server";
import { RateLimitError } from "@/lib/auth/errors";
import { checkRegisterRateLimit } from "@/lib/auth/rate-limit";
import { createSessionCookie } from "@/lib/auth/session";
import {
  extractClientIp,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { registerSchema } from "@/lib/validators/auth";
import { registerOwnerAndTenant } from "@/services/auth.service";

/**
 * Mendaftarkan usaha baru sekaligus akun pemilik dan data awal (satuan serta metode bayar).
 *
 * - Autentikasi: publik (ditutup `403` pada mode 1 toko bila usaha sudah terdaftar).
 * - CSRF: tidak memanggil `assertSameOriginRequest` karena pengguna belum punya sesi;
 *   penyalahgunaan dibatasi rate limit berbasis IP (maks 5 percobaan per jam).
 * - Payload JSON (`registerSchema`): `{ businessName, businessType, timezone, ownerName, email, password }`.
 * - Respons sukses `201`: `{ user, tenant }` disertai cookie sesi HTTP-only `pos_session`.
 * - Error via `handleApiError`: `400` (validasi gagal), `403` (registrasi ditutup di mode 1 toko),
 *   `409` (email duplikat atau advisory lock sibuk), `429` (rate limit + header `Retry-After`), `500`.
 *
 * @param request Objek permintaan HTTP `NextRequest` berisi body pendaftaran usaha.
 * @returns Respons JSON HTTP `201` berisi `user` dan `tenant` baru, atau error terstandar.
 */
export async function POST(request: NextRequest) {
  try {
    const input = await parseJsonBody(request, registerSchema);
    const clientIp = extractClientIp(request);
    // Cek kuota registrasi per IP di tabel `login_attempts`; fallback tunggu 3600 detik (1 jam).
    const rateLimit = await checkRegisterRateLimit(clientIp);
    if (!rateLimit.allowed) {
      throw new RateLimitError(
        rateLimit.retryAfterSeconds ?? 3600,
        "Terlalu banyak percobaan pendaftaran. Silakan coba lagi nanti.",
      );
    }

    const result = await registerOwnerAndTenant(input, {
      ipAddress: clientIp,
      userAgent: request.headers.get("user-agent"),
    });

    // Terbitkan cookie sesi baru di DB dan browser setelah transaksi registrasi sukses.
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
      { status: 201 },
    );
  } catch (error) {
    // Pastikan `RateLimitError` mengirim header `Retry-After` dan error lain terformat rapi.
    return handleApiError(error);
  }
}