/**
 * @file image-validation.ts
 * Utilitas validasi keamanan file gambar (logo, QRIS, dan foto produk) di layer storage.
 *
 * Cara kerja layer penyimpanan hibrida (ringkasan):
 * File gambar selalu melewati validasi di modul ini sebelum disimpan ke disk lokal
 * atau object storage S3-compatible (mis. Backblaze B2 / Cloudflare R2), lalu bisa
 * dioptimasi ke WebP oleh `image-optimizer.ts` dan disimpan melalui `object-storage.ts`.
 *
 * Prinsip keamanan utama:
 * 1. Deteksi format memakai "magic bytes" (tanda tangan biner di awal file), bukan
 *    ekstensi nama file atau header `Content-Type` dari browser yang mudah dipalsukan.
 * 2. Allowlist format ketat: hanya PNG, JPEG, dan WebP.
 * 3. ID penyimpanan (tenant/item) wajib berformat UUID agar path storage tetap aman
 *    dan terhindar dari karakter tak terduga atau path traversal.
 */
import { ValidationError } from "@/lib/auth/errors";

/** Ekstensi file gambar yang diizinkan oleh sistem storage. */
export type ImageExtension = "png" | "jpg" | "webp";

/** Daftar ekstensi gambar yang didukung (urutan dipakai juga saat pencarian file). */
export const SUPPORTED_IMAGE_EXTENSIONS: readonly ImageExtension[] = [
  "png",
  "jpg",
  "webp",
];

/** Pemetaan ekstensi yang diizinkan ke MIME type resmi untuk header HTTP/S3. */
export const IMAGE_MIME_BY_EXT: Record<ImageExtension, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};

/** Pola regex UUID standar (case-insensitive) untuk validasi ID di path/key storage. */
export const UUID_STORAGE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Hasil deteksi format gambar yang lolos pengecekan magic bytes. */
export interface DetectedImageFormat {
  ext: ImageExtension;
  mimeType: string;
}

// Magic bytes resmi tiap format gambar untuk mencegah penyamaran file non-gambar.
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff] as const;
// Header WebP memakai wadah RIFF: byte 0..3 = "RIFF", byte 4..7 = ukuran file, byte 8..11 = "WEBP".
const WEBP_RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_FORMAT_SIGNATURE = [0x57, 0x45, 0x42, 0x50] as const;
const WEBP_MIN_HEADER_BYTES = 12;
const WEBP_FORMAT_OFFSET = 8;

/**
 * Membandingkan urutan byte tertentu pada `buffer` terhadap `signature`.
 *
 * @param buffer Data biner file yang sedang diperiksa.
 * @param signature Urutan byte acuan (magic bytes).
 * @param offset Posisi byte awal perbandingan (default `0`).
 * @returns `true` bila panjang buffer cukup dan seluruh byte cocok persis.
 */
function matchesBytes(
  buffer: Buffer,
  signature: readonly number[],
  offset = 0,
): boolean {
  // Pastikan buffer cukup panjang agar tidak membaca melewati batas array.
  if (buffer.byteLength < offset + signature.length) {
    return false;
  }
  for (let index = 0; index < signature.length; index += 1) {
    if (buffer[offset + index] !== signature[index]) {
      return false;
    }
  }
  return true;
}

/**
 * Memastikan ID entitas yang akan dijadikan bagian dari path/key storage adalah UUID valid,
 * lalu menormalkannya ke huruf kecil agar path konsisten di OS case-sensitive maupun S3.
 *
 * @param id Nilai ID mentah (mis. ID tenant atau item).
 * @param label Nama field berbahasa Indonesia untuk pesan error validasi.
 * @returns UUID dalam huruf kecil.
 * @throws {ValidationError} Jika format bukan UUID standar.
 */
export function assertValidStorageUuid(id: string, label: string): string {
  if (!UUID_STORAGE_ID_PATTERN.test(id)) {
    throw new ValidationError(`${label} tidak valid.`);
  }
  return id.toLowerCase();
}

/**
 * Mendeteksi format gambar (PNG, JPEG, atau WebP) dari magic bytes buffer.
 *
 * @param buffer Isi biner file gambar.
 * @returns Ekstensi dan MIME type yang cocok, atau `null` bila format tidak dikenali.
 */
export function detectImageFormat(buffer: Buffer): DetectedImageFormat | null {
  if (matchesBytes(buffer, PNG_SIGNATURE)) {
    return { ext: "png", mimeType: IMAGE_MIME_BY_EXT.png };
  }
  if (matchesBytes(buffer, JPEG_SIGNATURE)) {
    return { ext: "jpg", mimeType: IMAGE_MIME_BY_EXT.jpg };
  }
  // File WebP wajib memiliki minimal 12 byte dengan penanda "RIFF" di byte 0 dan "WEBP" di byte 8.
  if (
    buffer.byteLength >= WEBP_MIN_HEADER_BYTES &&
    matchesBytes(buffer, WEBP_RIFF_SIGNATURE, 0) &&
    matchesBytes(buffer, WEBP_FORMAT_SIGNATURE, WEBP_FORMAT_OFFSET)
  ) {
    return { ext: "webp", mimeType: IMAGE_MIME_BY_EXT.webp };
  }
  return null;
}

/**
 * Memvalidasi file gambar yang diunggah: tidak boleh kosong, tidak melebihi batas ukuran,
 * dan harus lolos pengecekan magic bytes sesuai allowlist PNG/JPEG/WebP.
 *
 * @param buffer Isi biner file yang diunggah pengguna.
 * @param maxBytes Batas maksimum ukuran file dalam byte.
 * @param maxLabel Label batas ukuran untuk pesan error (mis. `"2 MB"` atau `"512 KB"`).
 * @returns Format gambar (ekstensi + MIME type) hasil deteksi.
 * @throws {ValidationError} Jika file kosong, terlalu besar, atau format tidak valid.
 */
export function validateImageUpload(
  buffer: Buffer,
  maxBytes: number,
  maxLabel: string,
): DetectedImageFormat {
  if (buffer.byteLength === 0) {
    throw new ValidationError("File gambar tidak boleh kosong.");
  }
  if (buffer.byteLength > maxBytes) {
    throw new ValidationError(`Ukuran file gambar maksimal ${maxLabel}.`);
  }

  const format = detectImageFormat(buffer);
  if (!format) {
    throw new ValidationError(
      "Format gambar harus berupa gambar PNG, JPEG, atau WebP yang valid.",
    );
  }
  return format;
}
