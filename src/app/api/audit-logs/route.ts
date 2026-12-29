import { NextResponse, type NextRequest } from "next/server";
import { ValidationError } from "@/lib/auth/errors";
import { requireRole } from "@/lib/auth/rbac";
import { handleApiError } from "@/lib/http/api-response";
import {
  DEFAULT_AUDIT_LOGS_LIMIT,
  listAuditLogs,
  MAX_AUDIT_LOGS_LIMIT,
  MAX_AUDIT_LOGS_PAGE,
} from "@/services/audit.service";
import { toTenantContext } from "@/services/tenant-context";

function parsePositiveIntParam(
  raw: string | null,
  paramName: string,
  defaultValue: number,
  maxValue?: number,
): number {
  if (raw === null || raw.trim() === "") {
    return defaultValue;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new ValidationError(
      maxValue !== undefined
        ? `Parameter ${paramName} harus berupa bilangan bulat antara 1 dan ${maxValue}.`
        : `Parameter ${paramName} harus berupa bilangan bulat positif.`,
    );
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < 1 ||
    (maxValue !== undefined && parsed > maxValue)
  ) {
    throw new ValidationError(
      maxValue !== undefined
        ? `Parameter ${paramName} harus antara 1 dan ${maxValue}.`
        : `Parameter ${paramName} harus minimal 1.`,
    );
  }
  return parsed;
}

function parseOptionalFilterText(
  raw: string | null,
  paramName: string,
): string | undefined {
  if (raw === null || raw.trim() === "") {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length > 64) {
    throw new ValidationError(`Parameter ${paramName} maksimal 64 karakter.`);
  }
  return trimmed;
}

export async function GET(request: NextRequest) {
  try {
    const session = await requireRole(["owner"]);
    const ctx = toTenantContext(session);
    const searchParams = request.nextUrl.searchParams;

    const action = parseOptionalFilterText(
      searchParams.get("action"),
      "action",
    );
    const entityType = parseOptionalFilterText(
      searchParams.get("entityType"),
      "entityType",
    );
    const actorId = parseOptionalFilterText(
      searchParams.get("actorId"),
      "actorId",
    );
    const dateFrom = searchParams.get("dateFrom")?.trim() || undefined;
    const dateTo = searchParams.get("dateTo")?.trim() || undefined;
    const page = parsePositiveIntParam(
      searchParams.get("page"),
      "page",
      1,
      MAX_AUDIT_LOGS_PAGE,
    );
    const limit = parsePositiveIntParam(
      searchParams.get("limit"),
      "limit",
      DEFAULT_AUDIT_LOGS_LIMIT,
      MAX_AUDIT_LOGS_LIMIT,
    );

    const auditLogs = await listAuditLogs(ctx, {
      action,
      entityType,
      actorId,
      dateFrom,
      dateTo,
      page,
      limit,
    });

    return NextResponse.json({ auditLogs }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}