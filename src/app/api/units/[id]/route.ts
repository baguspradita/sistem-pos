import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ValidationError } from "@/lib/auth/errors";
import { requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { updateUnitSchema } from "@/lib/validators/catalog";
import { updateUnit } from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

const unitIdParamSchema = z.uuid("ID satuan tidak valid");

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner", "manager"]);
    const { id } = await context.params;

    const parsedId = unitIdParamSchema.safeParse(id);
    if (!parsedId.success) {
      throw new ValidationError("ID satuan tidak valid.");
    }

    const input = await parseJsonBody(request, updateUnitSchema);
    const ctx = toTenantContext(session);
    const unit = await updateUnit(ctx, parsedId.data, input);

    return NextResponse.json({ unit }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
