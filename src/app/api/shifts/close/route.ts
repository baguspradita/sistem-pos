import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { closeShiftSchema } from "@/lib/validators/shift";
import { closeShift } from "@/services/shift.service";
import { toTenantContext } from "@/services/tenant-context";

export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireAuth();
    const input = await parseJsonBody(request, closeShiftSchema);
    const ctx = toTenantContext(session);
    const shift = await closeShift(ctx, input);

    return NextResponse.json({ shift }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
