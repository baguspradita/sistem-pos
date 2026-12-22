import { NextResponse, type NextRequest } from "next/server";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { createCategorySchema } from "@/lib/validators/catalog";
import { createCategory, listCategories } from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

export async function GET() {
  try {
    const session = await requireAuth();
    const ctx = toTenantContext(session);
    const categories = await listCategories(ctx);
    return NextResponse.json({ categories }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner", "manager"]);
    const input = await parseJsonBody(request, createCategorySchema);
    const ctx = toTenantContext(session);
    const category = await createCategory(ctx, input);
    return NextResponse.json({ category }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
