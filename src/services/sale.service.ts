import { db } from "@/db";
import type {
  PaymentMethodType,
  ReceiptWidth,
  SaleStatus,
  TenantTimezone,
} from "@/db/schema.mysql";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import { listPaymentsBySale, listPaymentsBySaleIds } from "@/repositories/payment.repository";
import {
  findSaleDetailHeader,
  listSaleItems,
  listSalesWithCashier,
} from "@/repositories/sale.repository";
import {
  findTenantBusinessSettings,
  findTenantReceiptConfig,
} from "@/repositories/tenant.repository";
import { resolveOutlet } from "./outlet-context";
import type { TenantContext } from "./tenant-context";

export const DEFAULT_SALES_LIST_LIMIT = 50;
export const MAX_SALES_LIST_LIMIT = 100;

const TIMEZONE_UTC_OFFSETS: Record<TenantTimezone, string> = {
  "Asia/Jakarta": "+07:00",
  "Asia/Makassar": "+08:00",
  "Asia/Jayapura": "+09:00",
};

const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export interface SalePaymentSummaryDto {
  id: string;
  paymentMethodId: string | null;
  methodName: string;
  methodType: PaymentMethodType;
  amount: number;
  cashReceived: number | null;
  changeAmount: number | null;
  referenceNumber: string | null;
}

export interface SaleListItemDto {
  id: string;
  outletId: string;
  shiftId: string | null;
  cashierId: string;
  cashierName: string;
  receiptNumber: string;
  subtotal: number;
  total: number;
  clientTotal: number;
  hasPriceDiscrepancy: boolean;
  status: SaleStatus;
  voidReason: string | null;
  voidedBy: string | null;
  voidedAt: Date | null;
  soldAt: Date;
  createdAt: Date;
  paymentMethodName: string | null;
  paymentMethodType: PaymentMethodType | null;
  payments: SalePaymentSummaryDto[];
}

export interface SaleListResultDto {
  outletId: string;
  sales: SaleListItemDto[];
}

export interface SaleDetailResultDto {
  sale: {
    id: string;
    tenantId: string;
    outletId: string;
    outletName: string;
    shiftId: string | null;
    cashierId: string;
    cashierName: string;
    idempotencyKey: string;
    receiptNumber: string;
    subtotal: number;
    total: number;
    clientTotal: number;
    hasPriceDiscrepancy: boolean;
    status: SaleStatus;
    voidReason: string | null;
    voidedBy: string | null;
    voidedByName: string | null;
    voidedAt: Date | null;
    soldAt: Date;
    createdAt: Date;
  };
  items: {
    id: string;
    itemId: string | null;
    name: string;
    unitName: string;
    unitAllowDecimal: boolean;
    unitPrice: number;
    quantity: string;
    subtotal: number;
  }[];
  payments: (SalePaymentSummaryDto & { createdAt: Date })[];
  tenant: {
    name: string;
    address: string | null;
    phone: string | null;
    logoUrl: string | null;
    receiptWidth: ReceiptWidth;
    receiptHeader: string | null;
    receiptFooter: string | null;
  };
}

function parseValidatedDateOnly(raw: string): {
  year: number;
  month: number;
  day: number;
} {
  const match = DATE_ONLY_PATTERN.exec(raw);
  if (!match) {
    throw new ValidationError("Format tanggal harus YYYY-MM-DD atau ISO 8601.");
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));

  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    throw new ValidationError("Tanggal filter tidak valid.");
  }

  return { year, month, day };
}

