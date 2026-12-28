import type {
  ItemType,
  PaymentMethodType,
  ReceiptWidth,
  SaleStatus,
  ShiftStatus,
  TenantTimezone,
} from "@/db/schema.mysql";
import { TIMEZONE_SHORT_LABELS } from "@/lib/constants/business";
import {
  INTERNAL_LOGO_URL_PATTERN,
  INTERNAL_QRIS_URL_PATTERN,
  LOW_STOCK_THRESHOLD_MILLIS,
} from "@/lib/constants/limits";
import {
  MAX_MONEY_AMOUNT,
  QUANTITY_SCALE,
  quantityToMillis,
  toQuantityDecimal,
} from "@/lib/money";
import { MAX_SALE_LINES } from "@/lib/validators/sale";

export { LOW_STOCK_THRESHOLD_MILLIS };
export const POS_CART_STORAGE_PREFIX = "pos_cart_v1:";
export const POS_VIEW_MODE_STORAGE_PREFIX = "pos_view_mode_v1:";

export type PosViewMode = "compact" | "photo";

export interface PosOutletOption {
  id: string;
  name: string;
}

export interface PosCategoryOption {
  id: string;
  name: string;
  sortOrder: number;
}

export interface PosCatalogItem {
  id: string;
  categoryId: string | null;
  categoryName: string | null;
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
  outletStockMillis: number | null;
}

export interface PosPaymentMethod {
  id: string;
  name: string;
  type: PaymentMethodType;
  requiresReference: boolean;
  sortOrder: number;
}

export interface SerializedShift {
  id: string;
  outletId: string;
  cashierId: string;
  status: ShiftStatus;
  openingCash: number;
  cashSales: number | null;
  expectedCash: number | null;
  actualCash: number | null;
  cashDifference: number | null;
  closingNote: string | null;
  openedAt: string;
  closedAt: string | null;
}

export interface PosTenantInfo {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  logoUrl: string | null;
  qrisImageUrl: string | null;
  timezone: TenantTimezone;
  receiptWidth: ReceiptWidth;
  receiptHeader: string | null;
  receiptFooter: string | null;
  moduleStock: boolean;
  moduleShift: boolean;
}

export interface PersistedPosCartItem {
  itemId: string;
  quantityMillis: number;
}

export interface PosCartLine {
  itemId: string;
  name: string;
  unitSymbol: string;
  unitAllowDecimal: boolean;
  unitPrice: number;
  quantity: string;
  trackStock: boolean;
  outletStockMillis: number | null;
}

export interface SerializedCheckoutSaleItem {
  itemId: string | null;
  name: string;
  unitName: string;
  unitAllowDecimal: boolean;
  unitPrice: number;
  quantity: string;
  subtotal: number;
}

export interface SerializedCheckoutSale {
  id: string;
  receiptNumber: string;
  status: SaleStatus;
  outletId: string;
  shiftId: string | null;
  subtotal: number;
  total: number;
  clientTotal: number;
  hasPriceDiscrepancy: boolean;
  cashReceived: number | null;
  changeAmount: number | null;
  referenceNumber: string | null;
  paymentMethod: {
    name: string;
    type: PaymentMethodType;
  } | null;
  soldAt: string;
  items: SerializedCheckoutSaleItem[];
}

export interface ApiErrorPayload {
  error?: string;
  code?: string;
  details?: Record<string, string[]>;
}

const WHOLE_NUMBER_FORMATTER = new Intl.NumberFormat("id-ID", {
  maximumFractionDigits: 0,
});

export function millisToQuantityDecimal(millis: number): string {
  const safeMillis = Math.max(0, Math.round(millis));
  const whole = Math.floor(safeMillis / QUANTITY_SCALE);
  const fraction = safeMillis % QUANTITY_SCALE;
  return `${whole}.${String(fraction).padStart(3, "0")}`;
}

export function formatQuantityDisplay(
  rawQuantity: string | number,
  allowDecimal: boolean,
): string {
  let normalized: string;
  try {
    normalized = toQuantityDecimal(rawQuantity);
  } catch {
    return "0";
  }

  const [wholePart = "0", fracPart = "000"] = normalized.split(".");
  const parsedWhole = Number.parseInt(wholePart, 10);
  const formattedWhole = WHOLE_NUMBER_FORMATTER.format(
    Number.isSafeInteger(parsedWhole) ? parsedWhole : 0,
  );

  if (!allowDecimal) {
    return formattedWhole;
  }

  const trimmedFrac = fracPart.replace(/0+$/, "");
  return trimmedFrac.length > 0
    ? `${formattedWhole},${trimmedFrac}`
    : formattedWhole;
}

export function formatInputQuantityString(
  rawQuantity: string,
  allowDecimal: boolean,
): string {
  try {
    const normalized = toQuantityDecimal(rawQuantity);
    const [whole = "0", frac = "000"] = normalized.split(".");
    if (!allowDecimal) {
      return whole;
    }
    const trimmedFrac = frac.replace(/0+$/, "");
    return trimmedFrac.length > 0 ? `${whole}.${trimmedFrac}` : whole;
  } catch {
    return "1";
  }
}

export function parseEditableQuantityToDecimal(
  rawInput: string,
  allowDecimal: boolean,
): string | null {
  const normalizedInput = rawInput.trim().replace(",", ".");
  if (!normalizedInput) {
    return null;
  }

  try {
    const decimal = toQuantityDecimal(normalizedInput);
    const millis = quantityToMillis(decimal);
    if (millis <= 0) {
      return null;
    }
    if (!allowDecimal && millis % QUANTITY_SCALE !== 0) {
      return null;
    }
    return decimal;
  } catch {
    return null;
  }
}

