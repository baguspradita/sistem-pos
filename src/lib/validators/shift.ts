/**
 * Skema validasi Zod untuk pembukaan dan penutupan shift kasir.
 *
 * Memastikan nominal saldo awal kas (modal laci) dan kas fisik saat tutup shift
 * selalu berupa bilangan bulat Rupiah non-negatif dalam batas MAX_MONEY_AMOUNT.
 */

import { z } from "zod";
import { MAX_MONEY_AMOUNT } from "@/lib/money";

/**
 * Helper pembuat skema nominal uang tunai non-negatif dalam integer Rupiah.
 *
 * @param label Label bahasa Indonesia untuk pesan error (mis. "Saldo awal").
 * @returns Skema Zod bilangan bulat non-negatif dengan batas MAX_MONEY_AMOUNT.
 */
const cashAmountSchema = (label: string) =>
  z
    .number({ error: `${label} harus berupa angka` })
    .int(`${label} harus berupa bilangan bulat Rupiah`)
    .min(0, `${label} minimal Rp 0`)
    .max(MAX_MONEY_AMOUNT, `${label} terlalu besar`);

/** Skema validasi pembukaan shift kasir baru. */
export const openShiftSchema = z.object({
  // Opsional: jika dikosongkan, server menggunakan outlet aktif dari sesi pengguna.
  outletId: z.uuid("ID outlet tidak valid").optional(),
  openingCash: cashAmountSchema("Saldo awal"),
});

/** Skema validasi penutupan shift kasir beserta catatan selisih opsional. */
export const closeShiftSchema = z.object({
  // Opsional: jika dikosongkan, server menggunakan outlet aktif dari sesi pengguna.
  outletId: z.uuid("ID outlet tidak valid").optional(),
  actualCash: cashAmountSchema("Kas fisik"),
  note: z
    .string({ error: "Catatan harus berupa teks" })
    .trim()
    .max(500, "Catatan maksimal 500 karakter")
    .optional(),
});

/** Tipe input mentah pembukaan shift. */
export type OpenShiftInput = z.input<typeof openShiftSchema>;
/** Tipe data pembukaan shift setelah validasi Zod. */
export type OpenShiftParsedInput = z.infer<typeof openShiftSchema>;
/** Tipe input mentah penutupan shift. */
export type CloseShiftInput = z.input<typeof closeShiftSchema>;
/** Tipe data penutupan shift setelah validasi Zod (note sudah di-trim). */
export type CloseShiftParsedInput = z.infer<typeof closeShiftSchema>;
