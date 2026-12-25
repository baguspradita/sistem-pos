import type { ItemType, TenantTimezone } from "@/db/schema.mysql";
import { TIMEZONE_SHORT_LABELS } from "@/lib/constants/business";

export interface SerializedUnit {
  id: string;
  tenantId: string;
  name: string;
  symbol: string;
  allowDecimal: boolean;
  createdAt: string;
}

export interface SerializedCategory {
  id: string;
  tenantId: string;
  name: string;
  sortOrder: number;
  createdAt: string;
}

export interface SerializedItemSummary {
  id: string;
  tenantId: string;
  categoryId: string | null;
  categoryName: string | null;
  unitId: string;
  unitName: string;
  unitSymbol: string;
  unitAllowDecimal: boolean;
  type: ItemType;
  name: string;
  sku: string | null;
  barcode: string | null;
  imageUrl: string | null;
  price: number;
  trackStock: boolean;
  isFavorite: boolean;
  isActive: boolean;
  stockTotal: number;
  createdAt: string;
  updatedAt: string;
}

export interface SerializedPriceHistoryEntry {
  id: string;
  itemId: string;
  oldPrice: number;
  newPrice: number;
  changedBy: string | null;
  changedByName: string | null;
  createdAt: string;
}

export interface SerializedItemDetail extends SerializedItemSummary {
  unit: {
    id: string;
    name: string;
    symbol: string;
    allowDecimal: boolean;
  };
  category: {
    id: string;
    name: string;
  } | null;
  priceHistory: SerializedPriceHistoryEntry[];
}

export interface ApiErrorPayload {
  error?: string;
  code?: string;
  details?: Record<string, string[]>;
}

const RUPIAH_FORMATTER = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

export function formatRupiah(amount: number): string {
  return RUPIAH_FORMATTER.format(amount);
}

export function formatStockQuantity(
  quantity: number,
  allowDecimal: boolean,
): string {
  return new Intl.NumberFormat("id-ID", {
    minimumFractionDigits: 0,
    maximumFractionDigits: allowDecimal ? 3 : 0,
  }).format(quantity);
}

export function formatDateTimeInTimezone(
  isoValue: string,
  timezone: TenantTimezone,
): string {
  const date = new Date(isoValue);
  if (Number.isNaN(date.getTime())) {
    return isoValue;
  }

  const formatted = new Intl.DateTimeFormat("id-ID", {
    timeZone: timezone,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);

  return `${formatted} ${TIMEZONE_SHORT_LABELS[timezone]}`;
}

export function parseNonNegativeInteger(rawValue: string): number | null {
  const trimmed = rawValue.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}
