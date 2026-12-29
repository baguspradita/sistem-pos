/**
 * @file image-optimizer.ts
 * Modul optimasi gambar otomatis menggunakan `sharp` sebelum disimpan ke layer storage
 * (disk lokal maupun S3-compatible seperti Backblaze B2 atau Cloudflare R2).
 *
 * Alur kerja optimasi:
 * 1. Validasi ukuran file, tidak kosong, dan magic bytes melalui `validateImageUpload`.
 * 2. Jika fitur dinonaktifkan via env `IMAGE_AUTO_OPTIMIZE=false|0`, file asli lolos apa adanya.
 * 3. `sharp` melakukan auto-orient EXIF (sekaligus membuang metadata EXIF/GPS demi privasi),
 *    memperkecil dimensi jika melebihi batas (tanpa memperbesar gambar kecil), lalu
 *    mengonversi ke format WebP dengan tingkat kompresi sesuai jenis gambar.
 * 4. Jika hasil konversi WebP ternyata lebih besar dari batas `maxBytes`, sistem kembali
 *    memakai file asli yang sudah tervalidasi agar upload tidak gagal tanpa perlu.
 *
 * Perlindungan keamanan:
 * - `limitInputPixels` mencegah serangan pixel-bomb / decompression-bomb sebelum decode penuh.
 * - `failOn: "error"` langsung menolak gambar yang korup atau termodifikasi secara aneh.
 */
import sharp from "sharp";
import { ValidationError } from "@/lib/auth/errors";
import {
  MAX_ITEM_IMAGE_BYTES,
  MAX_ITEM_IMAGE_MB,
  MAX_TENANT_LOGO_BYTES,
  MAX_TENANT_LOGO_KB,
  MAX_TENANT_QRIS_BYTES,
  MAX_TENANT_QRIS_MB,
} from "@/lib/constants/limits";
import {
  IMAGE_MIME_BY_EXT,
  validateImageUpload,
  type ImageExtension,
} from "@/lib/storage/image-validation";

// Batas 16 megapiksel untuk mencegah payload pixel-bomb / decompression-bomb saat decode.
export const MAX_OPTIMIZER_INPUT_PIXELS = 16_000_000;
/** Batas sisi terpanjang dan kualitas WebP untuk logo usaha (kecil dan ringan). */
export const TENANT_LOGO_MAX_DIMENSION = 512;
export const TENANT_LOGO_WEBP_QUALITY = 85;
// Resolusi dan kualitas QRIS dijaga lebih tinggi agar modul QR tetap tajam saat dipindai kamera HP.
export const TENANT_QRIS_MAX_DIMENSION = 1200;
export const TENANT_QRIS_WEBP_QUALITY = 95;
/** Batas sisi terpanjang dan kualitas WebP untuk foto produk katalog. */
export const ITEM_IMAGE_MAX_DIMENSION = 800;
export const ITEM_IMAGE_WEBP_QUALITY = 82;
// Nilai effort WebP 0..6 (4 = kompromi seimbang antara ukuran file dan waktu CPU server).
const WEBP_EFFORT = 4;

/** Hasil proses optimasi gambar (atau passthrough bila tidak dikonversi ke WebP). */
export type OptimizedImageResult = {
  buffer: Buffer;
  ext: ImageExtension;
  mimeType: string;
  originalSize: number;
  optimizedSize: number;
  width: number | null;
  height: number | null;
  wasOptimized: boolean;
};

/** Parameter konfigurasi optimasi untuk satu jenis aset gambar. */
export interface OptimizeUploadedImageOptions {
  maxBytes: number;
  maxLabel: string;
  maxDimension: number;
  webpQuality: number;
}

/**
 * Mengecek apakah optimasi gambar otomatis aktif berdasarkan env `IMAGE_AUTO_OPTIMIZE`.
 * Secara default bernilai `true`, kecuali diisi `"false"` atau `"0"`.
 *
 * @returns `true` jika gambar harus dikonversi ke WebP, `false` untuk passthrough.
 */
export function isImageAutoOptimizeEnabled(): boolean {
  const raw = process.env.IMAGE_AUTO_OPTIMIZE?.trim().toLowerCase();
  if (raw === "false" || raw === "0") {
    return false;
  }
  return true;
}

/**
 * Membentuk objek hasil tanpa perubahan (passthrough) saat optimasi dilewati
 * atau saat hasil WebP melebihi batas ukuran maksimum.
 *
 * @param buffer Buffer gambar asli yang sudah lolos validasi.
 * @param ext Ekstensi asli hasil deteksi magic bytes.
 * @param mimeType MIME type asli hasil deteksi magic bytes.
 * @returns Objek `OptimizedImageResult` dengan `wasOptimized: false`.
 */
