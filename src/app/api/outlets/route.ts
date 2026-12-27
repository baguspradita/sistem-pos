import { NextResponse, type NextRequest } from "next/server";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { createOutletSchema } from "@/lib/validators/outlet";
import {
  createOutlet,
  listOutletsWithEntitlement,
} from "@/services/outlet.service";
import { toTenantContext } from "@/services/tenant-context";

export async function GET() {
  try {
    const session = await requireAuth();
    const ctx = toTenantContext(session);
    const result = await listOutletsWithEntitlement(ctx);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner"]);
    const ctx = toTenantContext(session);
    const input = await parseJsonBody(request, createOutletSchema);
    const result = await createOutlet(ctx, input);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}