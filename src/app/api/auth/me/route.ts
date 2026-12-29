/**
 * @file route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `GET /api/auth/me`.
 * Mengembalikan identitas pengguna dan usaha (tenant) yang sedang login berdasarkan
 * sesi aktif di cookie HTTP-only.
 */
import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { handleApiError } from "@/lib/http/api-response";

/**
 * Mengambil ringkasan sesi pengguna aktif tanpa membuka kolom sensitif.
 *
 * - Autentikasi: wajib login (`requireAuth`, berlaku untuk semua peran aktif).
 * - CSRF: tidak diperlukan karena metode `GET` bersifat baca-saja.
 * - Respons sukses `200`: `{ user: { id, tenantId, name, email, role }, tenant: { id, name, timezone } }`.
 * - Error via `handleApiError`: `401` (belum login atau sesi dicabut/kedaluwarsa), `500`.
 *
 * @returns Respons JSON berisi identitas pengguna dan usaha aktif, atau respons error.
 */
export async function GET() {
  try {
    // Memverifikasi cookie JWT dan status pencabutan sesi di database sebelum lanjut.
    const session = await requireAuth();
    return NextResponse.json(
      {
        user: {
          id: session.userId,
          tenantId: session.tenantId,
          name: session.name,
          email: session.email,
          role: session.role,
        },
        tenant: {
          id: session.tenantId,
          name: session.tenantName,
          timezone: session.timezone,
        },
      },
      { status: 200 },
    );
  } catch (error) {
    // Ubah `AuthError` (401) atau error tak terduga (500) menjadi format JSON konsisten.
    return handleApiError(error);
  }
}