/**
 * Skema validasi Zod untuk autentikasi, pendaftaran usaha (tenant), manajemen
 * staf kasir, dan pengaturan profil serta struk toko.
 *
 * Peran Zod di aplikasi ini:
 * Setiap data dari formulir atau request API divalidasi di sini sebelum masuk
 * ke logika bisnis atau database. Selain menolak input tidak sah, Zod juga
 * menormalkan data (mis. trim spasi, huruf kecil untuk email, string kosong
 * diubah ke null) serta menghasilkan tipe TypeScript otomatis lewat z.infer.
 */

import { z } from "zod";
import { BUSINESS_TYPES, TENANT_TIMEZONES } from "@/db/schema.mysql";
import {
  INTERNAL_LOGO_URL_PATTERN,
  INTERNAL_QRIS_URL_PATTERN,
} from "@/lib/constants/limits";
import {
  MAX_QRIS_PAYLOAD_LENGTH,
  validateQrisPayload,
} from "@/lib/qris/emvco";

/** Daftar peran staf yang boleh dibuat pemilik usaha melalui API pengguna. */
export const STAFF_ROLES = ["cashier"] as const;
/** Pilihan lebar kertas printer thermal struk dalam satuan milimeter. */
export const RECEIPT_WIDTHS = [58, 80] as const;
// bcrypt memotong kata sandi setelah 72 byte UTF-8 (karakter non-ASCII bisa > 1 byte).
const MAX_PASSWORD_UTF8_BYTES = 72;
const MAX_LOGO_URL_LENGTH = 512;
const MAX_QRIS_URL_LENGTH = 512;
const utf8Encoder = new TextEncoder();

/**
 * Memeriksa apakah URL logo toko aman: path internal "/api/tenant/logo" atau
 * tautan eksternal berprotokol HTTPS (menolak http:, javascript:, atau data:).
 *
 * @param value String URL yang sudah di-trim.
 * @returns True jika URL logo valid dan aman disimpan.
 */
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

/**
 * Memeriksa apakah URL gambar QRIS aman dan tidak melebihi batas panjang kolom DB.
 * Mengizinkan path internal "/api/tenant/qris" (opsional query ?v=<angka>) atau HTTPS.
 *
 * @param value String URL gambar QRIS.
 * @returns True jika panjang dan protokol/polanya valid.
 */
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

/**
 * Helper skema untuk URL logo opsional yang boleh bernilai null.
 * String kosong "" diubah menjadi null agar nilai logo lama bisa dihapus.
 */
const optionalNullableLogoUrl = z
  .union([
    z.string({ error: "URL logo harus berupa teks" }).trim(),
    z.null(),
  ])
  // String kosong berarti pengguna ingin mengosongkan URL logo di database.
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

/**
 * Helper skema untuk URL gambar QRIS opsional yang boleh bernilai null.
 * String kosong "" dinormalkan menjadi null untuk menghapus gambar tersimpan.
 */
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

/**
 * Helper skema untuk payload string QRIS EMVCo opsional yang boleh bernilai null.
 * String kosong "" dinormalkan menjadi null untuk menghapus payload tersimpan.
 */
const optionalNullableQrisPayload = z
  .union([
    z.string({ error: "Payload QRIS harus berupa teks" }).trim(),
    z.null(),
  ])
  .transform((value) => (value === "" ? null : value))
  .superRefine((value, ctx) => {
    if (value === null) {
      return;
    }
    if (value.length > MAX_QRIS_PAYLOAD_LENGTH) {
      ctx.addIssue({
        code: "custom",
        message: `Payload QRIS maksimal ${MAX_QRIS_PAYLOAD_LENGTH} karakter`,
      });
      return;
    }
    const result = validateQrisPayload(value);
    if (!result.valid) {
      ctx.addIssue({
        code: "custom",
        message: result.error ?? "Payload QRIS EMVCo tidak valid",
      });
    }
  })
  .optional();

/**
 * Skema email bersama: merapikan spasi dan mengubah huruf kecil sebelum validasi
 * agar "Owner@Toko.ID " konsisten dengan data akun di database.
 */
const emailSchema = z.preprocess(
  // preprocess berjalan sebelum validasi tipe agar string bisa dinormalkan lebih dulu.
  (value) => (typeof value === "string" ? value.trim().toLowerCase() : value),
  z
    .string({ error: "Email wajib diisi" })
    .min(1, "Email wajib diisi")
    .max(255, "Email maksimal 255 karakter")
    .pipe(z.email({ error: "Format email tidak valid" })),
);

/**
 * Skema kata sandi baru (pendaftaran & tambah staf): minimal 8 karakter dan
 * maksimal 72 byte UTF-8 sesuai batas aman algoritma hash bcrypt.
 */
const passwordCreateSchema = z
  .string({ error: "Kata sandi wajib diisi" })
  .min(8, "Kata sandi minimal 8 karakter")
  .refine(
    // Diukur dengan TextEncoder (byte UTF-8), bukan .length (jumlah unit UTF-16).
    (value) => utf8Encoder.encode(value).length <= MAX_PASSWORD_UTF8_BYTES,
    "Kata sandi maksimal 72 byte UTF-8",
  );

