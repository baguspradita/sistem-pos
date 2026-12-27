import { z } from "zod";
import { ITEM_TYPES } from "@/db/schema.mysql";
import { INTERNAL_ITEM_IMAGE_URL_PATTERN } from "@/lib/constants/limits";

export const MAX_ITEM_PRICE = 1_000_000_000;
export const MAX_CATEGORY_SORT_ORDER = 1_000_000;
export const MAX_CSV_TEXT_LENGTH = 2_000_000;
export const MAX_ITEM_IMAGE_URL_LENGTH = 512;

const RELATIVE_ITEM_IMAGE_PATH_PATTERN =
  /^\/images\/menu\/[a-z0-9-]+\.(jpg|jpeg|png|webp)$/i;
const WHITESPACE_PATTERN = /\s/;

/**
 * Validates that an optional menu item photo URL is a safe local menu asset
 * path, an internal item image endpoint path, or an HTTPS URL within the DB
 * column limit.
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
    return parsed.protocol === "https:" && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

const optionalNullableText = (maxLength: number, maxMessage: string) =>
  z
    .union([z.string().trim().max(maxLength, maxMessage), z.null()])
    .transform((value) => (value === "" ? null : value))
    .optional();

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

const optionalNullableUuid = (errorMessage: string) =>
  z.union([z.uuid(errorMessage), z.null()]).optional();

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
  .transform((data) => ({
    ...data,
    trackStock: data.type === "jasa" ? false : (data.trackStock ?? true),
  }));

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
  })
  .refine(
    (data) => Object.values(data).some((value) => value !== undefined),
    {
      error: "Minimal satu kolom item harus diperbarui",
    },
  );

export const importItemsCsvSchema = z.object({
  csvText: z
    .string({ error: "Konten CSV wajib diisi" })
    .min(1, "Konten CSV wajib diisi")
    .max(
      MAX_CSV_TEXT_LENGTH,
      `Ukuran konten CSV maksimal ${MAX_CSV_TEXT_LENGTH.toLocaleString("id-ID")} karakter`,
    )
    .refine(
      (value) => value.trim().length > 0,
      "Konten CSV tidak boleh kosong",
    ),
  dryRun: z
    .boolean({ error: "Parameter dryRun harus berupa boolean" })
    .optional()
    .default(false),
});

export type CreateUnitInput = z.infer<typeof createUnitSchema>;
export type UpdateUnitInput = z.infer<typeof updateUnitSchema>;
export type CreateCategoryInput = z.input<typeof createCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
export type CreateItemInput = z.input<typeof createItemSchema>;
export type CreateItemParsedInput = z.infer<typeof createItemSchema>;
export type UpdateItemInput = z.infer<typeof updateItemSchema>;
export type ImportItemsCsvInput = z.input<typeof importItemsCsvSchema>;
