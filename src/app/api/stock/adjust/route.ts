import { NextResponse, type NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { adjustStockSchema } from "@/lib/validators/stock";
import { adjustStock } from "@/services/stock.service";
import { toTenantContext } from "@/services/tenant-context";

export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner", "manager"]);
    const input = await parseJsonBody(request, adjustStockSchema);
    const ctx = toTenantContext(session);
    const adjustment = await adjustStock(ctx, input);

    return NextResponse.json({ adjustment }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}