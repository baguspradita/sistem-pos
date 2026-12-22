import { db } from "@/db";
import type { TenantTimezone } from "@/db/schema.mysql";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import {
  businessDateString,
  listBusinessDatesInRange,
  parseBusinessDateRangeToUtc,
} from "@/lib/datetime";
import { listActiveOutletsByTenant } from "@/repositories/outlet.repository";
import {
  getDailyTrendAgg,
  getSalesByCategoryAgg,
  getSalesByItemAgg,
  getSalesByPaymentMethodAgg,
  getSalesSummaryAgg,
  listShiftsReport,
  type CategoryReportRow,
  type DailyTrendAggRow,
  type ItemReportRow,
  type PaymentMethodReportRow,
  type SalesSummaryAggRow,
  type ShiftReportRow,
} from "@/repositories/report.repository";
import { findTenantBusinessSettings } from "@/repositories/tenant.repository";
import { recordAnalyticsEvent } from "./analytics.service";
import { listUserOutlets, resolveOutlet } from "./outlet-context";
import type { TenantContext } from "./tenant-context";

export const ALLOWED_REPORT_TYPES = [
  "summary",
  "items",
  "categories",
  "shifts",
] as const;

export type ReportType = (typeof ALLOWED_REPORT_TYPES)[number];

const ALLOWED_REPORT_TYPE_SET: ReadonlySet<string> = new Set(
  ALLOWED_REPORT_TYPES,
);

export function assertValidReportType(
  raw: string | undefined,
): ReportType | undefined {
  if (raw === undefined || raw.trim() === "") {
    return undefined;
  }
  const normalized = raw.trim().toLowerCase();
  if (!ALLOWED_REPORT_TYPE_SET.has(normalized)) {
    throw new ValidationError("Parameter reportType tidak valid.");
  }
  return normalized as ReportType;
}

export interface BusinessReportInput {
  dateFrom?: string;
  dateTo?: string;
  outletId?: string;
  reportType?: string;
  recordViewEvent?: boolean;
}

export interface DailyTrendPointDto {
  date: string;
  revenue: number;
  transactionCount: number;
}

export interface BusinessReportSummaryDto extends SalesSummaryAggRow {
  averageTicket: number;
}

export interface BusinessReportDto {
  range: {
    dateFrom: string;
    dateTo: string;
  };
  timezone: TenantTimezone;
  outletId: string | null;
  summary: BusinessReportSummaryDto;
  dailyTrend: DailyTrendPointDto[];
  byPaymentMethod: PaymentMethodReportRow[];
  byItem: ItemReportRow[];
  byCategory: CategoryReportRow[];
  shifts: ShiftReportRow[];
}

function buildDailyTrend(
  dateKeys: string[],
  trendRows: DailyTrendAggRow[],
): DailyTrendPointDto[] {
  const rowByDate = new Map<string, DailyTrendAggRow>();
  for (const row of trendRows) {
    rowByDate.set(row.date, row);
  }

  return dateKeys.map((dateKey) => {
    const row = rowByDate.get(dateKey);
    return {
      date: dateKey,
      revenue: row?.revenue ?? 0,
      transactionCount: row?.transactionCount ?? 0,
    };
  });
}

async function resolveReportOutletScope(
  ctx: TenantContext,
  requestedOutletId?: string,
): Promise<{ outletIds: string[]; scopedOutletId: string | null }> {
  if (requestedOutletId) {
    const resolvedOutletId = await resolveOutlet(ctx, requestedOutletId);
    return { outletIds: [resolvedOutletId], scopedOutletId: resolvedOutletId };
  }

  const assignedOutlets = await listUserOutlets(ctx);
  if (assignedOutlets.length > 0) {
    return {
      outletIds: assignedOutlets.map((outlet) => outlet.id),
      scopedOutletId: null,
    };
  }

  if (ctx.role === "owner") {
    const tenantOutlets = await listActiveOutletsByTenant(db, ctx.tenantId);
    return {
      outletIds: tenantOutlets.map((outlet) => outlet.id),
      scopedOutletId: null,
    };
  }

  return { outletIds: [], scopedOutletId: null };
}

