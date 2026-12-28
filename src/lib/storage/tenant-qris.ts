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

export type TenantQrisExtension = ImageExtension;
export type TenantQrisMimeType = "image/png" | "image/jpeg" | "image/webp";

export interface TenantQrisFormat {
  ext: TenantQrisExtension;
  contentType: TenantQrisMimeType;
}

export interface SavedTenantQris extends TenantQrisFormat {
  mimeType: TenantQrisMimeType;
  size: number;
  key: string;
  publicUrl: string | null;
}

export interface ReadTenantQris extends TenantQrisFormat {
  mimeType: TenantQrisMimeType;
  buffer: Buffer;
}

const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

export function resolveTenantQrisDir(): string {
  const configured = process.env.TENANT_QRIS_DIR?.trim();
  return path.resolve(
    configured && configured.length > 0
      ? configured
      : path.resolve(resolveLocalStorageRoot(), "qris"),
  );
}

function buildTenantQrisKey(
  tenantId: string,
  ext: TenantQrisExtension,
): string {
  return `tenants/${tenantId}/qris.${ext}`;
}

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
    localBaseDir,
    localRelativePath: `${normalizedTenantId}.${format.ext}`,
  });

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

    // Re-verify magic bytes so a spoofed file cannot be served with a mismatched MIME type.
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
