import type { BusinessType, TenantTimezone } from "@/db/schema.mysql";

export const BUSINESS_TYPE_OPTIONS: ReadonlyArray<{
  value: BusinessType;
  label: string;
}> = [
  { value: "retail", label: "Toko Kelontong / Retail" },
  { value: "fnb", label: "Kuliner / Makanan & Minuman (F&B)" },
  { value: "fashion", label: "Fesyen & Pakaian" },
  { value: "service", label: "Jasa & Layanan" },
  { value: "fresh_goods", label: "Produk Segar & Sembako" },
  { value: "other", label: "Lainnya" },
];

export const BUSINESS_TYPE_LABELS: Record<BusinessType, string> = {
  retail: "Toko Kelontong / Retail",
  fnb: "Kuliner / F&B",
  fashion: "Fesyen & Pakaian",
  service: "Jasa & Layanan",
  fresh_goods: "Produk Segar & Sembako",
  other: "Lainnya",
};

export const TIMEZONE_OPTIONS: ReadonlyArray<{
  value: TenantTimezone;
  label: string;
  shortLabel: string;
}> = [
  {
    value: "Asia/Jakarta",
    label: "WIB — Waktu Indonesia Barat (Jakarta)",
    shortLabel: "WIB",
  },
  {
    value: "Asia/Makassar",
    label: "WITA — Waktu Indonesia Tengah (Makassar)",
    shortLabel: "WITA",
  },
  {
    value: "Asia/Jayapura",
    label: "WIT — Waktu Indonesia Timur (Jayapura)",
    shortLabel: "WIT",
  },
];

export const TIMEZONE_SHORT_LABELS: Record<TenantTimezone, string> = {
  "Asia/Jakarta": "WIB",
  "Asia/Makassar": "WITA",
  "Asia/Jayapura": "WIT",
};