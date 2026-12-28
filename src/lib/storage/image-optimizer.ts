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

// Guard against pixel-bomb / decompression-bomb payloads before full decode.
export const MAX_OPTIMIZER_INPUT_PIXELS = 16_000_000;
export const TENANT_LOGO_MAX_DIMENSION = 512;
export const TENANT_LOGO_WEBP_QUALITY = 85;
// Keep QR modules crisp and high-contrast for reliable phone camera scanning.
export const TENANT_QRIS_MAX_DIMENSION = 1200;
export const TENANT_QRIS_WEBP_QUALITY = 95;
export const ITEM_IMAGE_MAX_DIMENSION = 800;
export const ITEM_IMAGE_WEBP_QUALITY = 82;
const WEBP_EFFORT = 4;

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

export interface OptimizeUploadedImageOptions {
  maxBytes: number;
  maxLabel: string;
  maxDimension: number;
  webpQuality: number;
}

export function isImageAutoOptimizeEnabled(): boolean {
  const raw = process.env.IMAGE_AUTO_OPTIMIZE?.trim().toLowerCase();
  if (raw === "false" || raw === "0") {
    return false;
  }
  return true;
}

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

export async function optimizeUploadedImage(
  buffer: Buffer,
  options: OptimizeUploadedImageOptions,
): Promise<OptimizedImageResult> {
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
      // Auto-orient from EXIF and strip EXIF/GPS metadata by default.
      .rotate()
      .resize({
        width: options.maxDimension,
        height: options.maxDimension,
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
