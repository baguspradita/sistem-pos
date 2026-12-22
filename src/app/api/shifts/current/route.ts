import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import {
  handleApiError,
  parseOptionalUuidQueryParam,
} from "@/lib/http/api-response";
import { getCurrentShift } from "@/services/shift.service";
import { toTenantContext } from "@/services/tenant-context";

export async function GET(request: NextRequest) {
  try {
    const session = await requireAuth();
    const ctx = toTenantContext(session);
    const outletId = parseOptionalUuidQueryParam(
      request.nextUrl.searchParams.get("outletId"),
      "ID outlet tidak valid.",
    );

    const result = await getCurrentShift(ctx, outletId);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}