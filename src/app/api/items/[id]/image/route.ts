import { NextResponse, type NextRequest } from "next/server";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseUuidParam,
} from "@/lib/http/api-response";
import { optimizeItemImage } from "@/lib/storage/image-optimizer";
import {
  deleteItemImage,
  MAX_ITEM_IMAGE_BYTES,
  MAX_ITEM_IMAGE_MB,
  readItemImage,
  saveItemImage,
} from "@/lib/storage/item-image";
import { MAX_ITEM_IMAGE_URL_LENGTH } from "@/lib/validators/catalog";
import {
  assertItemExistsForTenant,
  updateItemImageUrl,
} from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

// Extra allowance for multipart form boundaries/headers around the 2 MB file.
const MAX_MULTIPART_REQUEST_BYTES = MAX_ITEM_IMAGE_BYTES + 64 * 1024;

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireAuth();
    const { id } = await context.params;
    const itemId = parseUuidParam(id, "ID item tidak valid.");
    const ctx = toTenantContext(session);
    const existing = await assertItemExistsForTenant(ctx, itemId);

    const image = await readItemImage(session.tenantId, existing.id);
    if (!image) {
      throw new NotFoundError("Foto item belum tersedia.");
    }

    return new NextResponse(new Uint8Array(image.buffer), {
      status: 200,
      headers: {
        "Content-Type": image.mimeType,
        "Content-Length": String(image.buffer.length),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner", "manager"]);
    const { id } = await context.params;
    const itemId = parseUuidParam(id, "ID item tidak valid.");
    const ctx = toTenantContext(session);
    const existing = await assertItemExistsForTenant(ctx, itemId, {
      requireActive: true,
    });

    const contentType = request.headers.get("content-type");
    const mimeType = contentType?.split(";")[0]?.trim().toLowerCase();
    if (mimeType !== "multipart/form-data") {
      throw new ValidationError(
        "Format unggahan harus berupa multipart/form-data.",
      );
    }

    const contentLengthHeader = request.headers.get("content-length")?.trim();
    if (contentLengthHeader && /^\d+$/.test(contentLengthHeader)) {
      const contentLength = Number.parseInt(contentLengthHeader, 10);
      if (
        Number.isSafeInteger(contentLength) &&
        contentLength > MAX_MULTIPART_REQUEST_BYTES
      ) {
        throw new ValidationError(
          `Ukuran file foto item maksimal ${MAX_ITEM_IMAGE_MB} MB.`,
        );
      }
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      throw new ValidationError("Data unggahan foto item tidak valid.");
    }

    const file = formData.get("file");
    if (!(file instanceof File)) {
      throw new ValidationError("File foto item wajib diunggah.");
    }
    if (file.size === 0) {
      throw new ValidationError("File foto item tidak boleh kosong.");
    }
    if (file.size > MAX_ITEM_IMAGE_BYTES) {
      throw new ValidationError(
        `Ukuran file foto item maksimal ${MAX_ITEM_IMAGE_MB} MB.`,
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const optimized = await optimizeItemImage(buffer);
    const saved = await saveItemImage(
      session.tenantId,
      existing.id,
      optimized.buffer,
    );

    const version = Date.now();
    let imageUrl: string;
    if (saved.publicUrl !== null) {
      const versioned = `${saved.publicUrl}?v=${version}`;
      if (versioned.length > MAX_ITEM_IMAGE_URL_LENGTH) {
        await deleteItemImage(session.tenantId, existing.id).catch(
          () => undefined,
        );
        throw new ValidationError(
          `URL publik foto item melebihi batas maksimal ${MAX_ITEM_IMAGE_URL_LENGTH} karakter.`,
        );
      }
      imageUrl = versioned;
    } else {
      imageUrl = `/api/items/${existing.id}/image?v=${version}`;
    }

    await updateItemImageUrl(ctx, existing.id, imageUrl);

    return NextResponse.json(
      {
        itemId: existing.id,
        imageUrl,
        mimeType: saved.mimeType,
        size: saved.size,
      },
      { status: 200 },
    );
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner", "manager"]);
    const { id } = await context.params;
    const itemId = parseUuidParam(id, "ID item tidak valid.");
    const ctx = toTenantContext(session);
    const existing = await assertItemExistsForTenant(ctx, itemId, {
      requireActive: true,
    });

    await deleteItemImage(session.tenantId, existing.id);
    await updateItemImageUrl(ctx, existing.id, null);

    return NextResponse.json(
      { itemId: existing.id, imageUrl: null },
      { status: 200 },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
