/**
 * @file src/app/api/items/[id]/image/route.ts
 * Route Handler API Foto Item Katalog
 * (`GET`, `POST`, `DELETE /api/items/:id/image`).
 *
 * File ini menggunakan segmen dinamis `[id]` pada Next.js 16 App Router.
 * Seluruh handler melakukan `await context.params` lalu memvalidasi `id` sebagai UUID
 * memakai `parseUuidParam` sebelum memeriksa kepemilikan item di tenant aktif.
 *
 * Ringkasan alur keamanan dan pemrosesan:
 * - `GET`: dapat diakses role berizin `items:view` (`owner` dan `cashier`). Gambar dikirim
 *   ulang dengan header keamanan (`X-Content-Type-Options: nosniff`,
 *   `Content-Security-Policy: sandbox`, `Cache-Control: private, max-age=3600`).
 * - `POST`: dilindungi cek CSRF same-origin, khusus role `owner`, menerima unggahan
 *   `multipart/form-data` maks 2 MB, mengoptimasi gambar lewat `sharp` (`optimizeItemImage`),
 *   menyimpannya ke storage hibrida (lokal/S3), lalu memperbarui `imageUrl` di DB.
 * - `DELETE`: dilindungi cek CSRF same-origin, khusus role `owner`, menghapus file gambar
 *   lintas ekstensi secara idempoten lalu mengosongkan `imageUrl` menjadi `null`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  extractRequestAuditMeta,
  handleApiError,
  parseUuidParam,
} from "@/lib/http/api-response";
import { optimizeItemImage } from "@/lib/storage/image-optimizer";
import {
  deleteItemImage,
  MAX_ITEM_IMAGE_BYTES,
  MAX_ITEM_IMAGE_MB,
  readItemImage,
  saveItemImage,
} from "@/lib/storage/item-image";
import { MAX_ITEM_IMAGE_URL_LENGTH } from "@/lib/validators/catalog";
import {
  assertItemExistsForTenant,
  updateItemImageUrl,
} from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

// Tambahan ruang 64 KB di atas batas file 2 MB untuk boundary dan header multipart/form-data.
const MAX_MULTIPART_REQUEST_BYTES = MAX_ITEM_IMAGE_BYTES + 64 * 1024;

/**
 * Mengambil dan melakukan streaming biner foto item milik tenant yang sedang login.
 *
 * Keamanan dan header respons:
 * - Wajib login (`requireAuth`); kepemilikan item dan izin `items:view` dicek via
 *   `assertItemExistsForTenant`.
 * - Path param `id`: UUID item (diambil via `await context.params`).
 * - `readItemImage` memverifikasi ulang magic bytes file sebelum dikirim ke browser.
 * - Header `X-Content-Type-Options: nosniff` mencegah MIME sniffing.
 * - Header `Content-Security-Policy: sandbox` mengisolasi file jika dibuka langsung di tab baru
 *   agar tidak bisa mengeksekusi skrip di origin aplikasi.
 * - Header `Cache-Control: private, max-age=3600` mengizinkan cache browser pribadi 1 jam
 *   (tidak disimpan CDN/proxy publik karena datanya terikat sesi tenant).
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: biner gambar dengan `Content-Type` dan `Content-Length` sesuai file terverifikasi.
 * - `400 Bad Request`: `id` bukan UUID valid.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: tidak memiliki izin `items:view`.
 * - `404 Not Found`: item tidak ditemukan di tenant ini atau foto belum tersedia.
 * - `500 Internal Server Error`: kegagalan server/storage tak terduga.
 *
 * @param _request Objek permintaan Next.js (tidak dipakai karena input hanya path param `id`).
 * @param context Konteks rute dinamis Next.js 16 berisi `params` berbentuk `Promise<{ id: string }>`.
 * @returns `NextResponse` berisi byte gambar beserta header keamanan atau JSON error terstandar.
 */
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    // 1. Autentikasi: pastikan pengguna login sebelum mengakses file privat tenant.
    const session = await requireAuth();
    // 2. Konvensi Next.js 16: await `context.params` lalu validasi format UUID `id`.
    const { id } = await context.params;
    const itemId = parseUuidParam(id, "ID item tidak valid.");
    // 3. Pastikan item benar-benar ada dan milik tenant aktif (izin `items:view`).
    const ctx = toTenantContext(session);
    const existing = await assertItemExistsForTenant(ctx, itemId);

    // 4. Baca file dari storage aktif sekaligus verifikasi ulang magic bytes gambar.
    const image = await readItemImage(session.tenantId, existing.id);
    if (!image) {
      throw new NotFoundError("Foto item belum tersedia.");
    }

    // 5. Stream biner gambar dengan `Uint8Array` dan header sandbox anti-XSS/MIME-sniffing.
    return new NextResponse(new Uint8Array(image.buffer), {
      status: 200,
      headers: {
        "Content-Type": image.mimeType,
        "Content-Length": String(image.buffer.length),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
        "Cache-Control": "private, max-age=3600",
        "Vary": "Cookie",
      },
    });
  } catch (error) {
    // 6. Pemetaan error terpusat ke status HTTP dan format JSON terstandar.
    return handleApiError(error);
  }
}

