import { NextResponse, type NextRequest } from "next/server";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { updateTenantSettingsSchema } from "@/lib/validators/auth";
import {
  getTenantSettings,
  updateTenantSettings,
} from "@/services/tenant.service";
import { toTenantContext } from "@/services/tenant-context";

export async function GET() {
  try {
    const session = await requireAuth();
    const ctx = toTenantContext(session);
    const settings = await getTenantSettings(ctx);
    return NextResponse.json({ settings }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner"]);
    const input = await parseJsonBody(request, updateTenantSettingsSchema);
    const ctx = toTenantContext(session);
    const settings = await updateTenantSettings(ctx, input);
    return NextResponse.json({ settings }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}