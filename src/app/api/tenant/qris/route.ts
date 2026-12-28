import { NextResponse, type NextRequest } from "next/server";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import { MAX_TENANT_QRIS_MB } from "@/lib/constants/limits";
import {
  assertSameOriginRequest,
  handleApiError,
} from "@/lib/http/api-response";
import { optimizeTenantQrisImage } from "@/lib/storage/image-optimizer";
import {
  deleteTenantQris,
  MAX_TENANT_QRIS_BYTES,
  readTenantQris,
  saveTenantQris,
} from "@/lib/storage/tenant-qris";
import { updateTenantSettingsSchema } from "@/lib/validators/auth";
import { updateTenantSettings } from "@/services/tenant.service";
import { toTenantContext } from "@/services/tenant-context";

// Extra allowance for multipart form boundaries/headers around the 2 MB file.
const MAX_MULTIPART_REQUEST_BYTES = MAX_TENANT_QRIS_BYTES + 64 * 1024;
const MAX_QRIS_URL_LENGTH = 512;

export async function GET() {
  try {
    const session = await requireAuth();
    const qris = await readTenantQris(session.tenantId);
    if (!qris) {
      throw new NotFoundError("Gambar QRIS usaha belum tersedia.");
    }

    return new NextResponse(new Uint8Array(qris.buffer), {
      status: 200,
      headers: {
        "Content-Type": qris.mimeType,
        "Content-Length": String(qris.buffer.length),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox",
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner"]);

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
          `Ukuran file gambar QRIS maksimal ${MAX_TENANT_QRIS_MB} MB.`,
        );
      }
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      throw new ValidationError("Data unggahan gambar QRIS tidak valid.");
    }

    const file = formData.get("file");
    if (!(file instanceof File)) {
      throw new ValidationError("File gambar QRIS wajib diunggah.");
    }
    if (file.size === 0) {
      throw new ValidationError("File gambar QRIS tidak boleh kosong.");
    }
    if (file.size > MAX_TENANT_QRIS_BYTES) {
      throw new ValidationError(
        `Ukuran file gambar QRIS maksimal ${MAX_TENANT_QRIS_MB} MB.`,
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const optimized = await optimizeTenantQrisImage(buffer);
    const saved = await saveTenantQris(session.tenantId, optimized.buffer);

    const version = Date.now();
    let qrisImageUrl: string;
    if (saved.publicUrl !== null) {
      const versioned = `${saved.publicUrl}?v=${version}`;
      if (versioned.length > MAX_QRIS_URL_LENGTH) {
        await deleteTenantQris(session.tenantId).catch(() => undefined);
        throw new ValidationError(
          `URL publik gambar QRIS melebihi batas maksimal ${MAX_QRIS_URL_LENGTH} karakter.`,
        );
      }
      qrisImageUrl = versioned;
    } else {
      qrisImageUrl = `/api/tenant/qris?v=${version}`;
    }

    try {
      await updateTenantSettings(
        toTenantContext(session),
        updateTenantSettingsSchema.parse({ qrisImageUrl }),
      );
    } catch (error) {
      await deleteTenantQris(session.tenantId).catch(() => undefined);
      throw error;
    }

    return NextResponse.json(
      {
        qrisImageUrl,
        mimeType: saved.mimeType,
        size: saved.size,
      },
      { status: 200 },
    );
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner"]);

    await deleteTenantQris(session.tenantId);
    await updateTenantSettings(
      toTenantContext(session),
      updateTenantSettingsSchema.parse({ qrisImageUrl: null }),
    );

    return NextResponse.json({ qrisImageUrl: null }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