function resolveDateBounds(
  dateFromRaw: string | undefined,
  dateToRaw: string | undefined,
  timezone: TenantTimezone,
): {
  soldAtFrom?: Date;
  soldAtToExclusive?: Date;
  soldAtToInclusive?: Date;
} {
  const offset = TIMEZONE_UTC_OFFSETS[timezone];
  let soldAtFrom: Date | undefined;
  let soldAtToExclusive: Date | undefined;
  let soldAtToInclusive: Date | undefined;

  if (dateFromRaw) {
    if (DATE_ONLY_PATTERN.test(dateFromRaw)) {
      parseValidatedDateOnly(dateFromRaw);
      soldAtFrom = new Date(`${dateFromRaw}T00:00:00.000${offset}`);
    } else {
      const parsed = new Date(dateFromRaw);
      if (Number.isNaN(parsed.getTime())) {
        throw new ValidationError("Format parameter dateFrom tidak valid.");
      }
      soldAtFrom = parsed;
    }
  }

  if (dateToRaw) {
    if (DATE_ONLY_PATTERN.test(dateToRaw)) {
      const { year, month, day } = parseValidatedDateOnly(dateToRaw);
      const nextDay = new Date(Date.UTC(year, month - 1, day + 1));
      const nextDateKey = nextDay.toISOString().slice(0, 10);
      soldAtToExclusive = new Date(`${nextDateKey}T00:00:00.000${offset}`);
    } else {
      const parsed = new Date(dateToRaw);
      if (Number.isNaN(parsed.getTime())) {
        throw new ValidationError("Format parameter dateTo tidak valid.");
      }
      soldAtToInclusive = parsed;
    }
  }

  if (soldAtFrom && soldAtToExclusive) {
    if (soldAtFrom.getTime() >= soldAtToExclusive.getTime()) {
      throw new ValidationError(
        "Tanggal mulai tidak boleh melebihi tanggal akhir.",
      );
    }
  } else if (soldAtFrom && soldAtToInclusive) {
    if (soldAtFrom.getTime() > soldAtToInclusive.getTime()) {
      throw new ValidationError(
        "Tanggal mulai tidak boleh melebihi tanggal akhir.",
      );
    }
  }

  return { soldAtFrom, soldAtToExclusive, soldAtToInclusive };
}

export async function listSales(
  ctx: TenantContext,
  options: {
    outletId?: string;
    status?: SaleStatus;
    dateFrom?: string;
    dateTo?: string;
    limit?: number;
  } = {},
): Promise<SaleListResultDto> {
  if (!canAccess(ctx.role, "sales:read")) {
    throw new ForbiddenError(
      "Anda tidak memiliki izin melihat riwayat transaksi.",
    );
  }

  const limit = options.limit ?? DEFAULT_SALES_LIST_LIMIT;
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_SALES_LIST_LIMIT
  ) {
    throw new ValidationError(
      `Parameter limit harus antara 1 dan ${MAX_SALES_LIST_LIMIT}.`,
    );
  }

  const outletId = await resolveOutlet(ctx, options.outletId);
  const dateFrom = options.dateFrom?.trim() || undefined;
  const dateTo = options.dateTo?.trim() || undefined;

  let bounds: {
    soldAtFrom?: Date;
    soldAtToExclusive?: Date;
    soldAtToInclusive?: Date;
  } = {};

  if (dateFrom || dateTo) {
    let timezone: TenantTimezone = "Asia/Jakarta";
    if (
      (dateFrom && DATE_ONLY_PATTERN.test(dateFrom)) ||
      (dateTo && DATE_ONLY_PATTERN.test(dateTo))
    ) {
      const tenant = await findTenantBusinessSettings(db, ctx.tenantId);
      if (!tenant) {
        throw new NotFoundError("Pengaturan usaha tidak ditemukan.");
      }
      timezone = tenant.timezone;
    }
    bounds = resolveDateBounds(dateFrom, dateTo, timezone);
  }

  const saleRows = await listSalesWithCashier(db, {
    tenantId: ctx.tenantId,
    outletId,
    status: options.status,
    ...bounds,
    limit,
  });

  if (saleRows.length === 0) {
    return { outletId, sales: [] };
  }

  const paymentRows = await listPaymentsBySaleIds(
    db,
    ctx.tenantId,
    saleRows.map((row) => row.id),
  );

  const paymentsBySaleId = new Map<string, SalePaymentSummaryDto[]>();
  for (const payment of paymentRows) {
    const entry: SalePaymentSummaryDto = {
      id: payment.id,
      paymentMethodId: payment.paymentMethodId,
      methodName: payment.methodNameSnapshot,
      methodType: payment.methodType,
      amount: payment.amount,
      cashReceived: payment.cashReceived,
      changeAmount: payment.changeAmount,
      referenceNumber: payment.referenceNumber,
    };
    const existing = paymentsBySaleId.get(payment.saleId);
    if (existing) {
      existing.push(entry);
    } else {
      paymentsBySaleId.set(payment.saleId, [entry]);
    }
  }

  return {
    outletId,
    sales: saleRows.map((sale) => {
      const salePayments = paymentsBySaleId.get(sale.id) ?? [];
      const primaryPayment = salePayments[0];
      return {
        id: sale.id,
        outletId: sale.outletId,
        shiftId: sale.shiftId,
        cashierId: sale.cashierId,
        cashierName: sale.cashierName,
        receiptNumber: sale.receiptNumber,
        subtotal: sale.subtotal,
        total: sale.total,
        clientTotal: sale.clientTotal,
        hasPriceDiscrepancy: sale.hasPriceDiscrepancy,
        status: sale.status,
        voidReason: sale.voidReason,
        voidedBy: sale.voidedBy,
        voidedAt: sale.voidedAt,
        soldAt: sale.soldAt,
        createdAt: sale.createdAt,
        paymentMethodName: primaryPayment?.methodName ?? null,
        paymentMethodType: primaryPayment?.methodType ?? null,
        payments: salePayments,
      };
    }),
  };
}

