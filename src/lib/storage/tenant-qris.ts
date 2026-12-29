/**
 * @file tenant-qris.ts
 * Helper penyimpanan gambar QRIS statis milik usaha (tenant) di atas layer storage hibrida.
 *
 * Cara kerja penyimpanan lokal vs S3:
 * - Di mode S3 (Backblaze B2 / Cloudflare R2), key objek memakai struktur
 *   `tenants/<tenantId>/qris.<ext>`.
 * - Di mode lokal, file disimpan datar sebagai `<tenantId>.<ext>` di direktori
 *   `TENANT_QRIS_DIR` (default `<resolveLocalStorageRoot()>/qris`), mengikuti pola
 *   yang sama dengan `tenant-logo.ts`.
 * - Validasi UUID tenant, batas ukuran, dan pengecekan magic bytes selalu dijalankan
 *   pada jalur tulis maupun baca.
 */
import path from "node:path";
import {
  MAX_TENANT_QRIS_BYTES,
  MAX_TENANT_QRIS_MB,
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
  resolveLocalStorageRoot,
} from "@/lib/storage/object-storage";

export { MAX_TENANT_QRIS_BYTES, MAX_TENANT_QRIS_MB };

/** Ekstensi gambar QRIS yang diizinkan (`png`, `jpg`, atau `webp`). */
export type TenantQrisExtension = ImageExtension;
/** MIME type gambar QRIS yang diizinkan sesuai allowlist. */
export type TenantQrisMimeType = "image/png" | "image/jpeg" | "image/webp";

/** Informasi format gambar QRIS hasil deteksi magic bytes. */
export interface TenantQrisFormat {
  ext: TenantQrisExtension;
  contentType: TenantQrisMimeType;
}

/** Metadata gambar QRIS setelah berhasil disimpan ke storage. */
export interface SavedTenantQris extends TenantQrisFormat {
  mimeType: TenantQrisMimeType;
  size: number;
  key: string;
  publicUrl: string | null;
}

/** Data gambar QRIS beserta buffer biner setelah diverifikasi saat pembacaan. */
export interface ReadTenantQris extends TenantQrisFormat {
  mimeType: TenantQrisMimeType;
  buffer: Buffer;
}

// Header cache jangka panjang untuk aset statis yang diberi penanda versi di URL publik.
const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

/**
 * Menentukan direktori absolut penyimpanan gambar QRIS pada mode disk lokal.
 * Memakai env `TENANT_QRIS_DIR` bila diset, selain itu subfolder `qris` di bawah root storage lokal.
 *
 * @returns Path direktori absolut hasil `path.resolve`.
 */
export function resolveTenantQrisDir(): string {
  const configured = process.env.TENANT_QRIS_DIR?.trim();
  return path.resolve(
    configured && configured.length > 0
      ? configured
      : path.resolve(resolveLocalStorageRoot(), "qris"),
  );
}

/**
 * Menyusun key objek logis gambar QRIS tenant (digunakan pada S3 dan pencocokan cleanup).
 *
 * @param tenantId UUID tenant (sudah dinormalisasi ke huruf kecil).
 * @param ext Ekstensi file gambar.
 * @returns Key seperti `tenants/<tenantId>/qris.webp`.
 */
function buildTenantQrisKey(
  tenantId: string,
  ext: TenantQrisExtension,
): string {
  return `tenants/${tenantId}/qris.${ext}`;
}

/**
 * Mendeteksi format gambar QRIS berdasarkan magic bytes buffer.
 *
 * @param buffer Data biner file QRIS.
 * @returns Pasangan ekstensi dan `contentType`, atau `null` bila format tidak didukung.
 */
export function detectQrisFormat(buffer: Buffer): TenantQrisFormat | null {
  const format = detectImageFormat(buffer);
  if (!format) {
    return null;
  }
  return {
    ext: format.ext,
    contentType: format.mimeType as TenantQrisMimeType,
  };
}

/**
 * Memvalidasi dan menyimpan gambar QRIS tenant, lalu menghapus varian ekstensi lama
 * agar tidak tersisa file duplikat atau orphan.
 *
 * @param tenantId UUID usaha pemilik QRIS.
 * @param buffer Data biner file gambar QRIS.
 * @returns Metadata gambar QRIS yang berhasil disimpan.
 * @throws {ValidationError} Jika ID tenant atau gambar tidak valid.
 */
export async function saveTenantQris(
  tenantId: string,
  buffer: Buffer,
): Promise<SavedTenantQris> {
  const normalizedTenantId = assertValidStorageUuid(tenantId, "ID usaha");
  const format = validateImageUpload(
    buffer,
    MAX_TENANT_QRIS_BYTES,
    `${MAX_TENANT_QRIS_MB} MB`,
  );
  const mimeType = format.mimeType as TenantQrisMimeType;
  const localBaseDir = resolveTenantQrisDir();

  const stored = await putStorageObject({
    key: buildTenantQrisKey(normalizedTenantId, format.ext),
    body: buffer,
    contentType: mimeType,
    cacheControl: IMMUTABLE_CACHE_CONTROL,
    // Di mode lokal, file disimpan datar sebagai `<tenantId>.<ext>` di `TENANT_QRIS_DIR`.
    localBaseDir,
    localRelativePath: `${normalizedTenantId}.${format.ext}`,
  });

  // Hapus file dengan ekstensi lain supaya setiap tenant hanya punya satu gambar QRIS aktif.
  for (const otherExt of SUPPORTED_IMAGE_EXTENSIONS) {
    if (otherExt !== format.ext) {
      await deleteStorageObject({
        key: buildTenantQrisKey(normalizedTenantId, otherExt),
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
 * Membaca gambar QRIS tenant dari storage aktif dan memverifikasi ulang magic bytes.
 *
 * @param tenantId UUID usaha pemilik QRIS.
 * @returns Data gambar QRIS beserta MIME type terverifikasi, atau `null` bila belum ada / tidak valid.
 */
export async function readTenantQris(
  tenantId: string,
): Promise<ReadTenantQris | null> {
  const normalizedTenantId = assertValidStorageUuid(tenantId, "ID usaha");
  const localBaseDir = resolveTenantQrisDir();

  for (const ext of SUPPORTED_IMAGE_EXTENSIONS) {
    const stored = await getStorageObject({
      key: buildTenantQrisKey(normalizedTenantId, ext),
      maxBytes: MAX_TENANT_QRIS_BYTES,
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

    const mimeType = detected.mimeType as TenantQrisMimeType;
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
 * Menghapus semua varian ekstensi file QRIS tenant dari storage secara idempoten.
 *
 * @param tenantId UUID usaha pemilik QRIS.
 */
export async function deleteTenantQris(tenantId: string): Promise<void> {
  const normalizedTenantId = assertValidStorageUuid(tenantId, "ID usaha");
  const localBaseDir = resolveTenantQrisDir();

  for (const ext of SUPPORTED_IMAGE_EXTENSIONS) {
    await deleteStorageObject({
      key: buildTenantQrisKey(normalizedTenantId, ext),
      localBaseDir,
      localRelativePath: `${normalizedTenantId}.${ext}`,
    });
  }
}
