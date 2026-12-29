import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ValidationError } from "@/lib/auth/errors";
import { requireRole } from "@/lib/auth/rbac";
import { handleApiError } from "@/lib/http/api-response";
import { previewNextAutoSku } from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

const categoryIdQuerySchema = z.uuid("ID kategori tidak valid");

export async function GET(request: NextRequest) {
  try {
    const session = await requireRole(["owner"]);
    const ctx = toTenantContext(session);

    const rawCategoryId = request.nextUrl.searchParams.get("categoryId");
    let categoryId: string | undefined;
    if (rawCategoryId !== null && rawCategoryId.trim() !== "") {
      const parsedCategory = categoryIdQuerySchema.safeParse(rawCategoryId);
      if (!parsedCategory.success) {
        throw new ValidationError("ID kategori tidak valid.");
      }
      categoryId = parsedCategory.data;
    }

    const { sku, prefix } = await previewNextAutoSku(ctx, categoryId);
    return NextResponse.json(
      { sku, prefix },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (error) {
    return handleApiError(error);
  }
}
