/**
 * @file src/app/api/tenant/qris/route.ts
 * Route Handler Next.js 16 App Router untuk endpoint `GET`, `POST`, dan
 * `DELETE /api/tenant/qris`.
 *
 * Menangani pengiriman (streaming) aman gambar QRIS statis usaha, unggah beserta
 * validasi/optimasi gambar, serta penghapusan QRIS milik tenant aktif dari storage
 * lokal atau object storage S3.
 */
import { NextResponse, type NextRequest } from "next/server";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import { MAX_TENANT_QRIS_MB } from "@/lib/constants/limits";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
} from "@/lib/http/api-response";
import { decodeQrisFromImageBuffer } from "@/lib/qris/decode-image";
import { optimizeTenantQrisImage } from "@/lib/storage/image-optimizer";
import {
  deleteTenantQris,
  MAX_TENANT_QRIS_BYTES,
  readTenantQris,
  saveTenantQris,
} from "@/lib/storage/tenant-qris";
import { updateTenantSettingsSchema } from "@/lib/validators/auth";
import { updateTenantSettings } from "@/services/tenant.service";
import { toTenantContext } from "@/services/tenant-context";

// Tambahan 64 KB untuk boundary/header multipart di luar batas ukuran file 2 MB.
const MAX_MULTIPART_REQUEST_BYTES = MAX_TENANT_QRIS_BYTES + 64 * 1024;
/** Batas panjang kolom `qrisImageUrl` di database dan validator pengaturan tenant. */
const MAX_QRIS_URL_LENGTH = 512;

/**
 * Mengirim file biner gambar QRIS milik tenant aktif dengan header keamanan streaming.
 *
 * Autentikasi, RBAC, dan CSRF:
 * - Wajib login (`requireAuth`); dapat diakses seluruh peran dalam tenant (termasuk kasir
 *   saat menampilkan QRIS di checkout).
 * - Tidak memerlukan cek CSRF karena metode baca (`GET`).
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: stream biner gambar (`Content-Type` sesuai file) dilengkapi
 *   `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`, dan
 *   `Cache-Control: private, max-age=3600`.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `404 Not Found`: gambar QRIS usaha belum tersedia.
 * - `500 Internal Server Error`: kegagalan server atau storage tak terduga.
 *
 * @returns `NextResponse` berisi byte gambar QRIS atau JSON error terstandar.
 */
