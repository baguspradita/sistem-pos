import { ValidationError } from "@/lib/auth/errors";

export type ImageExtension = "png" | "jpg" | "webp";

export const SUPPORTED_IMAGE_EXTENSIONS: readonly ImageExtension[] = [
  "png",
  "jpg",
  "webp",
];

export const IMAGE_MIME_BY_EXT: Record<ImageExtension, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};

export const UUID_STORAGE_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DetectedImageFormat {
  ext: ImageExtension;
  mimeType: string;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff] as const;
const WEBP_RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_FORMAT_SIGNATURE = [0x57, 0x45, 0x42, 0x50] as const;
const WEBP_MIN_HEADER_BYTES = 12;
const WEBP_FORMAT_OFFSET = 8;

function matchesBytes(
  buffer: Buffer,
  signature: readonly number[],
  offset = 0,
): boolean {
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

export function assertValidStorageUuid(id: string, label: string): string {
  if (!UUID_STORAGE_ID_PATTERN.test(id)) {
    throw new ValidationError(`${label} tidak valid.`);
  }
  return id.toLowerCase();
}

export function detectImageFormat(buffer: Buffer): DetectedImageFormat | null {
  if (matchesBytes(buffer, PNG_SIGNATURE)) {
    return { ext: "png", mimeType: IMAGE_MIME_BY_EXT.png };
  }
  if (matchesBytes(buffer, JPEG_SIGNATURE)) {
    return { ext: "jpg", mimeType: IMAGE_MIME_BY_EXT.jpg };
  }
  if (
    buffer.byteLength >= WEBP_MIN_HEADER_BYTES &&
    matchesBytes(buffer, WEBP_RIFF_SIGNATURE, 0) &&
    matchesBytes(buffer, WEBP_FORMAT_SIGNATURE, WEBP_FORMAT_OFFSET)
  ) {
    return { ext: "webp", mimeType: IMAGE_MIME_BY_EXT.webp };
  }
  return null;
}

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
