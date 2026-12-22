import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ValidationError } from "@/lib/auth/errors";
import { requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { updateUserSchema } from "@/lib/validators/auth";
import { toTenantContext } from "@/services/tenant-context";
import { updateUser } from "@/services/user.service";

const userIdParamSchema = z.uuid("ID pengguna tidak valid");

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner"]);
    const { id } = await context.params;

    const parsedId = userIdParamSchema.safeParse(id);
    if (!parsedId.success) {
      throw new ValidationError("ID pengguna tidak valid.");
    }

    const input = await parseJsonBody(request, updateUserSchema);
    const ctx = toTenantContext(session);
    const user = await updateUser(ctx, parsedId.data, input);

    return NextResponse.json({ user }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}