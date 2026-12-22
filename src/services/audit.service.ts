import { and, asc, count, desc, eq, gte, lt, type SQL } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { db, type Database } from "@/db";
import { auditLogs } from "@/db/schema.mysql";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import { parseBusinessDateRangeToUtc } from "@/lib/datetime";
import { findTenantBusinessSettings } from "@/repositories/tenant.repository";
import type { TenantContext } from "./tenant-context";

export const DEFAULT_AUDIT_LOGS_LIMIT = 25;
export const MAX_AUDIT_LOGS_LIMIT = 100;
export const MAX_AUDIT_LOGS_PAGE = 1000;

const SENSITIVE_AUDIT_KEY_PATTERN =
  /^(password|passwordhash|pin|pinhash|secret|token|authorization|apikey)$/i;
const REDACTED_VALUE = "[REDACTED]";

function redactAuditValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (value instanceof Date) {
    return value;
  }
  if (seen.has(value)) {
    return "[CIRCULAR]";
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactAuditValue(item, seen));
    }
    const redacted: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (SENSITIVE_AUDIT_KEY_PATTERN.test(key)) {
        redacted[key] = REDACTED_VALUE;
      } else {
        redacted[key] = redactAuditValue(entry, seen);
      }
    }
    return redacted;
  } finally {
    seen.delete(value);
  }
}

/**
 * Menyaring field kredensial/secret secara rekursif sebelum ditulis ke audit_logs.
 */
export function redactSensitiveAuditFields(
  value: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!value) {
    return null;
  }
  return redactAuditValue(value, new WeakSet<object>()) as Record<
    string,
    unknown
  >;
}

export type DbExecutor = Pick<
  Database,
  "insert" | "select" | "update" | "delete" | "query"
>;

export type AuditInsertExecutor = Pick<Database, "insert">;

export interface AuditLogInput {
  tenantId: string;
  actorId: string | null;
  actorNameSnapshot: string;
  action: string;
  entityType: string;
  entityId: string;
  beforeValue?: Record<string, unknown> | null;
  afterValue?: Record<string, unknown> | null;
}

export interface AuditLogDto {
  id: string;
  tenantId: string;
  actorId: string | null;
  actorNameSnapshot: string;
  action: string;
  entityType: string;
  entityId: string;
  beforeValue: Record<string, unknown> | null;
  afterValue: Record<string, unknown> | null;
  createdAt: Date;
}

export interface ListAuditLogsInput {
  action?: string;
  entityType?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  limit?: number;
}

export interface AuditLogListResult {
  items: AuditLogDto[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  filters: {
    actions: string[];
    entityTypes: string[];
  };
}

export async function recordAuditLog(
  txOrDb: AuditInsertExecutor,
  input: AuditLogInput,
): Promise<string> {
  const auditId = uuidv7();

  await txOrDb.insert(auditLogs).values({
    id: auditId,
    tenantId: input.tenantId,
    actorId: input.actorId,
    actorNameSnapshot: input.actorNameSnapshot.slice(0, 160),
    action: input.action.slice(0, 64),
    entityType: input.entityType.slice(0, 64),
    entityId: input.entityId,
    beforeValue: redactSensitiveAuditFields(input.beforeValue),
    afterValue: redactSensitiveAuditFields(input.afterValue),
  });

  return auditId;
}

/**
 * Mengambil log audit secara read-only khusus Pemilik (owner).
 * Tidak ada operasi ubah atau hapus demi integritas jejak audit (FR-AUD-01/02).
 */
export async function listAuditLogs(
  ctx: TenantContext,
  input: ListAuditLogsInput = {},
): Promise<AuditLogListResult> {
  if (!canAccess(ctx.role, "audit:view")) {
    throw new ForbiddenError(
      "Log audit hanya dapat diakses oleh Pemilik usaha.",
    );
  }

  const page = input.page ?? 1;
  const limit = input.limit ?? DEFAULT_AUDIT_LOGS_LIMIT;

  if (!Number.isSafeInteger(page) || page < 1 || page > MAX_AUDIT_LOGS_PAGE) {
    throw new ValidationError(
      `Parameter page harus bilangan bulat antara 1 dan ${MAX_AUDIT_LOGS_PAGE}.`,
    );
  }
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_AUDIT_LOGS_LIMIT
  ) {
    throw new ValidationError(
      `Parameter limit harus bilangan bulat antara 1 dan ${MAX_AUDIT_LOGS_LIMIT}.`,
    );
  }

