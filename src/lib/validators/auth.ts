import { z } from "zod";
import { BUSINESS_TYPES, TENANT_TIMEZONES } from "@/db/schema.mysql";
import {
  INTERNAL_LOGO_URL_PATTERN,
  INTERNAL_QRIS_URL_PATTERN,
} from "@/lib/constants/limits";

export const STAFF_ROLES = ["manager", "cashier"] as const;
export const RECEIPT_WIDTHS = [58, 80] as const;
const MAX_PASSWORD_UTF8_BYTES = 72;
const MAX_LOGO_URL_LENGTH = 512;
const MAX_QRIS_URL_LENGTH = 512;
const utf8Encoder = new TextEncoder();

function isValidLogoUrl(value: string): boolean {
  if (INTERNAL_LOGO_URL_PATTERN.test(value)) {
    return true;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function isValidQrisUrl(value: string): boolean {
  if (value.length > MAX_QRIS_URL_LENGTH) {
    return false;
  }
  if (INTERNAL_QRIS_URL_PATTERN.test(value)) {
    return true;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const optionalNullableLogoUrl = z
  .union([
    z.string({ error: "URL logo harus berupa teks" }).trim(),
    z.null(),
  ])
  .transform((value) => (value === "" ? null : value))
  .refine(
    (value) => value === null || value.length <= MAX_LOGO_URL_LENGTH,
    `URL logo maksimal ${MAX_LOGO_URL_LENGTH} karakter`,
  )
  .refine(
    (value) => value === null || isValidLogoUrl(value),
    "URL logo harus berupa tautan https:// atau path logo internal yang valid",
  )
  .optional();

const optionalNullableQrisUrl = z
  .union([
    z.string({ error: "URL gambar QRIS harus berupa teks" }).trim(),
    z.null(),
  ])
  .transform((value) => (value === "" ? null : value))
  .refine(
    (value) => value === null || value.length <= MAX_QRIS_URL_LENGTH,
    `URL gambar QRIS maksimal ${MAX_QRIS_URL_LENGTH} karakter`,
  )
  .refine(
    (value) => value === null || isValidQrisUrl(value),
    "URL gambar QRIS harus berupa tautan https:// atau path QRIS internal yang valid",
  )
  .optional();

const emailSchema = z.preprocess(
  (value) => (typeof value === "string" ? value.trim().toLowerCase() : value),
  z
    .string({ error: "Email wajib diisi" })
    .min(1, "Email wajib diisi")
    .max(255, "Email maksimal 255 karakter")
    .pipe(z.email({ error: "Format email tidak valid" })),
);

const passwordCreateSchema = z
  .string({ error: "Kata sandi wajib diisi" })
  .min(8, "Kata sandi minimal 8 karakter")
  .refine(
    (value) => utf8Encoder.encode(value).length <= MAX_PASSWORD_UTF8_BYTES,
    "Kata sandi maksimal 72 byte UTF-8",
  );

const optionalNullableText = (maxLength: number, maxMessage: string) =>
  z
    .union([z.string().trim().max(maxLength, maxMessage), z.null()])
    .optional()
    .transform((value) => (value === "" ? null : value));

export const registerSchema = z.object({
  businessName: z
    .string({ error: "Nama usaha wajib diisi" })
    .trim()
    .min(2, "Nama usaha minimal 2 karakter")
    .max(160, "Nama usaha maksimal 160 karakter"),
  businessType: z.enum(BUSINESS_TYPES, {
    error: "Jenis usaha tidak valid",
  }),
  timezone: z.enum(TENANT_TIMEZONES, {
    error: "Zona waktu tidak valid",
  }),
  ownerName: z
    .string({ error: "Nama pemilik wajib diisi" })
    .trim()
    .min(2, "Nama pemilik minimal 2 karakter")
    .max(160, "Nama pemilik maksimal 160 karakter"),
  email: emailSchema,
  password: passwordCreateSchema,
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z
    .string({ error: "Kata sandi wajib diisi" })
    .min(1, "Kata sandi wajib diisi")
    .refine(
      (value) => utf8Encoder.encode(value).length <= MAX_PASSWORD_UTF8_BYTES,
      "Kata sandi terlalu panjang (maksimal 72 byte UTF-8)",
    ),
});

export const createUserSchema = z.object({
  name: z
    .string({ error: "Nama pengguna wajib diisi" })
    .trim()
    .min(2, "Nama pengguna minimal 2 karakter")
    .max(160, "Nama pengguna maksimal 160 karakter"),
  email: emailSchema,
  password: passwordCreateSchema,
  role: z.enum(STAFF_ROLES, {
    error: "Peran harus manajer atau kasir",
  }),
  outletIds: z
    .array(z.uuid("ID outlet tidak valid"))
    .optional(),
});

export const updateUserSchema = z
  .object({
    name: z
      .string({ error: "Nama pengguna harus berupa teks" })
      .trim()
      .min(2, "Nama pengguna minimal 2 karakter")
      .max(160, "Nama pengguna maksimal 160 karakter")
      .optional(),
    role: z
      .enum(STAFF_ROLES, {
        error: "Peran harus manajer atau kasir",
      })
      .optional(),
    isActive: z
      .boolean({ error: "Status aktif harus berupa boolean" })
      .optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.role !== undefined ||
      data.isActive !== undefined,
    {
      error: "Minimal satu kolom harus diperbarui",
    },
  );

export const updateTenantSettingsSchema = z
  .object({
    name: z
      .string({ error: "Nama usaha harus berupa teks" })
      .trim()
      .min(2, "Nama usaha minimal 2 karakter")
      .max(160, "Nama usaha maksimal 160 karakter")
      .optional(),
    phone: optionalNullableText(32, "Nomor telepon maksimal 32 karakter"),
    address: optionalNullableText(1000, "Alamat usaha maksimal 1000 karakter"),
    logoUrl: optionalNullableLogoUrl,
    qrisImageUrl: optionalNullableQrisUrl,
    receiptWidth: z
      .union([z.literal(58), z.literal(80)], {
        error: "Lebar struk harus 58 atau 80 mm",
      })
      .optional(),
    receiptHeader: optionalNullableText(
      500,
      "Header struk maksimal 500 karakter",
    ),
    receiptFooter: optionalNullableText(
      500,
      "Footer struk maksimal 500 karakter",
    ),
    moduleStock: z
      .boolean({ error: "Status modul stok tidak valid" })
      .optional(),
    moduleShift: z
      .boolean({ error: "Status modul shift tidak valid" })
      .optional(),
    moduleCustomer: z
      .boolean({ error: "Status modul pelanggan tidak valid" })
      .optional(),
    moduleTax: z
      .boolean({ error: "Status modul pajak tidak valid" })
      .optional(),
    onboardingCompleted: z
      .boolean({ error: "Status onboarding tidak valid" })
      .optional(),
  })
  .refine(
    (data) => Object.values(data).some((value) => value !== undefined),
    {
      error: "Minimal satu pengaturan harus diperbarui",
    },
  );

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type UpdateTenantSettingsInput = z.infer<
  typeof updateTenantSettingsSchema
>;