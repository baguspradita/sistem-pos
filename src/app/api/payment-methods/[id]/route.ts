import { NextResponse, type NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
  parseUuidParam,
} from "@/lib/http/api-response";
import { updatePaymentMethodSchema } from "@/lib/validators/payment-method";
import { updatePaymentMethod } from "@/services/payment-method.service";
import { toTenantContext } from "@/services/tenant-context";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner", "manager"]);
    const { id } = await context.params;
    const paymentMethodId = parseUuidParam(
      id,
      "ID metode pembayaran tidak valid.",
    );

    const input = await parseJsonBody(request, updatePaymentMethodSchema);
    const ctx = toTenantContext(session);
    const paymentMethod = await updatePaymentMethod(ctx, paymentMethodId, input);

    return NextResponse.json({ paymentMethod }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}