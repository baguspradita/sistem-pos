/**
 * Skema validasi Zod untuk katalog produk: satuan (unit), kategori, dan item
 * (barang maupun jasa).
 *
 * Skema ini menjaga batas input API katalog agar aman dan konsisten, termasuk
 * memvalidasi keamanan URL foto item, mengubah string kosong menjadi null pada
 * kolom opsional, serta menonaktifkan pelacakan stok secara otomatis untuk
 * item bertipe "jasa".
 */

import { z } from "zod";
import { ITEM_TYPES } from "@/db/schema.mysql";
import { INTERNAL_ITEM_IMAGE_URL_PATTERN } from "@/lib/constants/limits";

/** Harga jual maksimum satu item dalam bilangan bulat Rupiah (Rp 1 miliar). */
export const MAX_ITEM_PRICE = 1_000_000_000;
/** Nilai maksimum urutan tampil kategori agar tetap wajar di kolom integer DB. */
export const MAX_CATEGORY_SORT_ORDER = 1_000_000;
/** Batas panjang URL foto item sesuai ukuran kolom di database. */
export const MAX_ITEM_IMAGE_URL_LENGTH = 512;

// Hanya izinkan nama file alfanumerik/strip di folder /images/menu/ dengan ekstensi raster aman.
// Mencegah path traversal ("../") maupun file skrip/markup seperti .svg atau .html.
const RELATIVE_ITEM_IMAGE_PATH_PATTERN =
  /^\/images\/menu\/[a-z0-9-]+\.(jpg|jpeg|png|webp)$/i;
// Menolak spasi atau baris baru tersembunyi di dalam string URL.
const WHITESPACE_PATTERN = /\s/;

/**
 * Memvalidasi bahwa URL foto menu opsional aman digunakan: berupa path aset
 * menu lokal, path endpoint foto item internal, atau tautan HTTPS yang valid
 * dalam batas panjang kolom database.
 *
 * @param value URL foto item yang mungkin null atau undefined.
 * @returns True jika URL aman dan bertipe string (type guard TypeScript).
 */
export function isSafeItemImageUrl(
  value: string | null | undefined,
): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_ITEM_IMAGE_URL_LENGTH ||
    WHITESPACE_PATTERN.test(trimmed)
  ) {
    return false;
  }
  if (
    RELATIVE_ITEM_IMAGE_PATH_PATTERN.test(trimmed) ||
    INTERNAL_ITEM_IMAGE_URL_PATTERN.test(trimmed)
  ) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    // Wajib HTTPS dan punya hostname valid (menolak http:, javascript:, atau data:).
    return parsed.protocol === "https:" && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

/**
 * Helper skema teks opsional yang boleh null: string kosong "" diubah ke null
 * untuk menghapus nilai lama di DB, sedangkan undefined membiarkannya tetap.
 *
 * @param maxLength Panjang maksimum teks setelah di-trim.
 * @param maxMessage Pesan error saat melebihi panjang maksimum.
 * @returns Skema Zod opsional dan nullable.
 */
const optionalNullableText = (maxLength: number, maxMessage: string) =>
  z
    .union([z.string().trim().max(maxLength, maxMessage), z.null()])
    .transform((value) => (value === "" ? null : value))
    .optional();

/** Helper skema URL foto item opsional yang tervalidasi oleh isSafeItemImageUrl. */
const optionalNullableImageUrl = z
  .union([
    z
      .string({ error: "URL foto item harus berupa teks" })
      .trim()
      .max(
        MAX_ITEM_IMAGE_URL_LENGTH,
        `URL foto item maksimal ${MAX_ITEM_IMAGE_URL_LENGTH} karakter`,
      ),
    z.null(),
  ])
  .transform((value) => (value === "" ? null : value))
  .refine((value) => value === null || isSafeItemImageUrl(value), {
    error:
      "URL foto harus berupa path /images/menu/<nama>.(jpg|jpeg|png|webp), path foto item internal, atau tautan https:// yang valid",
  })
  .optional();

