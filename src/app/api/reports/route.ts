import { NextResponse, type NextRequest } from "next/server";
import { requireRole } from "@/lib/auth/rbac";
import {
  handleApiError,
  parseOptionalUuidQueryParam,
} from "@/lib/http/api-response";
import {
  assertValidReportType,
  getBusinessReport,
} from "@/services/report.service";
import { toTenantContext } from "@/services/tenant-context";

export async function GET(request: NextRequest) {
  try {
    const session = await requireRole(["owner", "manager"]);
    const ctx = toTenantContext(session);
    const searchParams = request.nextUrl.searchParams;

    const outletId = parseOptionalUuidQueryParam(
      searchParams.get("outletId"),
      "ID outlet tidak valid.",
    );
    const dateFrom = searchParams.get("dateFrom")?.trim() || undefined;
    const dateTo = searchParams.get("dateTo")?.trim() || undefined;
    const reportType = assertValidReportType(
      searchParams.get("reportType") ?? undefined,
    );

    const report = await getBusinessReport(ctx, {
      dateFrom,
      dateTo,
      outletId,
      reportType,
    });

    return NextResponse.json({ report }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}