export function parseRupiahIntegerInput(rawValue: string): number | null {
  const digitsOnly = rawValue.replace(/[^\d]/g, "");
  if (!digitsOnly) {
    return null;
  }
  const parsed = Number(digitsOnly);
  if (!Number.isSafeInteger(parsed) || parsed > MAX_MONEY_AMOUNT) {
    return null;
  }
  return parsed;
}

export function formatReceiptDateTime(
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

export function isSafeTenantLogoUrl(
  value: string | null | undefined,
): value is string {
  if (!value) {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (INTERNAL_LOGO_URL_PATTERN.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function isSafeTenantQrisUrl(
  value: string | null | undefined,
): value is string {
  if (!value) {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (INTERNAL_QRIS_URL_PATTERN.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function getPosCartStorageKey(tenantId: string, outletId: string): string {
  return `${POS_CART_STORAGE_PREFIX}${tenantId}:${outletId}`;
}

export function getPosViewModeStorageKey(tenantId: string): string {
  return `${POS_VIEW_MODE_STORAGE_PREFIX}${tenantId}`;
}

export function readPosViewModeFromStorage(tenantId: string): PosViewMode {
  if (typeof window === "undefined") {
    return "compact";
  }
  try {
    const raw = window.localStorage.getItem(getPosViewModeStorageKey(tenantId));
    return raw === "photo" ? "photo" : "compact";
  } catch {
    return "compact";
  }
}

export function writePosViewModeToStorage(
  tenantId: string,
  mode: PosViewMode,
): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(getPosViewModeStorageKey(tenantId), mode);
  } catch {
    // Ignore storage quota or private-mode access errors so POS remains usable.
  }
}

export function parsePersistedPosCart(rawValue: string | null): PersistedPosCartItem[] {
  if (!rawValue) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawValue);
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) {
    return [];
  }

  const seenItemIds = new Set<string>();
  const normalized: PersistedPosCartItem[] = [];

  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const itemId = (entry as { itemId?: unknown }).itemId;
    const quantityMillis = (entry as { quantityMillis?: unknown }).quantityMillis;

    if (
      typeof itemId !== "string" ||
      itemId.length === 0 ||
      seenItemIds.has(itemId) ||
      typeof quantityMillis !== "number" ||
      !Number.isFinite(quantityMillis)
    ) {
      continue;
    }

    const roundedMillis = Math.round(quantityMillis);
    if (roundedMillis <= 0) {
      continue;
    }

    seenItemIds.add(itemId);
    normalized.push({ itemId, quantityMillis: roundedMillis });
    if (normalized.length >= MAX_SALE_LINES) {
      break;
    }
  }

  return normalized;
}

export function serializeCartLinesForStorage(
  lines: PosCartLine[],
): PersistedPosCartItem[] {
  const result: PersistedPosCartItem[] = [];
  for (const line of lines) {
    try {
      const quantityMillis = Math.round(quantityToMillis(line.quantity));
      if (quantityMillis > 0) {
        result.push({ itemId: line.itemId, quantityMillis });
      }
    } catch {
      continue;
    }
  }
  return result;
}

export function readPosCartFromStorage(
  tenantId: string,
  outletId: string,
): PersistedPosCartItem[] {
  if (typeof window === "undefined") {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(
      getPosCartStorageKey(tenantId, outletId),
    );
    return parsePersistedPosCart(raw);
  } catch {
    return [];
  }
}

export function writePosCartToStorage(
  tenantId: string,
  outletId: string,
  lines: PosCartLine[],
): void {
  if (typeof window === "undefined") {
    return;
  }
  const key = getPosCartStorageKey(tenantId, outletId);
  try {
    const payload = serializeCartLinesForStorage(lines);
    if (payload.length === 0) {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(key, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode access errors so POS remains usable in memory.
  }
}

export function clearPosCartStorage(tenantId: string, outletId: string): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.removeItem(getPosCartStorageKey(tenantId, outletId));
  } catch {
    // Ignore private-mode storage access errors.
  }
}

export function clearAllPosCartStorage(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    const keysToRemove: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key && key.startsWith(POS_CART_STORAGE_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore private-mode storage access errors.
  }
}

export function reconcilePosCartWithCatalog(
  savedItems: PersistedPosCartItem[],
  catalogItems: PosCatalogItem[],
  moduleStock: boolean,
): PosCartLine[] {
  if (savedItems.length === 0 || catalogItems.length === 0) {
    return [];
  }

  const catalogById = new Map<string, PosCatalogItem>();
  for (const item of catalogItems) {
    catalogById.set(item.id, item);
  }

  const restoredLines: PosCartLine[] = [];

  for (const saved of savedItems) {
    const item = catalogById.get(saved.itemId);
    if (!item) {
      continue;
    }

    let quantityMillis = Math.round(saved.quantityMillis);
    if (quantityMillis <= 0) {
      continue;
    }

    if (moduleStock && item.trackStock) {
      const stockMillis = item.outletStockMillis ?? 0;
      if (stockMillis <= 0) {
        continue;
      }
      if (quantityMillis > stockMillis) {
        quantityMillis = stockMillis;
      }
    }

    if (!item.unitAllowDecimal) {
      quantityMillis = Math.floor(quantityMillis / QUANTITY_SCALE) * QUANTITY_SCALE;
      if (quantityMillis <= 0) {
        continue;
      }
    }

    restoredLines.push({
      itemId: item.id,
      name: item.name,
      unitSymbol: item.unitSymbol,
      unitAllowDecimal: item.unitAllowDecimal,
      unitPrice: item.price,
      quantity: millisToQuantityDecimal(quantityMillis),
      trackStock: item.trackStock,
      outletStockMillis: item.outletStockMillis,
    });

    if (restoredLines.length >= MAX_SALE_LINES) {
      break;
    }
  }

  return restoredLines;
}