/**
 * @file tenant-logo.ts
 * Helper penyimpanan logo usaha (tenant) di atas layer storage hibrida.
 *
 * Cara kerja penyimpanan lokal vs S3:
 * - Di mode S3 (Backblaze B2 / Cloudflare R2), key objek memakai struktur
 *   `tenants/<tenantId>/logo.<ext>`.
 * - Di mode lokal, file disimpan terpisah di direktori `TENANT_LOGO_DIR`
 *   (default `<cwd>/storage/logos`) dengan nama datar `<tenantId>.<ext>` agar
 *   kompatibel dengan lokasi lama. Pemetaan ini diatur lewat `localBaseDir` dan
 *   `localRelativePath` saat memanggil `object-storage.ts`.
 * - Setiap simpan/baca selalu memvalidasi UUID tenant dan magic bytes file.
 */
import path from "node:path";
import {
  MAX_TENANT_LOGO_BYTES,
  MAX_TENANT_LOGO_KB,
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

export { MAX_TENANT_LOGO_BYTES };

/** Ekstensi logo tenant yang diizinkan (`png`, `jpg`, atau `webp`). */
export type TenantLogoExtension = ImageExtension;
/** MIME type logo tenant yang diizinkan sesuai allowlist. */
export type TenantLogoMimeType = "image/png" | "image/jpeg" | "image/webp";

/** Informasi format logo hasil deteksi magic bytes. */
export interface TenantLogoFormat {
  ext: TenantLogoExtension;
  contentType: TenantLogoMimeType;
}

/** Metadata logo tenant setelah berhasil disimpan ke storage. */
export interface SavedTenantLogo extends TenantLogoFormat {
  mimeType: TenantLogoMimeType;
  size: number;
  key: string;
  publicUrl: string | null;
}

/** Data logo tenant beserta buffer biner setelah diverifikasi saat pembacaan. */
export interface ReadTenantLogo extends TenantLogoFormat {
  mimeType: TenantLogoMimeType;
  buffer: Buffer;
}

// Header cache jangka panjang untuk aset yang diberi penanda versi di URL publik.
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

/**
 * Menentukan direktori absolut penyimpanan logo tenant pada mode disk lokal.
 * Menggunakan env `TENANT_LOGO_DIR` bila diset, selain itu `<cwd>/storage/logos`.
 *
 * @returns Path direktori absolut hasil `path.resolve`.
 */
export function resolveTenantLogoDir(): string {
  const configured = process.env.TENANT_LOGO_DIR?.trim();
  return path.resolve(
    configured && configured.length > 0
      ? configured
      : path.join(process.cwd(), "storage", "logos"),
  );
}

/**
 * Menyusun key objek logis logo tenant (digunakan pada S3 dan identifikasi cleanup).
 *
 * @param tenantId UUID tenant (sudah dinormalisasi ke huruf kecil).
 * @param ext Ekstensi file gambar.
 * @returns Key seperti `tenants/<tenantId>/logo.webp`.
 */
function buildTenantLogoKey(
  tenantId: string,
  ext: TenantLogoExtension,
): string {
  return `tenants/${tenantId}/logo.${ext}`;
}

/**
 * Mendeteksi format logo tenant berdasarkan magic bytes buffer.
 *
 * @param buffer Data biner file logo.
 * @returns Pasangan ekstensi dan `contentType`, atau `null` bila format tidak didukung.
 */
export function detectLogoFormat(buffer: Buffer): TenantLogoFormat | null {
  const format = detectImageFormat(buffer);
  if (!format) {
    return null;
  }
  return {
    ext: format.ext,
    contentType: format.mimeType as TenantLogoMimeType,
  };
}

/**
 * Memvalidasi dan menyimpan logo tenant, lalu menghapus file logo lama dengan
 * ekstensi lain agar tidak ada duplikat atau file yatim.
 *
 * @param tenantId UUID usaha pemilik logo.
 * @param buffer Data biner file logo.
 * @returns Metadata logo yang berhasil disimpan.
 * @throws {ValidationError} Jika ID tenant atau gambar tidak valid.
 */
export async function saveTenantLogo(
  tenantId: string,
  buffer: Buffer,
): Promise<SavedTenantLogo> {
  const normalizedTenantId = assertValidStorageUuid(tenantId, "ID usaha");
  const format = validateImageUpload(
    buffer,
    MAX_TENANT_LOGO_BYTES,
    `${MAX_TENANT_LOGO_KB} KB`,
  );
  const mimeType = format.mimeType as TenantLogoMimeType;
  const localBaseDir = resolveTenantLogoDir();

  const stored = await putStorageObject({
    key: buildTenantLogoKey(normalizedTenantId, format.ext),
    body: buffer,
    contentType: mimeType,
    cacheControl: IMMUTABLE_CACHE_CONTROL,
    // Di mode lokal, file disimpan datar sebagai `<tenantId>.<ext>` di `TENANT_LOGO_DIR`.
    localBaseDir,
    localRelativePath: `${normalizedTenantId}.${format.ext}`,
  });

  // Bersihkan ekstensi lama yang berbeda supaya setiap tenant hanya punya satu file logo aktif.
  for (const otherExt of SUPPORTED_IMAGE_EXTENSIONS) {
    if (otherExt !== format.ext) {
      await deleteStorageObject({
        key: buildTenantLogoKey(normalizedTenantId, otherExt),
        localBaseDir,
        localRelativePath: `${normalizedTenantId}.${otherExt}`,
      });
    }
  }

  return {
    ext: format.ext,
    contentType: mimeType,
    mimeType,
    size: buffer.byteLength,
    key: stored.key,
    publicUrl: stored.publicUrl,
  };
}

/**
 * Membaca logo tenant dari storage aktif dan memverifikasi ulang magic bytes sebelum dikembalikan.
 *
 * @param tenantId UUID usaha pemilik logo.
 * @returns Data logo beserta MIME type terverifikasi, atau `null` bila belum ada / tidak valid.
 */
export async function readTenantLogo(
  tenantId: string,
): Promise<ReadTenantLogo | null> {
  const normalizedTenantId = assertValidStorageUuid(tenantId, "ID usaha");
  const localBaseDir = resolveTenantLogoDir();

  for (const ext of SUPPORTED_IMAGE_EXTENSIONS) {
    const stored = await getStorageObject({
      key: buildTenantLogoKey(normalizedTenantId, ext),
      maxBytes: MAX_TENANT_LOGO_BYTES,
      localBaseDir,
      localRelativePath: `${normalizedTenantId}.${ext}`,
    });
    if (!stored || stored.buffer.byteLength === 0) {
      continue;
    }

    // Verifikasi ulang magic bytes agar file palsu tidak pernah dikirim dengan MIME type yang keliru.
    const detected = detectImageFormat(stored.buffer);
    if (!detected || detected.ext !== ext) {
      continue;
    }

    const mimeType = detected.mimeType as TenantLogoMimeType;
    return {
      buffer: stored.buffer,
      ext: detected.ext,
      contentType: mimeType,
      mimeType,
    };
  }

  return null;
}

/**
 * Menghapus semua varian ekstensi file logo tenant dari storage secara idempoten.
 *
 * @param tenantId UUID usaha pemilik logo.
 */
export async function deleteTenantLogo(tenantId: string): Promise<void> {
  const normalizedTenantId = assertValidStorageUuid(tenantId, "ID usaha");
  const localBaseDir = resolveTenantLogoDir();

  for (const ext of SUPPORTED_IMAGE_EXTENSIONS) {
    await deleteStorageObject({
      key: buildTenantLogoKey(normalizedTenantId, ext),
      localBaseDir,
      localRelativePath: `${normalizedTenantId}.${ext}`,
    });
  }
}
