import { NextResponse, type NextRequest } from "next/server";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseBooleanQueryParam,
  parseJsonBody,
} from "@/lib/http/api-response";
import { createPaymentMethodSchema } from "@/lib/validators/payment-method";
import {
  createPaymentMethod,
  listPaymentMethods,
} from "@/services/payment-method.service";
import { toTenantContext } from "@/services/tenant-context";

export async function GET(request: NextRequest) {
  try {
    const session = await requireAuth();
    const ctx = toTenantContext(session);
    const includeInactive = parseBooleanQueryParam(
      request.nextUrl.searchParams.get("includeInactive"),
      "includeInactive",
    );

    const paymentMethods = await listPaymentMethods(ctx, { includeInactive });
    return NextResponse.json({ paymentMethods }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner", "manager"]);
    const input = await parseJsonBody(request, createPaymentMethodSchema);
    const ctx = toTenantContext(session);
    const paymentMethod = await createPaymentMethod(ctx, input);

    return NextResponse.json({ paymentMethod }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}