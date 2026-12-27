import { NextResponse, type NextRequest } from "next/server";
import { NotFoundError, ValidationError } from "@/lib/auth/errors";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import { MAX_TENANT_LOGO_KB } from "@/lib/constants/limits";
import {
  assertSameOriginRequest,
  handleApiError,
} from "@/lib/http/api-response";
import { optimizeTenantLogoImage } from "@/lib/storage/image-optimizer";
import {
  deleteTenantLogo,
  MAX_TENANT_LOGO_BYTES,
  readTenantLogo,
  saveTenantLogo,
} from "@/lib/storage/tenant-logo";
import { updateTenantSettingsSchema } from "@/lib/validators/auth";
import { updateTenantSettings } from "@/services/tenant.service";
import { toTenantContext } from "@/services/tenant-context";

// Extra allowance for multipart form boundaries/headers around the 512 KB file.
const MAX_MULTIPART_REQUEST_BYTES = MAX_TENANT_LOGO_BYTES + 64 * 1024;
const MAX_LOGO_URL_LENGTH = 512;

export async function GET() {
  try {
    const session = await requireAuth();
    const logo = await readTenantLogo(session.tenantId);
    if (!logo) {
      throw new NotFoundError("Logo usaha belum tersedia.");
    }

    return new NextResponse(new Uint8Array(logo.buffer), {
      status: 200,
      headers: {
        "Content-Type": logo.mimeType,
        "Content-Length": String(logo.buffer.length),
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
          `Ukuran file logo maksimal ${MAX_TENANT_LOGO_KB} KB.`,
        );
      }
    }

    let formData: FormData;
    try {
      formData = await request.formData();
    } catch {
      throw new ValidationError("Data unggahan logo tidak valid.");
    }

    const file = formData.get("file");
    if (!(file instanceof File)) {
      throw new ValidationError("File logo wajib diunggah.");
    }
    if (file.size === 0) {
      throw new ValidationError("File logo tidak boleh kosong.");
    }
    if (file.size > MAX_TENANT_LOGO_BYTES) {
      throw new ValidationError(
        `Ukuran file logo maksimal ${MAX_TENANT_LOGO_KB} KB.`,
      );
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const optimized = await optimizeTenantLogoImage(buffer);
    const saved = await saveTenantLogo(session.tenantId, optimized.buffer);

    const version = Date.now();
    let logoUrl: string;
    if (saved.publicUrl !== null) {
      const versioned = `${saved.publicUrl}?v=${version}`;
      if (versioned.length > MAX_LOGO_URL_LENGTH) {
        await deleteTenantLogo(session.tenantId).catch(() => undefined);
        throw new ValidationError(
          `URL publik logo melebihi batas maksimal ${MAX_LOGO_URL_LENGTH} karakter.`,
        );
      }
      logoUrl = versioned;
    } else {
      logoUrl = `/api/tenant/logo?v=${version}`;
    }

    await updateTenantSettings(
      toTenantContext(session),
      updateTenantSettingsSchema.parse({ logoUrl }),
    );

    return NextResponse.json({ logoUrl }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function DELETE(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner"]);

    await deleteTenantLogo(session.tenantId);
    await updateTenantSettings(
      toTenantContext(session),
      updateTenantSettingsSchema.parse({ logoUrl: null }),
    );

    return NextResponse.json({ logoUrl: null }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