/**
 * Helper skema UUID opsional yang boleh bernilai null (mis. item tanpa kategori).
 *
 * @param errorMessage Pesan error bila format UUID tidak valid.
 * @returns Skema Zod UUID opsional dan nullable.
 */
const optionalNullableUuid = (errorMessage: string) =>
  z.union([z.uuid(errorMessage), z.null()]).optional();

/** Skema pembuatan satuan produk baru (mis. Pcs, Kg, Gelas). */
export const createUnitSchema = z.object({
  name: z
    .string({ error: "Nama satuan wajib diisi" })
    .trim()
    .min(1, "Nama satuan wajib diisi")
    .max(50, "Nama satuan maksimal 50 karakter"),
  symbol: z
    .string({ error: "Simbol satuan wajib diisi" })
    .trim()
    .min(1, "Simbol satuan wajib diisi")
    .max(16, "Simbol satuan maksimal 16 karakter"),
  allowDecimal: z.boolean({
    error: "Status izinkan desimal harus berupa boolean",
  }),
});

/** Skema pembaruan parsial satuan; minimal satu kolom wajib dikirim. */
export const updateUnitSchema = z
  .object({
    name: z
      .string({ error: "Nama satuan harus berupa teks" })
      .trim()
      .min(1, "Nama satuan wajib diisi")
      .max(50, "Nama satuan maksimal 50 karakter")
      .optional(),
    symbol: z
      .string({ error: "Simbol satuan harus berupa teks" })
      .trim()
      .min(1, "Simbol satuan wajib diisi")
      .max(16, "Simbol satuan maksimal 16 karakter")
      .optional(),
    allowDecimal: z
      .boolean({ error: "Status izinkan desimal harus berupa boolean" })
      .optional(),
  })
  .refine(
    (data) => Object.values(data).some((value) => value !== undefined),
    {
      error: "Minimal satu kolom satuan harus diperbarui",
    },
  );

/** Skema pembuatan kategori produk baru dengan sortOrder bawaan 0. */
export const createCategorySchema = z.object({
  name: z
    .string({ error: "Nama kategori wajib diisi" })
    .trim()
    .min(1, "Nama kategori wajib diisi")
    .max(80, "Nama kategori maksimal 80 karakter"),
  sortOrder: z
    .number({ error: "Urutan kategori harus berupa angka bulat" })
    .int("Urutan kategori harus berupa bilangan bulat")
    .min(0, "Urutan kategori minimal 0")
    .max(MAX_CATEGORY_SORT_ORDER, "Urutan kategori terlalu besar")
    .default(0),
});

/** Skema pembaruan parsial kategori; menolak payload kosong. */
export const updateCategorySchema = z
  .object({
    name: z
      .string({ error: "Nama kategori harus berupa teks" })
      .trim()
      .min(1, "Nama kategori wajib diisi")
      .max(80, "Nama kategori maksimal 80 karakter")
      .optional(),
    sortOrder: z
      .number({ error: "Urutan kategori harus berupa angka bulat" })
      .int("Urutan kategori harus berupa bilangan bulat")
      .min(0, "Urutan kategori minimal 0")
      .max(MAX_CATEGORY_SORT_ORDER, "Urutan kategori terlalu besar")
      .optional(),
  })
  .refine(
    (data) => Object.values(data).some((value) => value !== undefined),
    {
      error: "Minimal satu kolom kategori harus diperbarui",
    },
  );

/**
 * Skema pembuatan item baru (barang atau jasa).
 * Menerapkan aturan bisnis bahwa item jasa tidak melacak stok fisik.
 */
