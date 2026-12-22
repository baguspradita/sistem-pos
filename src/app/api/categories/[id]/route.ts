import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ValidationError } from "@/lib/auth/errors";
import { requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { updateCategorySchema } from "@/lib/validators/catalog";
import { updateCategory } from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

const categoryIdParamSchema = z.uuid("ID kategori tidak valid");

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner", "manager"]);
    const { id } = await context.params;

    const parsedId = categoryIdParamSchema.safeParse(id);
    if (!parsedId.success) {
      throw new ValidationError("ID kategori tidak valid.");
    }

    const input = await parseJsonBody(request, updateCategorySchema);
    const ctx = toTenantContext(session);
    const category = await updateCategory(ctx, parsedId.data, input);

    return NextResponse.json({ category }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
