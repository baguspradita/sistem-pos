/**
 * Skema validasi Zod untuk pembuatan data outlet (cabang toko).
 *
 * Memastikan nama cabang terisi dengan panjang wajar dan menormalkan kolom
 * opsional (alamat serta nomor telepon) supaya tidak menyimpan string kosong
 * di database.
 */

import { z } from "zod";

/**
 * Membuat skema teks opsional dan nullable untuk field outlet.
 * Spasi di tepi dipangkas, dan string kosong "" dikonversi menjadi null agar
 * data kosong tersimpan konsisten di database.
 *
 * @param maxLength Batas panjang karakter setelah di-trim.
 * @param maxMessage Pesan error saat teks melebihi batas.
 * @returns Skema Zod opsional dan nullable.
 */
const optionalNullableText = (maxLength: number, maxMessage: string) =>
  z
    .union([
      z
        .string({ error: "Input harus berupa teks." })
        .trim()
        .max(maxLength, maxMessage),
      z.null(),
    ])
    // .optional() menjaga field undefined tidak ikut diubah oleh .transform().
    .optional()
    .transform((value) => (value === "" ? null : value));

/** Skema validasi pembuatan outlet (cabang toko) baru. */
export const createOutletSchema = z.object({
  name: z
    .string({ error: "Nama outlet wajib diisi (min. 2 karakter)." })
    .trim()
    .min(2, "Nama outlet wajib diisi (min. 2 karakter).")
    .max(160, "Nama outlet maksimal 160 karakter."),
  address: optionalNullableText(500, "Alamat outlet maksimal 500 karakter."),
  phone: optionalNullableText(32, "Nomor telepon maksimal 32 karakter."),
});

/** Tipe data outlet baru hasil validasi createOutletSchema. */
export type CreateOutletInput = z.infer<typeof createOutletSchema>;