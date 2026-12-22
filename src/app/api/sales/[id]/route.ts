import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { handleApiError, parseUuidParam } from "@/lib/http/api-response";
import { getSaleDetail } from "@/services/sale.service";
import { toTenantContext } from "@/services/tenant-context";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const session = await requireAuth();
    const { id } = await context.params;
    const saleId = parseUuidParam(id, "ID transaksi tidak valid.");

    const ctx = toTenantContext(session);
    const detail = await getSaleDetail(ctx, saleId);

    return NextResponse.json(detail, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}