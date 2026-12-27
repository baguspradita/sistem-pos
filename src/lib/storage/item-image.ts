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

export interface SavedItemImage {
  ext: ImageExtension;
  mimeType: string;
  size: number;
  key: string;
  publicUrl: string | null;
}

export interface ReadItemImage {
  buffer: Buffer;
  mimeType: string;
  ext: ImageExtension;
}

const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

function buildItemImageKey(
  tenantId: string,
  itemId: string,
  ext: ImageExtension,
): string {
  return `tenants/${tenantId}/items/${itemId}.${ext}`;
}

export async function saveItemImage(
  tenantId: string,
  itemId: string,
  buffer: Buffer,
): Promise<SavedItemImage> {
  const normalizedTenantId = assertValidStorageUuid(tenantId, "ID usaha");
  const normalizedItemId = assertValidStorageUuid(itemId, "ID item");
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

    // Re-verify magic bytes so a spoofed file cannot be served with a mismatched MIME type.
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