export async function getSaleDetail(
  ctx: TenantContext,
  saleId: string,
): Promise<SaleDetailResultDto> {
  if (!canAccess(ctx.role, "sales:read")) {
    throw new ForbiddenError(
      "Anda tidak memiliki izin melihat detail transaksi.",
    );
  }

  const header = await findSaleDetailHeader(db, ctx.tenantId, saleId);
  if (!header) {
    throw new NotFoundError("Transaksi tidak ditemukan.");
  }

  const [itemRows, paymentRows, tenantConfig] = await Promise.all([
    listSaleItems(db, ctx.tenantId, saleId),
    listPaymentsBySale(db, ctx.tenantId, saleId),
    findTenantReceiptConfig(db, ctx.tenantId),
  ]);

  if (!tenantConfig) {
    throw new NotFoundError("Pengaturan usaha tidak ditemukan.");
  }

  return {
    sale: {
      id: header.id,
      tenantId: header.tenantId,
      outletId: header.outletId,
      outletName: header.outletName,
      shiftId: header.shiftId,
      cashierId: header.cashierId,
      cashierName: header.cashierName,
      idempotencyKey: header.idempotencyKey,
      receiptNumber: header.receiptNumber,
      subtotal: header.subtotal,
      total: header.total,
      clientTotal: header.clientTotal,
      hasPriceDiscrepancy: header.hasPriceDiscrepancy,
      status: header.status,
      voidReason: header.voidReason,
      voidedBy: header.voidedBy,
      voidedByName: header.voidedByName ?? null,
      voidedAt: header.voidedAt,
      soldAt: header.soldAt,
      createdAt: header.createdAt,
    },
    items: itemRows.map((item) => ({
      id: item.id,
      itemId: item.itemId,
      name: item.itemNameSnapshot,
      unitName: item.unitNameSnapshot,
      unitAllowDecimal: item.unitAllowDecimalSnapshot,
      unitPrice: item.priceSnapshot,
      quantity: item.quantity,
      subtotal: item.subtotal,
    })),
    payments: paymentRows.map((payment) => ({
      id: payment.id,
      paymentMethodId: payment.paymentMethodId,
      methodName: payment.methodNameSnapshot,
      methodType: payment.methodType,
      amount: payment.amount,
      cashReceived: payment.cashReceived,
      changeAmount: payment.changeAmount,
      referenceNumber: payment.referenceNumber,
      createdAt: payment.createdAt,
    })),
    tenant: {
      name: tenantConfig.name,
      address: tenantConfig.address,
      phone: tenantConfig.phone,
      logoUrl: tenantConfig.logoUrl,
      receiptWidth: tenantConfig.receiptWidth,
      receiptHeader: tenantConfig.receiptHeader,
      receiptFooter: tenantConfig.receiptFooter,
    },
  };
}