export async function GET() {
  try {
    const session = await requireAuth();
    const qris = await readTenantQris(session.tenantId);
    if (!qris) {
      throw new NotFoundError("Gambar QRIS usaha belum tersedia.");
    }

    // Stream buffer sebagai Uint8Array dengan header anti-MIME-sniffing dan CSP sandbox.
    return new NextResponse(new Uint8Array(qris.buffer), {
      status: 200,
      headers: {
        "Content-Type": qris.mimeType,
        "Content-Length": String(qris.buffer.length),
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
 * Mengunggah, mengoptimalkan, membaca payload EMVCo, dan menyimpan gambar QRIS usaha
 * lalu memperbarui `qrisImageUrl` serta `qrisPayload`.
 *
 * Keamanan dan input:
 * - CSRF: wajib lolos `assertSameOriginRequest`.
 * - RBAC: wajib login sebagai `owner` (`requireRole(["owner"])`).
 * - Payload: `multipart/form-data` dengan field `file` tidak kosong maks `MAX_TENANT_QRIS_MB` MB.
 * - Rollback file: bila URL publik melebihi batas atau update DB gagal, file yang baru
 *   diunggah langsung dihapus agar tidak meninggalkan aset yatim (*orphan*).
 * - Keamanan QRIS dinamis: bila gambar baru tidak terbaca atau bukan EMVCo valid,
 *   `qrisPayload` dikosongkan ke `null` agar payload merchant lama tidak ikut terpakai.
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ qrisImageUrl, mimeType, size, settings, qrisDecodeStatus, qrisDecodeError, qrisMerchant }`
 *   (URL dilengkapi `?v=<timestamp>` pemecah cache).
 * - `400 Bad Request`: header bukan multipart, ukuran melebihi batas, file kosong/hilang,
 *   format gambar ditolak, atau panjang URL publik melebihi `MAX_QRIS_URL_LENGTH`.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin atau role bukan `owner`.
 * - `500 Internal Server Error`: kegagalan storage atau database tak terduga.
 *
 * @param request Objek permintaan Next.js bertipe `multipart/form-data`.
 * @returns `NextResponse` JSON berisi metadata QRIS, `settings`, dan status decode, atau error terstandar.
 */
export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner"]);

    // Cek MIME header sebelum `request.formData()` agar payload non-multipart langsung ditolak.
    const contentType = request.headers.get("content-type");
    const mimeType = contentType?.split(";")[0]?.trim().toLowerCase();
    if (mimeType !== "multipart/form-data") {
      throw new ValidationError(
        "Format unggahan harus berupa multipart/form-data.",
      );
    }

    // Tolak payload berlebih lebih awal lewat Content-Length sebelum buffer dibaca ke memori.
    const contentLengthHeader = request.headers.get("content-length")?.trim();
    if (contentLengthHeader && /^\d+$/.test(contentLengthHeader)) {
      const contentLength = Number.parseInt(contentLengthHeader, 10);
      if (
        Number.isSafeInteger(contentLength) &&
        contentLength > MAX_MULTIPART_REQUEST_BYTES
      ) {
        throw new ValidationError(
          `Ukuran file gambar QRIS maksimal ${MAX_TENANT_QRIS_MB} MB.`,
        );
      }
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      throw new ValidationError("Data unggahan gambar QRIS tidak valid.");
    }

    // Validasi ulang keberadaan dan ukuran file asli karena Content-Length dapat dihilangkan klien.
    const file = formData.get("file");
    if (!(file instanceof File)) {
      throw new ValidationError("File gambar QRIS wajib diunggah.");
    }
    if (file.size === 0) {
      throw new ValidationError("File gambar QRIS tidak boleh kosong.");
    }
    if (file.size > MAX_TENANT_QRIS_BYTES) {
      throw new ValidationError(
        `Ukuran file gambar QRIS maksimal ${MAX_TENANT_QRIS_MB} MB.`,
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const optimized = await optimizeTenantQrisImage(buffer);
    // Decode dari buffer asli sebelum kompresi WebP agar kontras modul QR tetap tajam.
    const decodeResult = await decodeQrisFromImageBuffer(buffer);
    const saved = await saveTenantQris(session.tenantId, optimized.buffer);

    // Query `?v=<timestamp>` memaksa browser memuat ulang gambar QRIS terbaru setelah diganti.
    const version = Date.now();
    let qrisImageUrl: string;
    if (saved.publicUrl !== null) {
      const versioned = `${saved.publicUrl}?v=${version}`;
      if (versioned.length > MAX_QRIS_URL_LENGTH) {
        // Bersihkan file baru agar tidak tertinggal sebagai aset orphan saat URL ditolak.
        await deleteTenantQris(session.tenantId).catch(() => undefined);
        throw new ValidationError(
          `URL publik gambar QRIS melebihi batas maksimal ${MAX_QRIS_URL_LENGTH} karakter.`,
        );
      }
      qrisImageUrl = versioned;
    } else {
      qrisImageUrl = `/api/tenant/qris?v=${version}`;
    }

    // Kosongkan qrisPayload saat gambar baru gagal didecode agar payload merchant lama tidak tertinggal.
    const qrisPayload =
      decodeResult.status === "decoded" ? decodeResult.payload : null;

    let settings;
    try {
      settings = await updateTenantSettings(
        toTenantContext(session, extractRequestAuditMeta(request)),
        updateTenantSettingsSchema.parse({ qrisImageUrl, qrisPayload }),
      );
    } catch (error) {
      // Hapus file baru bila pembaruan pengaturan DB gagal agar storage dan DB tetap sinkron.
      await deleteTenantQris(session.tenantId).catch(() => undefined);
      throw error;
    }

    return NextResponse.json(
      {
        qrisImageUrl,
        mimeType: saved.mimeType,
        size: saved.size,
        settings,
        qrisDecodeStatus: decodeResult.status,
        qrisDecodeError:
          decodeResult.status === "invalid_emvco" ? decodeResult.error : null,
        qrisMerchant:
          decodeResult.status === "decoded" ? decodeResult.info : null,
      },
      { status: 200 },
    );
  } catch (error) {
    return handleApiError(error);
  }
}

/**
 * Menghapus file gambar QRIS dari storage dan mengosongkan `qrisImageUrl` serta `qrisPayload` di database.
 *
 * Keamanan dan input:
 * - CSRF: wajib lolos `assertSameOriginRequest`.
 * - RBAC: wajib login sebagai `owner` (`requireRole(["owner"])`).
 * - Payload: tidak memerlukan body.
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ qrisImageUrl: null, qrisPayload: null }`.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin atau role bukan `owner`.
 * - `404 Not Found`: data tenant tidak ditemukan saat memperbarui pengaturan.
 * - `500 Internal Server Error`: kegagalan storage atau server tak terduga.
 *
 * @param request Objek permintaan Next.js untuk verifikasi origin CSRF.
 * @returns `NextResponse` JSON `{ qrisImageUrl: null, qrisPayload: null }` atau error terstandar.
 */
export async function DELETE(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner"]);

    await deleteTenantQris(session.tenantId);
    await updateTenantSettings(
      toTenantContext(session, extractRequestAuditMeta(request)),
      updateTenantSettingsSchema.parse({
        qrisImageUrl: null,
        qrisPayload: null,
      }),
    );

    return NextResponse.json(
      { qrisImageUrl: null, qrisPayload: null },
      { status: 200 },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
