import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { SALE_STATUSES, type SaleStatus } from "@/db/schema.mysql";
import { ValidationError } from "@/lib/auth/errors";
import { requireAuth } from "@/lib/auth/rbac";
import {
  assertSameOriginRequest,
  handleApiError,
  parseJsonBody,
  parseOptionalUuidQueryParam,
} from "@/lib/http/api-response";
import { createSaleSchema } from "@/lib/validators/sale";
import { createSale } from "@/services/checkout.service";
import {
  DEFAULT_SALES_LIST_LIMIT,
  listSales,
  MAX_SALES_LIST_LIMIT,
} from "@/services/sale.service";
import { toTenantContext } from "@/services/tenant-context";

const saleStatusQuerySchema = z.enum(SALE_STATUSES, {
  error: "Status transaksi tidak valid",
});

function parseOptionalStatus(raw: string | null): SaleStatus | undefined {
  if (raw === null || raw.trim() === "") {
    return undefined;
  }
  const parsed = saleStatusQuerySchema.safeParse(raw.trim());
  if (!parsed.success) {
    throw new ValidationError("Status transaksi harus completed atau voided.");
  }
  return parsed.data;
}

function parseLimitParam(raw: string | null): number {
  if (raw === null || raw.trim() === "") {
    return DEFAULT_SALES_LIST_LIMIT;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new ValidationError(
      `Parameter limit harus berupa bilangan bulat antara 1 dan ${MAX_SALES_LIST_LIMIT}.`,
    );
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_SALES_LIST_LIMIT) {
    throw new ValidationError(
      `Parameter limit harus antara 1 dan ${MAX_SALES_LIST_LIMIT}.`,
    );
  }
  return parsed;
}

export async function GET(request: NextRequest) {
  try {
    const session = await requireAuth();
    const ctx = toTenantContext(session);
    const searchParams = request.nextUrl.searchParams;

    const outletId = parseOptionalUuidQueryParam(
      searchParams.get("outletId"),
      "ID outlet tidak valid.",
    );
    const status = parseOptionalStatus(searchParams.get("status"));
    const dateFrom = searchParams.get("dateFrom")?.trim() || undefined;
    const dateTo = searchParams.get("dateTo")?.trim() || undefined;
    const limit = parseLimitParam(searchParams.get("limit"));

    const result = await listSales(ctx, {
      outletId,
      status,
      dateFrom,
      dateTo,
      limit,
    });

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    assertSameOriginRequest(request);
    const session = await requireAuth();
    const input = await parseJsonBody(request, createSaleSchema);
    const ctx = toTenantContext(session);
    const sale = await createSale(ctx, input);

    return NextResponse.json({ sale }, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
