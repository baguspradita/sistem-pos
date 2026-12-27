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

export type TenantLogoExtension = ImageExtension;
export type TenantLogoMimeType = "image/png" | "image/jpeg" | "image/webp";

export interface TenantLogoFormat {
  ext: TenantLogoExtension;
  contentType: TenantLogoMimeType;
}

export interface SavedTenantLogo extends TenantLogoFormat {
  mimeType: TenantLogoMimeType;
  size: number;
  key: string;
  publicUrl: string | null;
}

export interface ReadTenantLogo extends TenantLogoFormat {
  mimeType: TenantLogoMimeType;
  buffer: Buffer;
}

const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

export function resolveTenantLogoDir(): string {
  const configured = process.env.TENANT_LOGO_DIR?.trim();
  return path.resolve(
    configured && configured.length > 0
      ? configured
      : path.join(process.cwd(), "storage", "logos"),
  );
}

function buildTenantLogoKey(
  tenantId: string,
  ext: TenantLogoExtension,
): string {
  return `tenants/${tenantId}/logo.${ext}`;
}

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
    localBaseDir,
    localRelativePath: `${normalizedTenantId}.${format.ext}`,
  });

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

    // Re-verify magic bytes so a spoofed file cannot be served with a mismatched MIME type.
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
