/**
 * @file route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `POST /api/auth/logout`.
 * Mencatat audit log keluar (bila sesi masih ada), mencabut sesi di database,
 * dan menghapus cookie sesi `pos_session` dari browser klien.
 */
import { NextResponse, type NextRequest } from "next/server";
import { db } from "@/db";
import { getSession, revokeCurrentSession } from "@/lib/auth/session";
import {
  assertSameOriginRequest,
  extractClientIp,
  handleApiError,
} from "@/lib/http/api-response";
import { recordAuditLog } from "@/services/audit.service";

/**
 * Mengakhiri sesi pengguna saat ini (idempoten bila cookie sudah kosong/kedaluwarsa).
 *
 * - Autentikasi: opsional (`getSession()` dipakai hanya untuk audit log, bukan syarat gagal).
 * - CSRF: wajib lolos `assertSameOriginRequest` agar situs lain tidak bisa memaksa logout.
 * - Payload: tidak memerlukan body JSON.
 * - Respons sukses `200`: `{ success: true }` disertai penghapusan cookie `pos_session`.
 * - Error via `handleApiError`: `403` (origin lintas situs), `500` (error server).
 *
 * @param request Objek permintaan HTTP `NextRequest` untuk cek origin serta metadata audit.
 * @returns Respons JSON `{ success: true }` atau error terstandar.
 */
export async function POST(request: NextRequest) {
  try {
    // Perlindungan CSRF: pastikan mutasi logout berasal dari origin aplikasi yang sama.
    assertSameOriginRequest(request);

    // Audit log dibungkus try/catch terpisah agar gangguan DB audit tidak membatalkan logout.
    try {
      const session = await getSession();
      if (session) {
        await recordAuditLog(db, {
          tenantId: session.tenantId,
          actorId: session.userId,
          actorNameSnapshot: session.name,
          actorRole: session.role,
          ipAddress: extractClientIp(request),
          userAgent: request.headers.get("user-agent"),
          action: "auth.logout",
          entityType: "user",
          entityId: session.userId,
          afterValue: {
            email: session.email,
            role: session.role,
          },
        });
      }
    } catch (error) {
      console.error("Failed to record logout audit log:", error);
    }

    // Tandai sesi `revokedAt` di tabel `user_sessions` lalu timpa cookie dengan `maxAge: 0`.
    await revokeCurrentSession();
    return NextResponse.json({ success: true }, { status: 200 });
  } catch (error) {
    // Petakan exception ke respons JSON standar tanpa membocorkan detail internal server.
    return handleApiError(error);
  }
}