/**
 * @file src/app/api/users/[id]/route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `PATCH /api/users/:id`.
 *
 * Memperbarui data staf/pengguna milik tenant secara parsial oleh pemilik usaha (`owner`).
 * Parameter dinamis `context.params` bertipe `Promise` sehingga selalu di-`await`
 * dan divalidasi sebagai UUID sebelum diteruskan ke `user.service.ts`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ValidationError } from "@/lib/auth/errors";
import { requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { updateUserSchema } from "@/lib/validators/auth";
import { toTenantContext } from "@/services/tenant-context";
import { updateUser } from "@/services/user.service";

/** Skema Zod untuk memastikan path parameter `id` pengguna berformat UUID valid. */
const userIdParamSchema = z.uuid("ID pengguna tidak valid");

/**
 * Memperbarui nama, peran, atau status aktif akun staf dalam tenant pemilik.
 *
 * Keamanan dan input:
 * - CSRF: wajib lolos `assertSameOriginRequest`.
 * - RBAC: wajib login sebagai `owner` (`requireRole(["owner"])`).
 * - Path param `id`: UUID pengguna target (diambil melalui `await context.params`).
 * - Body JSON (`Content-Type: application/json`), divalidasi `updateUserSchema`
 *   (minimal satu field wajib dikirim): `name`, `role`, `isActive`.
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ user: StaffUserDto }` (tanpa `passwordHash`, termasuk daftar outlet).
 * - `400 Bad Request`: `id` bukan UUID, body tidak valid, atau mencoba menonaktifkan /
 *   mengubah peran akun pemilik atau akun sendiri.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin, role bukan `owner`, atau target lintas tenant.
 * - `404 Not Found`: pengguna tidak ditemukan pada tenant ini.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan body JSON.
 * @param context Konteks rute dinamis Next.js 16 berisi `params: Promise<{ id: string }>`.
 * @returns `NextResponse` JSON berisi `{ user }` terbaru atau detail error terstandar.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    // 1. Perlindungan CSRF: tolak mutasi lintas origin lebih dulu.
    assertSameOriginRequest(request);
    // 2. Autentikasi dan RBAC: hanya owner yang boleh mengubah data akun staf.
    const session = await requireRole(["owner"]);
    // 3. Konvensi Next.js 16: `await context.params` lalu validasi UUID pengguna.
    const { id } = await context.params;

    const parsedId = userIdParamSchema.safeParse(id);
    if (!parsedId.success) {
      throw new ValidationError("ID pengguna tidak valid.");
    }

    // 4. Validasi body JSON parsial memakai Zod (`updateUserSchema`).
    const input = await parseJsonBody(request, updateUserSchema);
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    // 5. Delegasikan lock FOR UPDATE, proteksi akun owner, dan audit log ke service.
    const user = await updateUser(ctx, parsedId.data, input);

    return NextResponse.json({ user }, { status: 200 });
  } catch (error) {
    // Pemetaan error terpusat ke format JSON `{ error, code }`.
    return handleApiError(error);
  }
}