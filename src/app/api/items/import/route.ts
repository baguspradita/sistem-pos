import { NextResponse, type NextRequest } from "next/server";
import { requireAuth, requireRole } from "@/lib/auth/rbac";
import { buildCatalogCsvTemplate } from "@/lib/csv/catalog-csv";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
} from "@/lib/http/api-response";
import { importItemsCsvSchema } from "@/lib/validators/catalog";
import {
  CsvImportValidationError,
  importItemsFromCsv,
} from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";

export async function GET() {
  try {
    await requireAuth();
    const csvContent = buildCatalogCsvTemplate();
    return new NextResponse(csvContent, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition":
          'attachment; filename="template-impor-katalog.csv"',
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireRole(["owner", "manager"]);
    const input = await parseJsonBody(request, importItemsCsvSchema);
    const ctx = toTenantContext(session);
    const result = await importItemsFromCsv(ctx, input);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof CsvImportValidationError) {
      return NextResponse.json(
        {
          error: error.message,
          code: error.code,
          ...(error.details ? { details: error.details } : {}),
          ...error.importResult,
        },
        { status: error.statusCode },
      );
    }
    return handleApiError(error);
  }
}
