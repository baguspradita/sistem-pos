import { QUANTITY_SCALE } from "@/lib/money";

export const LOW_STOCK_THRESHOLD_UNITS = 5;
export const LOW_STOCK_THRESHOLD_MILLIS =
  LOW_STOCK_THRESHOLD_UNITS * QUANTITY_SCALE;
export const SEARCH_DEBOUNCE_MS = 250;
export const MAX_TENANT_LOGO_BYTES = 512 * 1024;
export const MAX_TENANT_LOGO_KB = MAX_TENANT_LOGO_BYTES / 1024;
export const INTERNAL_LOGO_URL_PATTERN = /^\/api\/tenant\/logo(\?v=\d+)?$/;
