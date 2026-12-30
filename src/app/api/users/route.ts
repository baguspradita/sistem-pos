/**
 * @file src/app/api/users/route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `GET /api/users` dan
 * `POST /api/users`.
 *
 * Menyediakan pembacaan daftar staf beserta penugasan outletnya serta
 * pembuatan akun staf baru khusus pemilik usaha (`owner`).
 */
import { NextResponse, type NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { createUserSchema } from "@/lib/validators/auth";
import { toTenantContext } from "@/services/tenant-context";
import { createUser, listUsers } from "@/services/user.service";

/**
 * Mengambil seluruh akun pengguna/staf milik tenant aktif beserta daftar outlet tugasnya.
 *
 * Autentikasi, RBAC, dan CSRF:
 * - Wajib login sebagai `owner` (`requireRole(["owner"])`).
 * - Tidak memerlukan cek CSRF karena metode baca (`GET`).
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ users: StaffUserDto[] }` (tanpa `passwordHash`, urut waktu dibuat ASC).
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: role bukan `owner`.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @returns `NextResponse` JSON berisi `{ users }` atau detail error terstandar.
 */
export async function GET() {
  try {
    const session = await requireRole(["owner"]);
    const ctx = toTenantContext(session);
    // Service memuat penugasan outlet secara batch agar bebas N+1.
    const users = await listUsers(ctx);
    return NextResponse.json({ users }, { status: 200 });
  } catch (error) {
    // Pemetaan error terpusat ke format JSON `{ error, code }`.
    return handleApiError(error);
  }
}

/**
 * Membuat akun staf kasir baru dan menugaskannya ke outlet milik tenant.
 *
 * Keamanan dan input:
 * - CSRF: wajib lolos `assertSameOriginRequest`.
 * - RBAC: wajib login sebagai `owner` (`requireRole(["owner"])`).
 * - Body JSON (`Content-Type: application/json`), divalidasi `createUserSchema`:
 *   - `name`: string 2..160 karakter setelah trim (wajib).
 *   - `email`: alamat email valid (wajib, unik global dan dinormalisasi huruf kecil).
 *   - `password`: kata sandi sesuai aturan `passwordCreateSchema` (wajib).
 *   - `role`: peran staf sesuai `STAFF_ROLES` (wajib).
 *   - `outletIds`: daftar UUID outlet milik tenant (opsional; kosong = outlet aktif pertama).
 *
 * Kode status dan bentuk respons:
 * - `201 Created`: `{ user: StaffUserDto }` (tanpa `passwordHash`).
 * - `400 Bad Request`: `Content-Type` salah, JSON rusak, validasi Zod gagal, atau
 *   ada ID outlet tidak ditemukan/lintas tenant.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin, role bukan `owner`, atau outlet lintas tenant.
 * - `409 Conflict`: email sudah terdaftar.
 * - `500 Internal Server Error`: kegagalan server tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan body JSON.
 * @returns `NextResponse` JSON berisi `{ user }` yang baru dibuat atau error terstandar.
 */
export async function POST(request: NextRequest) {
  try {
    // Tolak permintaan lintas origin lebih awal sebelum menyentuh sesi maupun DB.
    assertSameOriginRequest(request);
    const session = await requireRole(["owner"]);
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    const input = await parseJsonBody(request, createUserSchema);
    // Delegasikan cek email unik, validasi outlet, hashing password, insert, dan audit ke service.
    const user = await createUser(ctx, input);
    return NextResponse.json({ user }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}