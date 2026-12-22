import type { ReceiptVoidInfo } from "@/components/pos/pos-receipt-dialog";
import type {
  PosTenantInfo,
  SerializedCheckoutSale,
} from "@/components/pos/pos-types";
import type {
  PaymentMethodType,
  ReceiptWidth,
  SaleStatus,
} from "@/db/schema.mysql";

export interface TransactionOutletOption {
  id: string;
  name: string;
}

export interface SerializedSalePaymentSummary {
  id: string;
  paymentMethodId: string | null;
  methodName: string;
  methodType: PaymentMethodType;
  amount: number;
  cashReceived: number | null;
  changeAmount: number | null;
  referenceNumber: string | null;
}

export interface SerializedSaleListItem {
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
  voidedAt: string | null;
  soldAt: string;
  createdAt: string;
  paymentMethodName: string | null;
  paymentMethodType: PaymentMethodType | null;
  payments: SerializedSalePaymentSummary[];
}

export interface SerializedSaleDetailResponse {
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
    voidedAt: string | null;
    soldAt: string;
    createdAt: string;
  };
  items: Array<{
    id: string;
    itemId: string | null;
    name: string;
    unitName: string;
    unitAllowDecimal: boolean;
    unitPrice: number;
    quantity: string;
    subtotal: number;
  }>;
  payments: Array<
    SerializedSalePaymentSummary & {
      createdAt: string;
    }
  >;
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

export type TransactionStatusFilter = "all" | SaleStatus;

export function buildSalesQueryUrl(filters: {
  outletId: string;
  dateFrom: string;
  dateTo: string;
  status: TransactionStatusFilter;
}): string {
  const params = new URLSearchParams();
  if (filters.outletId) {
    params.set("outletId", filters.outletId);
  }
  const trimmedFrom = filters.dateFrom.trim();
  if (trimmedFrom.length > 0) {
    params.set("dateFrom", trimmedFrom);
  }
  const trimmedTo = filters.dateTo.trim();
  if (trimmedTo.length > 0) {
    params.set("dateTo", trimmedTo);
  }
  if (filters.status === "completed" || filters.status === "voided") {
    params.set("status", filters.status);
  }

  const query = params.toString();
  return query ? `/api/sales?${query}` : "/api/sales";
}

export function mapSaleDetailToReceipt(
  detail: SerializedSaleDetailResponse,
  baseTenant: PosTenantInfo,
  multiOutlet: boolean,
): {
  sale: SerializedCheckoutSale;
  tenant: PosTenantInfo;
  cashierName: string;
  outletName: string | null;
  voidInfo: ReceiptVoidInfo | null;
} {
  const primaryPayment = detail.payments[0] ?? null;

  return {
    sale: {
      id: detail.sale.id,
      receiptNumber: detail.sale.receiptNumber,
      status: detail.sale.status,
      outletId: detail.sale.outletId,
      shiftId: detail.sale.shiftId,
      subtotal: detail.sale.subtotal,
      total: detail.sale.total,
      clientTotal: detail.sale.clientTotal,
      hasPriceDiscrepancy: detail.sale.hasPriceDiscrepancy,
      cashReceived: primaryPayment?.cashReceived ?? null,
      changeAmount: primaryPayment?.changeAmount ?? null,
      referenceNumber: primaryPayment?.referenceNumber ?? null,
      paymentMethod: primaryPayment
        ? {
            name: primaryPayment.methodName,
            type: primaryPayment.methodType,
          }
        : null,
      soldAt: detail.sale.soldAt,
      items: detail.items.map((item) => ({
        itemId: item.itemId,
        name: item.name,
        unitName: item.unitName,
        unitAllowDecimal: item.unitAllowDecimal,
        unitPrice: item.unitPrice,
        quantity: item.quantity,
        subtotal: item.subtotal,
      })),
    },
    tenant: {
      ...baseTenant,
      name: detail.tenant.name,
      address: detail.tenant.address,
      phone: detail.tenant.phone,
      logoUrl: detail.tenant.logoUrl,
      receiptWidth: detail.tenant.receiptWidth,
      receiptHeader: detail.tenant.receiptHeader,
      receiptFooter: detail.tenant.receiptFooter,
    },
    cashierName: detail.sale.cashierName,
    outletName: multiOutlet ? detail.sale.outletName : null,
    voidInfo:
      detail.sale.status === "voided"
        ? {
            voidReason: detail.sale.voidReason,
            voidedByName: detail.sale.voidedByName,
            voidedAt: detail.sale.voidedAt,
          }
        : null,
  };
}