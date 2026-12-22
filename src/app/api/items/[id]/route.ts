import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ValidationError } from "@/lib/auth/errors";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { updateItemSchema } from "@/lib/validators/catalog";
import { getItemDetail, updateItem } from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

const itemIdParamSchema = z.uuid("ID item tidak valid");

function parseItemId(rawId: string): string {
  const parsedId = itemIdParamSchema.safeParse(rawId);
  if (!parsedId.success) {
    throw new ValidationError("ID item tidak valid.");
  }
  return parsedId.data;
}

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireAuth();
    const { id } = await context.params;
    const itemId = parseItemId(id);
    const ctx = toTenantContext(session);
    const item = await getItemDetail(ctx, itemId);

    return NextResponse.json({ item }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner", "manager"]);
    const { id } = await context.params;
    const itemId = parseItemId(id);
    const input = await parseJsonBody(request, updateItemSchema);
    const ctx = toTenantContext(session);
    const item = await updateItem(ctx, itemId, input);

    return NextResponse.json({ item }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
