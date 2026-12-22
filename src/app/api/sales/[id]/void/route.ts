import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { ValidationError } from "@/lib/auth/errors";
import { requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { voidSaleSchema } from "@/lib/validators/sale";
import { toTenantContext } from "@/services/tenant-context";
import { voidSale } from "@/services/void.service";

const saleIdParamSchema = z.uuid("ID transaksi tidak valid");

function parseSaleId(rawId: string): string {
  const parsedId = saleIdParamSchema.safeParse(rawId);
  if (!parsedId.success) {
    throw new ValidationError("ID transaksi tidak valid.");
  }
  return parsedId.data;
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner", "manager"]);
    const { id } = await context.params;
    const saleId = parseSaleId(id);
    const input = await parseJsonBody(request, voidSaleSchema);
    const ctx = toTenantContext(session);
    const sale = await voidSale(ctx, saleId, input);

    return NextResponse.json({ sale }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
