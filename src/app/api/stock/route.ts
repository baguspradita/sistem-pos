import { NextResponse, type NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import {
  handleApiError,
  parseOptionalUuidQueryParam,
} from "@/lib/http/api-response";
import { listStockOverview } from "@/services/stock.service";
import { toTenantContext } from "@/services/tenant-context";

export async function GET(request: NextRequest) {
  try {
    const session = await requireAuth();
    const ctx = toTenantContext(session);
    const searchParams = request.nextUrl.searchParams;

    const outletId = parseOptionalUuidQueryParam(
      searchParams.get("outletId"),
      "ID outlet tidak valid.",
    );
    const search = searchParams.get("search") ?? undefined;

    const overview = await listStockOverview(ctx, { outletId, search });
    return NextResponse.json(overview, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}