  const action = input.action?.trim() || undefined;
  const entityType = input.entityType?.trim() || undefined;

  if (action && action.length > 64) {
    throw new ValidationError("Parameter action maksimal 64 karakter.");
  }
  if (entityType && entityType.length > 64) {
    throw new ValidationError("Parameter entityType maksimal 64 karakter.");
  }

  const conditions: SQL<unknown>[] = [eq(auditLogs.tenantId, ctx.tenantId)];

  if (action) {
    conditions.push(eq(auditLogs.action, action));
  }
  if (entityType) {
    conditions.push(eq(auditLogs.entityType, entityType));
  }

  const dateFrom = input.dateFrom?.trim() || undefined;
  const dateTo = input.dateTo?.trim() || undefined;

  if (dateFrom || dateTo) {
    const tenant = await findTenantBusinessSettings(db, ctx.tenantId);
    if (!tenant) {
      throw new NotFoundError("Pengaturan usaha tidak ditemukan.");
    }

    if (dateFrom && dateTo) {
      const range = parseBusinessDateRangeToUtc(
        dateFrom,
        dateTo,
        tenant.timezone,
      );
      conditions.push(
        gte(auditLogs.createdAt, range.startUtc),
        lt(auditLogs.createdAt, range.endExclusiveUtc),
      );
    } else if (dateFrom) {
      const range = parseBusinessDateRangeToUtc(
        dateFrom,
        dateFrom,
        tenant.timezone,
      );
      conditions.push(gte(auditLogs.createdAt, range.startUtc));
    } else if (dateTo) {
      const range = parseBusinessDateRangeToUtc(
        dateTo,
        dateTo,
        tenant.timezone,
      );
      conditions.push(lt(auditLogs.createdAt, range.endExclusiveUtc));
    }
  }

  const whereClause = and(...conditions);
  const offset = (page - 1) * limit;

  const shouldFetchFilters = page === 1;

  const [rows, countRows, actionRows, entityTypeRows] = await Promise.all([
    db
      .select({
        id: auditLogs.id,
        tenantId: auditLogs.tenantId,
        actorId: auditLogs.actorId,
        actorNameSnapshot: auditLogs.actorNameSnapshot,
        action: auditLogs.action,
        entityType: auditLogs.entityType,
        entityId: auditLogs.entityId,
        beforeValue: auditLogs.beforeValue,
        afterValue: auditLogs.afterValue,
        createdAt: auditLogs.createdAt,
      })
      .from(auditLogs)
      .where(whereClause)
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(limit)
      .offset(offset),
    db.select({ total: count() }).from(auditLogs).where(whereClause),
    shouldFetchFilters
      ? db
          .selectDistinct({ action: auditLogs.action })
          .from(auditLogs)
          .where(eq(auditLogs.tenantId, ctx.tenantId))
          .orderBy(asc(auditLogs.action))
      : Promise.resolve([]),
    shouldFetchFilters
      ? db
          .selectDistinct({ entityType: auditLogs.entityType })
          .from(auditLogs)
          .where(eq(auditLogs.tenantId, ctx.tenantId))
          .orderBy(asc(auditLogs.entityType))
      : Promise.resolve([]),
  ]);

  const total = Number(countRows[0]?.total ?? 0);

  return {
    items: rows,
    pagination: {
      page,
      limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    },
    filters: {
      actions: actionRows.map((row) => row.action),
      entityTypes: entityTypeRows.map((row) => row.entityType),
    },
  };
}