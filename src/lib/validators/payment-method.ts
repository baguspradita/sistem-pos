/**
 * Skema validasi Zod untuk pengelolaan metode pembayaran (tunai "cash" maupun
 * non-tunai "non_cash" seperti QRIS, transfer bank, atau kartu/EDC).
 *
 * Memastikan nama, tipe pembayaran, kebutuhan nomor referensi, status aktif,
 * dan urutan tampil selalu valid sebelum diproses API.
 */

import { z } from "zod";
import { PAYMENT_METHOD_TYPES } from "@/db/schema.mysql";

/** Batas atas nilai urutan tampil metode pembayaran di layar kasir. */
export const MAX_PAYMENT_METHOD_SORT_ORDER = 1_000_000;

/** Skema pembuatan metode pembayaran baru dengan nilai bawaan untuk field opsional. */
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

/**
 * Skema pembaruan parsial metode pembayaran.
 * Kolom `type` sengaja tidak disertakan agar klasifikasi cash/non_cash tidak
 * berubah pada transaksi historis yang sudah merujuk metode ini.
 */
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
  // Mencegah request PATCH kosong tanpa satu pun field yang diperbarui.
  .refine(
    (data) => Object.values(data).some((value) => value !== undefined),
    {
      error: "Minimal satu kolom metode pembayaran harus diperbarui",
    },
  );

/** Tipe input mentah sebelum .default() diterapkan (requiresReference dan sortOrder opsional). */
export type CreatePaymentMethodInput = z.input<typeof createPaymentMethodSchema>;
/** Tipe hasil validasi lengkap setelah nilai bawaan diterapkan. */
export type CreatePaymentMethodParsedInput = z.infer<
  typeof createPaymentMethodSchema
>;
/** Tipe input mentah pembaruan parsial metode pembayaran. */
export type UpdatePaymentMethodInput = z.input<typeof updatePaymentMethodSchema>;
/** Tipe hasil validasi pembaruan parsial metode pembayaran. */
export type UpdatePaymentMethodParsedInput = z.infer<
  typeof updatePaymentMethodSchema
>;