/**
 * Membuat skema teks opsional yang boleh null: undefined tetap undefined
 * (kolom tidak disentuh saat update parsial), sedangkan "" berubah jadi null.
 *
 * @param maxLength Panjang maksimum teks setelah di-trim.
 * @param maxMessage Pesan error saat panjang melebihi batas.
 * @returns Skema Zod opsional dan nullable.
 */
const optionalNullableText = (maxLength: number, maxMessage: string) =>
  z
    .union([z.string().trim().max(maxLength, maxMessage), z.null()])
    // .optional() dipasang sebelum .transform() agar undefined tidak ikut diproses.
    .optional()
    .transform((value) => (value === "" ? null : value));

/** Skema validasi pendaftaran tenant baru beserta akun pemiliknya. */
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

/** Skema validasi login pengguna menggunakan email dan kata sandi. */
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

/** Skema validasi penambahan staf kasir baru dan penugasan outlet opsional. */
export const createUserSchema = z.object({
  name: z
    .string({ error: "Nama pengguna wajib diisi" })
    .trim()
    .min(2, "Nama pengguna minimal 2 karakter")
    .max(160, "Nama pengguna maksimal 160 karakter"),
  email: emailSchema,
  password: passwordCreateSchema,
  role: z.enum(STAFF_ROLES, {
    error: "Peran harus kasir",
  }),
  outletIds: z
    .array(z.uuid("ID outlet tidak valid"))
    .optional(),
});

/**
 * Skema pembaruan parsial data staf. Menolak objek kosong supaya setidaknya
 * satu kolom benar-benar dikirim untuk diperbarui.
 */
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
        error: "Peran harus kasir",
      })
      .optional(),
    isActive: z
      .boolean({ error: "Status aktif harus berupa boolean" })
      .optional(),
  })
  // Mencegah request PATCH kosong yang tidak mengubah data apa pun.
  .refine(
    (data) =>
      data.name !== undefined ||
      data.role !== undefined ||
      data.isActive !== undefined,
    {
      error: "Minimal satu kolom harus diperbarui",
    },
  );

/**
 * Skema pembaruan parsial pengaturan usaha, struk thermal, logo, QRIS,
 * toggle modul fitur, dan status onboarding.
 */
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
    qrisPayload: optionalNullableQrisPayload,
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
  // Tolak payload kosong agar tidak menjalankan update tanpa perubahan.
  .refine(
    (data) => Object.values(data).some((value) => value !== undefined),
    {
      error: "Minimal satu pengaturan harus diperbarui",
    },
  );

/**
 * Skema validasi penggantian kata sandi sendiri oleh pengguna yang sedang login.
 * Memastikan konfirmasi sama dengan kata sandi baru dan kata sandi baru berbeda
 * dari kata sandi saat ini.
 */
export const changePasswordSchema = z
  .object({
    currentPassword: z
      .string({ error: "Kata sandi saat ini wajib diisi" })
      .min(1, "Kata sandi saat ini wajib diisi")
      .refine(
        (value) => utf8Encoder.encode(value).length <= MAX_PASSWORD_UTF8_BYTES,
        "Kata sandi terlalu panjang (maksimal 72 byte UTF-8)",
      ),
    newPassword: passwordCreateSchema,
    confirmPassword: z
      .string({ error: "Konfirmasi kata sandi wajib diisi" })
      .min(1, "Konfirmasi kata sandi wajib diisi"),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: "Konfirmasi kata sandi tidak sama.",
    path: ["confirmPassword"],
  })
  .refine((data) => data.newPassword !== data.currentPassword, {
    message: "Kata sandi baru harus berbeda dari kata sandi saat ini.",
    path: ["newPassword"],
  });

/**
 * Skema validasi reset kata sandi akun kasir oleh pemilik usaha.
 */
export const resetUserPasswordSchema = z
  .object({
    newPassword: passwordCreateSchema,
    confirmPassword: z
      .string({ error: "Konfirmasi kata sandi wajib diisi" })
      .min(1, "Konfirmasi kata sandi wajib diisi"),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: "Konfirmasi kata sandi tidak sama.",
    path: ["confirmPassword"],
  });

/** Tipe hasil validasi pendaftaran tenant baru. */
export type RegisterInput = z.infer<typeof registerSchema>;
/** Tipe hasil validasi input login. */
export type LoginInput = z.infer<typeof loginSchema>;
/** Tipe hasil validasi penggantian kata sandi sendiri. */
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
/** Tipe hasil validasi reset kata sandi kasir oleh pemilik usaha. */
export type ResetUserPasswordInput = z.infer<typeof resetUserPasswordSchema>;
/** Tipe hasil validasi pembuatan akun staf kasir. */
export type CreateUserInput = z.infer<typeof createUserSchema>;
/** Tipe hasil validasi pembaruan data staf. */
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
/** Tipe hasil validasi pembaruan pengaturan tenant. */
export type UpdateTenantSettingsInput = z.infer<
  typeof updateTenantSettingsSchema
>;