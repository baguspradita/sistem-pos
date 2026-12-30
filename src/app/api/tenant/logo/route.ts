/**
 * @file route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `GET`, `POST`, dan `DELETE /api/tenant/logo`.
 * Menangani pengiriman (streaming) aman, unggah + optimasi gambar, serta penghapusan
 * logo usaha milik tenant yang tersimpan di disk lokal atau object storage S3.
 */
import { NextResponse, type NextRequest } from "next/server";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import { MAX_TENANT_LOGO_KB } from "@/lib/constants/limits";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
} from "@/lib/http/api-response";
import { optimizeTenantLogoImage } from "@/lib/storage/image-optimizer";
import {
  deleteTenantLogo,
  MAX_TENANT_LOGO_BYTES,
  readTenantLogo,
  saveTenantLogo,
} from "@/lib/storage/tenant-logo";
import { updateTenantSettingsSchema } from "@/lib/validators/auth";
import { updateTenantSettings } from "@/services/tenant.service";
import { toTenantContext } from "@/services/tenant-context";

// Tambahan 64 KB untuk boundary/header multipart di luar batas file 512 KB.
const MAX_MULTIPART_REQUEST_BYTES = MAX_TENANT_LOGO_BYTES + 64 * 1024;
/** Batas panjang kolom `logoUrl` di database dan validator `updateTenantSettingsSchema`. */
const MAX_LOGO_URL_LENGTH = 512;

/**
 * Mengirim file biner logo usaha milik tenant aktif dengan header keamanan streaming.
 *
 * - Autentikasi: wajib login (`requireAuth`, tersedia bagi semua peran dalam tenant).
 * - CSRF: tidak diperlukan untuk metode baca `GET`.
 * - Respons sukses `200`: stream biner gambar (`image/png`, `image/jpeg`, atau `image/webp`)
 *   dengan `nosniff`, `Content-Security-Policy: sandbox`, dan cache privat 1 jam.
 * - Error via `handleApiError`: `401` (belum login), `404` (logo belum diunggah), `500`.
 *
 * @returns `NextResponse` berisi byte gambar logo atau JSON error terstandar.
 */
export async function GET() {
  try {
    const session = await requireAuth();
    const logo = await readTenantLogo(session.tenantId);
    if (!logo) {
      throw new NotFoundError("Logo usaha belum tersedia.");
    }

    // Kirim buffer sebagai Uint8Array dengan header anti-MIME-sniffing dan sandbox CSP.
    return new NextResponse(new Uint8Array(logo.buffer), {
      status: 200,
      headers: {
        "Content-Type": logo.mimeType,
        "Content-Length": String(logo.buffer.length),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
        "Cache-Control": "private, max-age=3600",
        "Vary": "Cookie",
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * Mengunggah, mengoptimalkan, menyimpan file logo usaha, lalu memperbarui `logoUrl` di DB.
 *
 * - Autentikasi & RBAC: wajib login sebagai `owner` (`requireRole(["owner"])`).
 * - CSRF: wajib lolos `assertSameOriginRequest`.
 * - Payload: `multipart/form-data` dengan field `file` non-kosong maks `MAX_TENANT_LOGO_KB` KB.
 * - Respons sukses `200`: `{ logoUrl }` (dilengkapi query `?v=<timestamp>` pemecah cache).
 * - Error via `handleApiError`: `400` (format/ukuran/file/URL tidak valid), `401`, `403`, `500`.
 *
 * @param request Objek permintaan HTTP `NextRequest` bertipe `multipart/form-data`.
 * @returns Respons JSON berisi `logoUrl` terbaru atau error terstandar.
 */
export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner"]);

    // Cek MIME header sebelum `request.formData()` agar payload bukan multipart langsung ditolak.
    const contentType = request.headers.get("content-type");
    const mimeType = contentType?.split(";")[0]?.trim().toLowerCase();
    if (mimeType !== "multipart/form-data") {
      throw new ValidationError(
        "Format unggahan harus berupa multipart/form-data.",
      );
    }

    // Saring ukuran request lebih awal lewat Content-Length sebelum buffer dibaca ke memori.
    const contentLengthHeader = request.headers.get("content-length")?.trim();
    if (contentLengthHeader && /^\d+$/.test(contentLengthHeader)) {
      const contentLength = Number.parseInt(contentLengthHeader, 10);
      if (
        Number.isSafeInteger(contentLength) &&
        contentLength > MAX_MULTIPART_REQUEST_BYTES
      ) {
        throw new ValidationError(
          `Ukuran file logo maksimal ${MAX_TENANT_LOGO_KB} KB.`,
        );
      }
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      throw new ValidationError("Data unggahan logo tidak valid.");
    }

    // Validasi ulang keberadaan dan ukuran file asli karena header Content-Length bisa dihilangkan.
    const file = formData.get("file");
    if (!(file instanceof File)) {
      throw new ValidationError("File logo wajib diunggah.");
    }
    if (file.size === 0) {
      throw new ValidationError("File logo tidak boleh kosong.");
    }
    if (file.size > MAX_TENANT_LOGO_BYTES) {
      throw new ValidationError(
        `Ukuran file logo maksimal ${MAX_TENANT_LOGO_KB} KB.`,
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const optimized = await optimizeTenantLogoImage(buffer);
    const saved = await saveTenantLogo(session.tenantId, optimized.buffer);

    // Tambahkan parameter versi `?v=` supaya browser memuat logo baru setelah file diganti.
    const version = Date.now();
    let logoUrl: string;
    if (saved.publicUrl !== null) {
      const versioned = `${saved.publicUrl}?v=${version}`;
      if (versioned.length > MAX_LOGO_URL_LENGTH) {
        // Hapus file yang baru disimpan agar tidak tertinggal sebagai aset orphan saat ditolak.
        await deleteTenantLogo(session.tenantId).catch(() => undefined);
        throw new ValidationError(
          `URL publik logo melebihi batas maksimal ${MAX_LOGO_URL_LENGTH} karakter.`,
        );
      }
      logoUrl = versioned;
    } else {
      logoUrl = `/api/tenant/logo?v=${version}`;
    }

    await updateTenantSettings(
      toTenantContext(session, extractRequestAuditMeta(request)),
      updateTenantSettingsSchema.parse({ logoUrl }),
    );

    return NextResponse.json({ logoUrl }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * Menghapus file logo usaha dari storage dan mengosongkan `logoUrl` di pengaturan tenant.
 *
 * - Autentikasi & RBAC: wajib login sebagai `owner`.
 * - CSRF: wajib lolos `assertSameOriginRequest`.
 * - Payload: tidak memerlukan body.
 * - Respons sukses `200`: `{ logoUrl: null }`.
 * - Error via `handleApiError`: `401`, `403`, `404`, `500`.
 *
 * @param request Objek permintaan HTTP `NextRequest` untuk validasi origin CSRF.
 * @returns Respons JSON `{ logoUrl: null }` atau error terstandar.
 */
export async function DELETE(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner"]);

    await deleteTenantLogo(session.tenantId);
    await updateTenantSettings(
      toTenantContext(session, extractRequestAuditMeta(request)),
      updateTenantSettingsSchema.parse({ logoUrl: null }),
    );

    return NextResponse.json({ logoUrl: null }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
