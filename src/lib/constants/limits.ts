import { QUANTITY_SCALE } from "@/lib/money";

export const LOW_STOCK_THRESHOLD_UNITS = 5;
export const LOW_STOCK_THRESHOLD_MILLIS =
  LOW_STOCK_THRESHOLD_UNITS * QUANTITY_SCALE;
export const SEARCH_DEBOUNCE_MS = 250;
export const MAX_TENANT_LOGO_BYTES = 512 * 1024;
export const MAX_TENANT_LOGO_KB = MAX_TENANT_LOGO_BYTES / 1024;
export const INTERNAL_LOGO_URL_PATTERN = /^\/api\/tenant\/logo(\?v=\d+)?$/;
export const MAX_TENANT_QRIS_BYTES = 2 * 1024 * 1024;
export const MAX_TENANT_QRIS_MB = MAX_TENANT_QRIS_BYTES / (1024 * 1024);
export const INTERNAL_QRIS_URL_PATTERN = /^\/api\/tenant\/qris(\?v=\d+)?$/;
export const MAX_ITEM_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_ITEM_IMAGE_MB = MAX_ITEM_IMAGE_BYTES / (1024 * 1024);
export const INTERNAL_ITEM_IMAGE_URL_PATTERN =
  /^\/api\/items\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/image(\?v=\d+)?$/i;