/**
 * Ringkasan penjualan hari ini khusus halaman dashboard agar tidak memicu
 * lima query agregasi tambahan (item, kategori, metode bayar, tren, shift).
 */
export async function getTodaySalesSummary(
  ctx: TenantContext,
): Promise<BusinessReportSummaryDto> {
  if (!canAccess(ctx.role, "reports:view")) {
    throw new ForbiddenError("Anda tidak memiliki izin melihat laporan.");
  }

  const tenant = await findTenantBusinessSettings(db, ctx.tenantId);
  if (!tenant) {
    throw new NotFoundError("Pengaturan usaha tidak ditemukan.");
  }

  const { outletIds } = await resolveReportOutletScope(ctx);
  const todayBusinessDate = businessDateString(new Date(), tenant.timezone);
  const range = parseBusinessDateRangeToUtc(
    todayBusinessDate,
    todayBusinessDate,
    tenant.timezone,
  );

  const summaryAgg = await getSalesSummaryAgg(db, {
    tenantId: ctx.tenantId,
    outletIds,
    startUtc: range.startUtc,
    endExclusiveUtc: range.endExclusiveUtc,
  });

  const averageTicket =
    summaryAgg.completedCount > 0
      ? Math.round(summaryAgg.completedRevenue / summaryAgg.completedCount)
      : 0;

  return {
    ...summaryAgg,
    averageTicket,
  };
}

export async function getBusinessReport(
  ctx: TenantContext,
  input: BusinessReportInput = {},
): Promise<BusinessReportDto> {
  if (!canAccess(ctx.role, "reports:view")) {
    throw new ForbiddenError("Anda tidak memiliki izin melihat laporan.");
  }

  const reportType = assertValidReportType(input.reportType) ?? "summary";

  const tenant = await findTenantBusinessSettings(db, ctx.tenantId);
  if (!tenant) {
    throw new NotFoundError("Pengaturan usaha tidak ditemukan.");
  }

  const { outletIds, scopedOutletId } = await resolveReportOutletScope(
    ctx,
    input.outletId,
  );

  const todayBusinessDate = businessDateString(new Date(), tenant.timezone);
  const rawDateFrom = input.dateFrom?.trim() || todayBusinessDate;
  const rawDateTo = input.dateTo?.trim() || todayBusinessDate;
  const range = parseBusinessDateRangeToUtc(
    rawDateFrom,
    rawDateTo,
    tenant.timezone,
  );
  const dateKeys = listBusinessDatesInRange(range.dateFrom, range.dateTo);

  const filter = {
    tenantId: ctx.tenantId,
    outletIds,
    startUtc: range.startUtc,
    endExclusiveUtc: range.endExclusiveUtc,
  };

  const [
    summaryAgg,
    byPaymentMethod,
    dailyTrendAgg,
    byItem,
    byCategory,
    shifts,
  ] = await Promise.all([
    getSalesSummaryAgg(db, filter),
    getSalesByPaymentMethodAgg(db, filter),
    getDailyTrendAgg(db, filter, tenant.timezone),
    getSalesByItemAgg(db, filter),
    getSalesByCategoryAgg(db, filter),
    listShiftsReport(db, filter),
  ]);

  const dailyTrend = buildDailyTrend(dateKeys, dailyTrendAgg);
  const averageTicket =
    summaryAgg.completedCount > 0
      ? Math.round(summaryAgg.completedRevenue / summaryAgg.completedCount)
      : 0;

  if (input.recordViewEvent !== false) {
    await recordAnalyticsEvent(db, {
      tenantId: ctx.tenantId,
      eventName: "report_viewed",
      properties: {
        reportType,
        daySpan: dateKeys.length,
      },
    });
  }

  return {
    range: {
      dateFrom: range.dateFrom,
      dateTo: range.dateTo,
    },
    timezone: tenant.timezone,
    outletId: scopedOutletId,
    summary: {
      ...summaryAgg,
      averageTicket,
    },
    dailyTrend,
    byPaymentMethod,
    byItem,
    byCategory,
    shifts,
  };
}