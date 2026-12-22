import { NextResponse, type NextRequest } from "next/server";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { createUnitSchema } from "@/lib/validators/catalog";
import { createUnit, listUnits } from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

export async function GET() {
  try {
    const session = await requireAuth();
    const ctx = toTenantContext(session);
    const units = await listUnits(ctx);
    return NextResponse.json({ units }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner", "manager"]);
    const input = await parseJsonBody(request, createUnitSchema);
    const ctx = toTenantContext(session);
    const unit = await createUnit(ctx, input);
    return NextResponse.json({ unit }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