/**
 * Mengunggah atau mengganti foto item katalog aktif milik tenant.
 *
 * Keamanan dan input:
 * - Wajib lulus pemeriksaan CSRF same-origin dan memiliki role `owner`.
 * - Path param `id`: UUID item aktif milik tenant (`requireActive: true`).
 * - Header `Content-Type` wajib `multipart/form-data`.
 * - Header `Content-Length` (jika dikirim) dicek cepat terhadap `MAX_MULTIPART_REQUEST_BYTES`
 *   agar payload raksasa langsung ditolak sebelum `request.formData()`.
 * - Field form `file`: wajib berupa `File` non-kosong dengan ukuran maks `MAX_ITEM_IMAGE_BYTES` (2 MB).
 * - Gambar dioptimasi via `optimizeItemImage` (validasi magic bytes, strip EXIF, resize/WebP),
 *   lalu disimpan ke storage. Query `?v=<timestamp>` dipakai sebagai cache-buster URL.
 * - Jika `publicUrl` berversi melebihi `MAX_ITEM_IMAGE_URL_LENGTH`, file yang terlanjur disimpan
 *   akan dihapus kembali (best-effort rollback) sebelum melempar `ValidationError`.
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ itemId, imageUrl, mimeType, size }`.
 * - `400 Bad Request`: `id` bukan UUID, bukan `multipart/form-data`, file kosong/terlalu besar,
 *   isi file bukan gambar valid, atau `publicUrl` melebihi batas panjang kolom DB.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin atau role bukan `owner`.
 * - `404 Not Found`: item tidak ditemukan atau sudah dinonaktifkan.
 * - `500 Internal Server Error`: kegagalan server/storage tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin/content-type dan body multipart.
 * @param context Konteks rute dinamis Next.js 16 berisi `params` berbentuk `Promise<{ id: string }>`.
 * @returns `NextResponse` JSON berisi metadata foto item tersimpan atau detail error terstandar.
 */
export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    // 1. Perlindungan CSRF: tolak permintaan unggah lintas origin sebelum membaca sesi/body.
    assertSameOriginRequest(request);
    // 2. Autentikasi dan RBAC: hanya role owner yang boleh mengunggah foto item.
    const session = await requireRole(["owner"]);
    // 3. Konvensi Next.js 16: await `context.params` lalu validasi UUID item.
    const { id } = await context.params;
    const itemId = parseUuidParam(id, "ID item tidak valid.");
    // 4. Pastikan item ada, milik tenant aktif, dan masih aktif sebelum memproses file.
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    const existing = await assertItemExistsForTenant(ctx, itemId, {
      requireActive: true,
    });

    // 5. Pastikan Content-Type berupa multipart/form-data (abaikan parameter `; boundary=...`).
    const contentType = request.headers.get("content-type");
    const mimeType = contentType?.split(";")[0]?.trim().toLowerCase();
    if (mimeType !== "multipart/form-data") {
      throw new ValidationError(
        "Format unggahan harus berupa multipart/form-data.",
      );
    }

    // 6. Tolak lebih awal berdasarkan Content-Length agar server tidak mem-parse payload berlebih.
    const contentLengthHeader = request.headers.get("content-length")?.trim();
    if (contentLengthHeader && /^\d+$/.test(contentLengthHeader)) {
      const contentLength = Number.parseInt(contentLengthHeader, 10);
      if (
        Number.isSafeInteger(contentLength) &&
        contentLength > MAX_MULTIPART_REQUEST_BYTES
      ) {
        throw new ValidationError(
          `Ukuran file foto item maksimal ${MAX_ITEM_IMAGE_MB} MB.`,
        );
      }
    }

    // 7. Parse body multipart dengan aman dan petakan kegagalan parsing menjadi HTTP 400.
    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      throw new ValidationError("Data unggahan foto item tidak valid.");
    }

    // 8. Validasi keberadaan, non-kosong, dan batas ukuran field `file`.
    const file = formData.get("file");
    if (!(file instanceof File)) {
      throw new ValidationError("File foto item wajib diunggah.");
    }
    if (file.size === 0) {
      throw new ValidationError("File foto item tidak boleh kosong.");
    }
    if (file.size > MAX_ITEM_IMAGE_BYTES) {
      throw new ValidationError(
        `Ukuran file foto item maksimal ${MAX_ITEM_IMAGE_MB} MB.`,
      );
    }

    // 9. Konversi ke Buffer, optimasi/validasi magic bytes, lalu simpan ke storage hibrida.
    const buffer = Buffer.from(await file.arrayBuffer());
    const optimized = await optimizeItemImage(buffer);
    const saved = await saveItemImage(
      session.tenantId,
      existing.id,
      optimized.buffer,
    );

    // 10. Bentuk URL berversi (`?v=...`) untuk cache-busting; rollback file jika URL publik kepanjangan.
    const version = Date.now();
    let imageUrl: string;
    if (saved.publicUrl !== null) {
      const versioned = `${saved.publicUrl}?v=${version}`;
      if (versioned.length > MAX_ITEM_IMAGE_URL_LENGTH) {
        await deleteItemImage(session.tenantId, existing.id).catch(
          () => undefined,
        );
        throw new ValidationError(
          `URL publik foto item melebihi batas maksimal ${MAX_ITEM_IMAGE_URL_LENGTH} karakter.`,
        );
      }
      imageUrl = versioned;
    } else {
      // Driver lokal tanpa publicUrl dilayani kembali melalui endpoint GET ini.
      imageUrl = `/api/items/${existing.id}/image?v=${version}`;
    }

    // 11. Simpan URL terbaru ke kolom `items.image_url` beserta catatan audit log.
    await updateItemImageUrl(ctx, existing.id, imageUrl);

    // 12. Kembalikan ringkasan hasil unggahan dengan status 200 OK.
    return NextResponse.json(
      {
        itemId: existing.id,
        imageUrl,
        mimeType: saved.mimeType,
        size: saved.size,
      },
      { status: 200 },
    );
  } catch (error) {
    // 13. Pemetaan error terpusat ke respons JSON `{ error, code }`.
    return handleApiError(error);
  }
}

