/**
 * @file src/app/api/users/[id]/reset-password/route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `POST /api/users/:id/reset-password`.
 *
 * Mereset kata sandi akun kasir milik tenant oleh pemilik usaha (`owner`),
 * mencabut seluruh sesi aktif kasir tersebut, dan mencatat log audit tanpa kredensial.
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
  parseJsonBody,
  parseUuidParam,
} from "@/lib/http/api-response";
import { resetUserPasswordSchema } from "@/lib/validators/auth";
import { toTenantContext } from "@/services/tenant-context";
import { resetCashierPassword } from "@/services/user.service";

/**
 * Mereset kata sandi akun staf kasir di dalam tenant pemilik usaha.
 *
 * Keamanan dan input:
 * - CSRF: wajib lolos `assertSameOriginRequest`.
 * - RBAC: wajib login sebagai `owner` (`requireRole(["owner"])`).
 * - Path param `id`: UUID akun kasir target (diambil melalui `await context.params`).
 * - Body JSON (`resetUserPasswordSchema`): `{ newPassword, confirmPassword }`.
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ message, revokedSessions }`.
 * - `400 Bad Request`: `id` bukan UUID, body tidak valid, atau target adalah akun `owner`.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin, role bukan `owner`, atau lintas tenant.
 * - `404 Not Found`: akun pengguna tidak ditemukan pada tenant ini.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan `NextRequest` berisi body JSON kata sandi baru.
 * @param context Konteks rute dinamis Next.js 16 berisi `params: Promise<{ id: string }>`.
 * @returns Respons JSON berisi pesan sukses serta jumlah sesi kasir yang dicabut.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    // 1. Perlindungan CSRF: tolak mutasi lintas origin lebih dulu.
    assertSameOriginRequest(request);
    // 2. Autentikasi dan RBAC: hanya owner yang boleh mereset kata sandi kasir.
    const session = await requireRole(["owner"]);
    // 3. Konvensi Next.js 16: `await context.params` lalu validasi UUID pengguna target.
    const { id } = await context.params;
    const userId = parseUuidParam(id, "ID pengguna tidak valid.");
    // 4. Validasi body JSON memakai Zod (`resetUserPasswordSchema`).
    const input = await parseJsonBody(request, resetUserPasswordSchema);
    // 5. Delegasikan hashing di luar transaksi, lock FOR UPDATE, pencabutan sesi, dan audit.
    const result = await resetCashierPassword(
      toTenantContext(session, extractRequestAuditMeta(request)),
      userId,
      input,
    );

    return NextResponse.json(
      {
        message: `Kata sandi ${result.targetName} berhasil direset.`,
        revokedSessions: result.revokedSessions,
      },
      { status: 200 },
    );
  } catch (error) {
    // Pemetaan error terpusat ke format JSON `{ error, code }`.
    return handleApiError(error);
  }
}