function buildPassthroughResult(
  buffer: Buffer,
  ext: ImageExtension,
  mimeType: string,
): OptimizedImageResult {
  return {
    buffer,
    ext,
    mimeType,
    originalSize: buffer.length,
    optimizedSize: buffer.length,
    width: null,
    height: null,
    wasOptimized: false,
  };
}

/**
 * Memvalidasi file unggahan lalu mengoptimalkannya ke format WebP dengan `sharp`.
 *
 * @param buffer Data biner file gambar mentah dari request upload.
 * @param options Batas ukuran, label error, dimensi maksimal, dan kualitas WebP.
 * @returns Buffer gambar hasil optimasi (atau file asli jika passthrough) beserta metadatanya.
 * @throws {ValidationError} Jika file gagal validasi, rusak, atau melebihi batas piksel.
 */
export async function optimizeUploadedImage(
  buffer: Buffer,
  options: OptimizeUploadedImageOptions,
): Promise<OptimizedImageResult> {
  // Validasi ukuran dan magic bytes lebih dulu sebelum data diteruskan ke native decoder sharp.
  const detected = validateImageUpload(
    buffer,
    options.maxBytes,
    options.maxLabel,
  );

  if (!isImageAutoOptimizeEnabled()) {
    return buildPassthroughResult(buffer, detected.ext, detected.mimeType);
  }

  let data: Buffer;
  let info: { width: number; height: number };
  try {
    const result = await sharp(buffer, {
      limitInputPixels: MAX_OPTIMIZER_INPUT_PIXELS,
      failOn: "error",
    })
      // Auto-orient berdasarkan EXIF sekaligus membuang metadata EXIF/GPS secara default.
      .rotate()
      .resize({
        width: options.maxDimension,
        height: options.maxDimension,
        // `inside` menjaga rasio aspek dan `withoutEnlargement` mencegah gambar kecil di-upscale.
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: options.webpQuality, effort: WEBP_EFFORT })
      .toBuffer({ resolveWithObject: true });
    data = result.data;
    info = result.info;
  } catch {
    throw new ValidationError(
      "File gambar rusak, tidak valid, atau resolusinya terlalu besar.",
    );
  }

  // Fallback ke buffer asli bila hasil encoding WebP justru melebihi batas byte yang diizinkan.
  if (data.length > options.maxBytes) {
    return buildPassthroughResult(buffer, detected.ext, detected.mimeType);
  }

  return {
    buffer: data,
    ext: "webp",
    mimeType: IMAGE_MIME_BY_EXT.webp,
    originalSize: buffer.length,
    optimizedSize: data.length,
    width: info.width,
    height: info.height,
    wasOptimized: true,
  };
}

/**
 * Mengoptimalkan gambar logo tenant (maks 512px, kualitas WebP 85).
 *
 * @param buffer Data biner logo yang diunggah.
 * @returns Hasil optimasi atau passthrough sesuai batas ukuran logo.
 */
export async function optimizeTenantLogoImage(
  buffer: Buffer,
): Promise<OptimizedImageResult> {
  return optimizeUploadedImage(buffer, {
    maxBytes: MAX_TENANT_LOGO_BYTES,
    maxLabel: `${MAX_TENANT_LOGO_KB} KB`,
    maxDimension: TENANT_LOGO_MAX_DIMENSION,
    webpQuality: TENANT_LOGO_WEBP_QUALITY,
  });
}

/**
 * Mengoptimalkan gambar QRIS statis tenant (maks 1200px, kualitas WebP 95 agar tetap tajam).
 *
 * @param buffer Data biner gambar QRIS yang diunggah.
 * @returns Hasil optimasi atau passthrough sesuai batas ukuran QRIS.
 */
export async function optimizeTenantQrisImage(
  buffer: Buffer,
): Promise<OptimizedImageResult> {
  return optimizeUploadedImage(buffer, {
    maxBytes: MAX_TENANT_QRIS_BYTES,
    maxLabel: `${MAX_TENANT_QRIS_MB} MB`,
    maxDimension: TENANT_QRIS_MAX_DIMENSION,
    webpQuality: TENANT_QRIS_WEBP_QUALITY,
  });
}

/**
 * Mengoptimalkan foto produk katalog (maks 800px, kualitas WebP 82).
 *
 * @param buffer Data biner foto produk yang diunggah.
 * @returns Hasil optimasi atau passthrough sesuai batas ukuran foto item.
 */
export async function optimizeItemImage(
  buffer: Buffer,
): Promise<OptimizedImageResult> {
  return optimizeUploadedImage(buffer, {
    maxBytes: MAX_ITEM_IMAGE_BYTES,
    maxLabel: `${MAX_ITEM_IMAGE_MB} MB`,
    maxDimension: ITEM_IMAGE_MAX_DIMENSION,
    webpQuality: ITEM_IMAGE_WEBP_QUALITY,
  });
}