/**
 * Menghapus foto item katalog aktif dari storage dan mengosongkan `imageUrl` di database.
 *
 * Keamanan dan perilaku:
 * - Wajib lulus pemeriksaan CSRF same-origin dan memiliki role `owner`.
 * - Path param `id`: UUID item aktif milik tenant (`requireActive: true`).
 * - Penghapusan file di storage bersifat idempoten (aman walau file fisiknya sudah tidak ada).
 *
 * Kode status dan bentuk respons:
 * - `200 OK`: `{ itemId, imageUrl: null }`.
 * - `400 Bad Request`: `id` bukan UUID valid.
 * - `401 Unauthorized`: belum login atau sesi tidak valid.
 * - `403 Forbidden`: gagal cek CSRF same-origin atau role bukan `owner`.
 * - `404 Not Found`: item tidak ditemukan atau sudah dinonaktifkan.
 * - `500 Internal Server Error`: kegagalan server/storage tak terduga.
 *
 * @param request Objek permintaan Next.js berisi header origin untuk validasi CSRF.
 * @param context Konteks rute dinamis Next.js 16 berisi `params` berbentuk `Promise<{ id: string }>`.
 * @returns `NextResponse` JSON berisi `{ itemId, imageUrl: null }` atau detail error terstandar.
 */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    // 1. Perlindungan CSRF: pastikan request penghapusan datang dari origin yang sama.
    assertSameOriginRequest(request);
    // 2. Autentikasi dan RBAC: hanya role owner yang boleh menghapus foto item.
    const session = await requireRole(["owner"]);
    // 3. Konvensi Next.js 16: await `context.params` lalu validasi UUID item.
    const { id } = await context.params;
    const itemId = parseUuidParam(id, "ID item tidak valid.");
    // 4. Pastikan item ada, milik tenant aktif, dan masih berstatus aktif.
    const ctx = toTenantContext(session, extractRequestAuditMeta(request));
    const existing = await assertItemExistsForTenant(ctx, itemId, {
      requireActive: true,
    });

    // 5. Hapus seluruh varian ekstensi file di storage lalu set `imageUrl` ke null + audit log.
    await deleteItemImage(session.tenantId, existing.id);
    await updateItemImageUrl(ctx, existing.id, null);

    // 6. Konfirmasi penghapusan dengan status 200 OK dan `imageUrl: null`.
    return NextResponse.json(
      { itemId: existing.id, imageUrl: null },
      { status: 200 },
    );
  } catch (error) {
    // 7. Pemetaan error terpusat ke status HTTP dan format JSON terstandar.
    return handleApiError(error);
  }
}
