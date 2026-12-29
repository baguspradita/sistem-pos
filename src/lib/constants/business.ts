/**
 * @file business.ts
 * Opsi dan label tampilan untuk jenis usaha (business type) serta zona waktu Indonesia.
 *
 * Nilai `value` dan key objek terikat langsung ke tipe `BusinessType` dan
 * `TenantTimezone` dari skema database agar dropdown dan badge selalu sinkron.
 */
import type { BusinessType, TenantTimezone } from "@/db/schema.mysql";

/** Daftar opsi jenis usaha untuk elemen dropdown pada form registrasi dan pengaturan. */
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

/** Peta lookup cepat kode jenis usaha ke label ringkas Bahasa Indonesia. */
export const BUSINESS_TYPE_LABELS: Record<BusinessType, string> = {
  retail: "Toko Kelontong / Retail",
  fnb: "Kuliner / F&B",
  fashion: "Fesyen & Pakaian",
  service: "Jasa & Layanan",
  fresh_goods: "Produk Segar & Sembako",
  other: "Lainnya",
};

/** Daftar opsi zona waktu resmi Indonesia (`WIB`, `WITA`, `WIT`) beserta label singkatnya. */
export const TIMEZONE_OPTIONS: ReadonlyArray<{
  value: TenantTimezone;
  label: string;
  shortLabel: string;
}> = [
  {
    value: "Asia/Jakarta",
    label: "WIB: Waktu Indonesia Barat (Jakarta)",
    shortLabel: "WIB",
  },
  {
    value: "Asia/Makassar",
    label: "WITA: Waktu Indonesia Tengah (Makassar)",
    shortLabel: "WITA",
  },
  {
    value: "Asia/Jayapura",
    label: "WIT: Waktu Indonesia Timur (Jayapura)",
    shortLabel: "WIT",
  },
];

/** Peta zona waktu IANA ke singkatan tampilan (`WIB`, `WITA`, atau `WIT`). */
export const TIMEZONE_SHORT_LABELS: Record<TenantTimezone, string> = {
  "Asia/Jakarta": "WIB",
  "Asia/Makassar": "WITA",
  "Asia/Jayapura": "WIT",
};