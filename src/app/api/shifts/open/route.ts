import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { openShiftSchema } from "@/lib/validators/shift";
import { openShift } from "@/services/shift.service";
import { toTenantContext } from "@/services/tenant-context";

export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireAuth();
    const input = await parseJsonBody(request, openShiftSchema);
    const ctx = toTenantContext(session);
    const shift = await openShift(ctx, input);

    return NextResponse.json({ shift }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
