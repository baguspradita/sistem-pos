/**
 * @file item-image.ts
 * Helper penyimpanan foto produk (item katalog) di atas layer storage hibrida.
 *
 * Cara kerja penyimpanan:
 * - Memakai `object-storage.ts` sehingga otomatis berjalan di disk lokal maupun
 *   S3-compatible (Backblaze B2 / Cloudflare R2) sesuai env `STORAGE_DRIVER`.
 * - Format key seragam: `tenants/<tenantId>/items/<itemId>.<ext>` agar data tiap
 *   tenant terisolasi rapi dan mudah dipindai oleh `orphan-cleanup.ts`.
 * - Saat gambar baru diunggah, ekstensi lama yang berbeda otomatis dihapus sehingga
 *   setiap item hanya memiliki maksimal satu file aktif.
 * - Saat dibaca, magic bytes dicek ulang agar file yang isinya tidak sesuai ekstensi
 *   tidak pernah dikirim ke klien dengan MIME type yang salah.
 */
import {
  MAX_ITEM_IMAGE_BYTES,
  MAX_ITEM_IMAGE_MB,
} from "@/lib/constants/limits";
import {
  assertValidStorageUuid,
  detectImageFormat,
  SUPPORTED_IMAGE_EXTENSIONS,
  validateImageUpload,
  type ImageExtension,
} from "@/lib/storage/image-validation";
import {
  deleteStorageObject,
  getStorageObject,
  putStorageObject,
} from "@/lib/storage/object-storage";

export { MAX_ITEM_IMAGE_BYTES, MAX_ITEM_IMAGE_MB };

/** Metadata foto produk yang berhasil disimpan ke storage. */
export interface SavedItemImage {
  ext: ImageExtension;
  mimeType: string;
  size: number;
  key: string;
  publicUrl: string | null;
}

/** Isi biner foto produk yang berhasil dibaca dan lolos verifikasi magic bytes. */
export interface ReadItemImage {
  buffer: Buffer;
  mimeType: string;
  ext: ImageExtension;
}

// Cache 1 tahun (immutable) aman dipakai bila URL klien menyertakan parameter versi saat file berganti.
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

/**
 * Menyusun key objek foto item dengan isolasi folder per tenant.
 *
 * @param tenantId UUID tenant (sudah dinormalisasi ke huruf kecil).
 * @param itemId UUID item katalog (sudah dinormalisasi ke huruf kecil).
 * @param ext Ekstensi gambar yang sudah tervalidasi.
 * @returns Key relatif seperti `tenants/<tenantId>/items/<itemId>.webp`.
 */
function buildItemImageKey(
  tenantId: string,
  itemId: string,
  ext: ImageExtension,
): string {
  return `tenants/${tenantId}/items/${itemId}.${ext}`;
}

/**
 * Memvalidasi lalu menyimpan foto produk ke storage aktif, kemudian menghapus
 * file lama dengan ekstensi berbeda (mis. `.png` lama saat diganti `.webp`).
 *
 * @param tenantId UUID usaha pemilik item.
 * @param itemId UUID item katalog.
 * @param buffer Isi biner gambar yang akan disimpan.
 * @returns Metadata gambar tersimpan (`key`, `publicUrl`, ukuran, ekstensi, MIME type).
 * @throws {ValidationError} Jika UUID atau isi gambar tidak valid.
 */
export async function saveItemImage(
  tenantId: string,
  itemId: string,
  buffer: Buffer,
): Promise<SavedItemImage> {
  const normalizedTenantId = assertValidStorageUuid(tenantId, "ID usaha");
  const normalizedItemId = assertValidStorageUuid(itemId, "ID item");
  // Validasi ukuran dan magic bytes sebelum menulis ke disk atau mengirim ke S3.
  const format = validateImageUpload(
    buffer,
    MAX_ITEM_IMAGE_BYTES,
    `${MAX_ITEM_IMAGE_MB} MB`,
  );

  const stored = await putStorageObject({
    key: buildItemImageKey(normalizedTenantId, normalizedItemId, format.ext),
    body: buffer,
    contentType: format.mimeType,
    cacheControl: IMMUTABLE_CACHE_CONTROL,
  });

  // Hapus file dengan ekstensi lain agar tidak menyisakan file yatim (orphan) untuk item yang sama.
  for (const otherExt of SUPPORTED_IMAGE_EXTENSIONS) {
    if (otherExt !== format.ext) {
      await deleteStorageObject({
        key: buildItemImageKey(normalizedTenantId, normalizedItemId, otherExt),
      });
    }
  }

  return {
    ext: format.ext,
    mimeType: format.mimeType,
    size: buffer.byteLength,
    key: stored.key,
    publicUrl: stored.publicUrl,
  };
}

/**
 * Membaca foto produk dari storage dengan mencoba setiap ekstensi yang didukung.
 *
 * @param tenantId UUID usaha pemilik item.
 * @param itemId UUID item katalog.
 * @returns Buffer dan MIME type terverifikasi, atau `null` bila tidak ditemukan atau tidak valid.
 */
export async function readItemImage(
  tenantId: string,
  itemId: string,
): Promise<ReadItemImage | null> {
  const normalizedTenantId = assertValidStorageUuid(tenantId, "ID usaha");
  const normalizedItemId = assertValidStorageUuid(itemId, "ID item");

  for (const ext of SUPPORTED_IMAGE_EXTENSIONS) {
    const stored = await getStorageObject({
      key: buildItemImageKey(normalizedTenantId, normalizedItemId, ext),
      maxBytes: MAX_ITEM_IMAGE_BYTES,
    });
    if (!stored || stored.buffer.byteLength === 0) {
      continue;
    }

    // Verifikasi ulang magic bytes agar file palsu tidak pernah dikirim dengan MIME type yang keliru.
    const detected = detectImageFormat(stored.buffer);
    if (!detected || detected.ext !== ext) {
      continue;
    }

    return {
      buffer: stored.buffer,
      mimeType: detected.mimeType,
      ext: detected.ext,
    };
  }

  return null;
}

/**
 * Menghapus semua kemungkinan varian ekstensi foto produk secara idempoten.
 *
 * @param tenantId UUID usaha pemilik item.
 * @param itemId UUID item katalog.
 */
export async function deleteItemImage(
  tenantId: string,
  itemId: string,
): Promise<void> {
  const normalizedTenantId = assertValidStorageUuid(tenantId, "ID usaha");
  const normalizedItemId = assertValidStorageUuid(itemId, "ID item");

  for (const ext of SUPPORTED_IMAGE_EXTENSIONS) {
    await deleteStorageObject({
      key: buildItemImageKey(normalizedTenantId, normalizedItemId, ext),
    });
  }
}
