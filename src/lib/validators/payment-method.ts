import { z } from "zod";
import { PAYMENT_METHOD_TYPES } from "@/db/schema.mysql";

export const MAX_PAYMENT_METHOD_SORT_ORDER = 1_000_000;

export const createPaymentMethodSchema = z.object({
  name: z
    .string({ error: "Nama metode pembayaran wajib diisi" })
    .trim()
    .min(1, "Nama metode pembayaran wajib diisi")
    .max(60, "Nama metode pembayaran maksimal 60 karakter"),
  type: z.enum(PAYMENT_METHOD_TYPES, {
    error: "Tipe metode pembayaran harus cash atau non_cash",
  }),
  requiresReference: z
    .boolean({ error: "Status wajib nomor referensi harus berupa boolean" })
    .default(false),
  sortOrder: z
    .number({ error: "Urutan metode pembayaran harus berupa angka bulat" })
    .int("Urutan metode pembayaran harus berupa bilangan bulat")
    .min(0, "Urutan metode pembayaran minimal 0")
    .max(MAX_PAYMENT_METHOD_SORT_ORDER, "Urutan metode pembayaran terlalu besar")
    .default(0),
});

export const updatePaymentMethodSchema = z
  .object({
    name: z
      .string({ error: "Nama metode pembayaran harus berupa teks" })
      .trim()
      .min(1, "Nama metode pembayaran wajib diisi")
      .max(60, "Nama metode pembayaran maksimal 60 karakter")
      .optional(),
    requiresReference: z
      .boolean({ error: "Status wajib nomor referensi harus berupa boolean" })
      .optional(),
    isActive: z
      .boolean({ error: "Status aktif harus berupa boolean" })
      .optional(),
    sortOrder: z
      .number({ error: "Urutan metode pembayaran harus berupa angka bulat" })
      .int("Urutan metode pembayaran harus berupa bilangan bulat")
      .min(0, "Urutan metode pembayaran minimal 0")
      .max(
        MAX_PAYMENT_METHOD_SORT_ORDER,
        "Urutan metode pembayaran terlalu besar",
      )
      .optional(),
  })
  .refine(
    (data) => Object.values(data).some((value) => value !== undefined),
    {
      error: "Minimal satu kolom metode pembayaran harus diperbarui",
    },
  );

export type CreatePaymentMethodInput = z.input<typeof createPaymentMethodSchema>;
export type CreatePaymentMethodParsedInput = z.infer<
  typeof createPaymentMethodSchema
>;
export type UpdatePaymentMethodInput = z.input<typeof updatePaymentMethodSchema>;
export type UpdatePaymentMethodParsedInput = z.infer<
  typeof updatePaymentMethodSchema
>;