export const createItemSchema = z
  .object({
    type: z.enum(ITEM_TYPES, {
      error: "Tipe item harus barang atau jasa",
    }),
    name: z
      .string({ error: "Nama item wajib diisi" })
      .trim()
      .min(1, "Nama item wajib diisi")
      .max(160, "Nama item maksimal 160 karakter"),
    sku: optionalNullableText(64, "SKU maksimal 64 karakter"),
    barcode: optionalNullableText(64, "Barcode maksimal 64 karakter"),
    imageUrl: optionalNullableImageUrl,
    categoryId: optionalNullableUuid("ID kategori tidak valid"),
    unitId: z.uuid("ID satuan tidak valid"),
    price: z
      .number({ error: "Harga jual harus berupa angka" })
      .int("Harga jual harus berupa bilangan bulat Rupiah")
      .min(0, "Harga jual minimal Rp 0")
      .max(MAX_ITEM_PRICE, "Harga jual maksimal Rp 1.000.000.000"),
    trackStock: z
      .boolean({ error: "Status lacak stok harus berupa boolean" })
      .optional(),
    isFavorite: z
      .boolean({ error: "Status favorit harus berupa boolean" })
      .optional()
      .default(false),
  })
  // Jasa tidak memiliki stok fisik, sehingga trackStock selalu dipaksa false.
  // Untuk barang, bila tidak dikirim maka bawaannya true (stok dilacak).
  .transform((data) => ({
    ...data,
    trackStock: data.type === "jasa" ? false : (data.trackStock ?? true),
  }));

/**
 * Skema pembaruan parsial item katalog, termasuk flag autoGenerateSku untuk
 * meminta server membuatkan SKU otomatis saat mengedit item.
 */
export const updateItemSchema = z
  .object({
    type: z
      .enum(ITEM_TYPES, {
        error: "Tipe item harus barang atau jasa",
      })
      .optional(),
    name: z
      .string({ error: "Nama item harus berupa teks" })
      .trim()
      .min(1, "Nama item wajib diisi")
      .max(160, "Nama item maksimal 160 karakter")
      .optional(),
    sku: optionalNullableText(64, "SKU maksimal 64 karakter"),
    barcode: optionalNullableText(64, "Barcode maksimal 64 karakter"),
    imageUrl: optionalNullableImageUrl,
    categoryId: optionalNullableUuid("ID kategori tidak valid"),
    unitId: z.uuid("ID satuan tidak valid").optional(),
    price: z
      .number({ error: "Harga jual harus berupa angka" })
      .int("Harga jual harus berupa bilangan bulat Rupiah")
      .min(0, "Harga jual minimal Rp 0")
      .max(MAX_ITEM_PRICE, "Harga jual maksimal Rp 1.000.000.000")
      .optional(),
    trackStock: z
      .boolean({ error: "Status lacak stok harus berupa boolean" })
      .optional(),
    isFavorite: z
      .boolean({ error: "Status favorit harus berupa boolean" })
      .optional(),
    isActive: z
      .boolean({ error: "Status aktif harus berupa boolean" })
      .optional(),
    autoGenerateSku: z
      .boolean({ error: "Status SKU otomatis harus berupa boolean" })
      .optional(),
  })
  .refine(
    (data) => Object.values(data).some((value) => value !== undefined),
    {
      error: "Minimal satu kolom item harus diperbarui",
    },
  );

/** Tipe input pembuatan satuan baru. */
export type CreateUnitInput = z.infer<typeof createUnitSchema>;
/** Tipe input pembaruan satuan. */
export type UpdateUnitInput = z.infer<typeof updateUnitSchema>;
/** Tipe input mentah pembuatan kategori (sortOrder masih opsional sebelum .default(0)). */
export type CreateCategoryInput = z.input<typeof createCategorySchema>;
/** Tipe input pembaruan kategori. */
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
/** Tipe input mentah pembuatan item (sebelum default dan transform diterapkan). */
export type CreateItemInput = z.input<typeof createItemSchema>;
/** Tipe data item setelah lolos validasi, default, dan transform Zod. */
export type CreateItemParsedInput = z.infer<typeof createItemSchema>;
/** Tipe input pembaruan item. */
export type UpdateItemInput = z.infer<typeof updateItemSchema>;
