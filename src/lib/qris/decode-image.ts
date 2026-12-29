/**
 * @file decode-image.ts
 * Helper khusus server untuk membaca string QRIS EMVCo dari buffer gambar
 * (PNG, JPEG, atau WebP) menggunakan `sharp` dan `jsqr`.
 *
 * Jangan impor modul ini di komponen klien React karena `sharp` hanya berjalan
 * di runtime Node.js.
 */
import jsQR from "jsqr";
import sharp from "sharp";
import {
  validateQrisPayload,
  type QrisMerchantInfo,
} from "@/lib/qris/emvco";

// Batas 25 megapiksel agar gambar besar tetap bisa dibaca sambil mencegah pixel-bomb.
const MAX_DECODE_INPUT_PIXELS = 25_000_000;
const RETRY_MAX_DIMENSION = 1000;
const WHITE_BACKGROUND = "#ffffff";

/** Hasil pembacaan dan validasi kode QRIS dari file gambar yang diunggah. */
export type QrisImageDecodeResult =
  | { status: "decoded"; payload: string; info: QrisMerchantInfo }
  | { status: "invalid_emvco"; rawPayload: string; error: string }
  | { status: "unreadable" };

/**
 * Menjalankan `jsqr` pada buffer piksel RGBA mentah dan memvalidasi hasil baca
 * terhadap aturan QRIS EMVCo bila kode QR ditemukan.
 *
 * @param rgba Buffer piksel RGBA berurutan hasil decode `sharp`.
 * @param width Lebar gambar dalam piksel.
 * @param height Tinggi gambar dalam piksel.
 * @returns Hasil decode tervalidasi, atau `null` bila belum terbaca.
 */
function decodeFromRgba(
  rgba: Buffer,
  width: number,
  height: number,
): QrisImageDecodeResult | null {
  if (width <= 0 || height <= 0) {
    return null;
  }

  const qrResult = jsQR(new Uint8ClampedArray(rgba), width, height, {
    inversionAttempts: "attemptBoth",
  });

  if (!qrResult) {
    return null;
  }

  const trimmed = qrResult.data.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const validation = validateQrisPayload(trimmed);
  if (validation.valid && validation.info) {
    return {
      status: "decoded",
      payload: trimmed,
      info: validation.info,
    };
  }

  return {
    status: "invalid_emvco",
    rawPayload: trimmed,
    error: validation.error ?? "Kode QR bukan format QRIS EMVCo yang valid.",
  };
}

/**
 * Membaca payload QRIS dari buffer gambar PNG/JPEG/WebP.
 * Gambar transparan diratakan ke latar putih karena `jsqr` tidak mengenali
 * modul gelap di atas transparansi alpha. Bila ukuran gambar besar dan percobaan
 * pertama gagal, decoding dicoba ulang sekali setelah diperkecil ke maks 1000px.
 *
 * @param buffer Buffer biner file gambar yang diunggah pengguna.
 * @returns Status pembacaan QRIS tanpa melempar error untuk gambar rusak.
 */
export async function decodeQrisFromImageBuffer(
  buffer: Buffer,
): Promise<QrisImageDecodeResult> {
  if (!Buffer.isBuffer(buffer) || buffer.byteLength === 0) {
    return { status: "unreadable" };
  }

  try {
    // Ratakan PNG transparan ke latar putih agar kontras modul QR terbaca oleh jsqr.
    const { data, info } = await sharp(buffer, {
      limitInputPixels: MAX_DECODE_INPUT_PIXELS,
    })
      .rotate()
      .flatten({ background: WHITE_BACKGROUND })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const firstAttempt = decodeFromRgba(data, info.width, info.height);
    if (firstAttempt) {
      return firstAttempt;
    }

    if (info.width > RETRY_MAX_DIMENSION || info.height > RETRY_MAX_DIMENSION) {
      const resized = await sharp(buffer, {
        limitInputPixels: MAX_DECODE_INPUT_PIXELS,
      })
        .rotate()
        .flatten({ background: WHITE_BACKGROUND })
        .resize({
          width: RETRY_MAX_DIMENSION,
          height: RETRY_MAX_DIMENSION,
          fit: "inside",
          withoutEnlargement: true,
          background: WHITE_BACKGROUND,
        })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

      const retryAttempt = decodeFromRgba(
        resized.data,
        resized.info.width,
        resized.info.height,
      );
      if (retryAttempt) {
        return retryAttempt;
      }
    }

    return { status: "unreadable" };
  } catch {
    // Gambar rusak, format tidak dikenali, atau melebihi batas piksel tidak boleh meruntuhkan upload.
    return { status: "unreadable" };
  }
}