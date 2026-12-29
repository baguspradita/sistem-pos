/**
 * Skema validasi Zod untuk mutasi stok manual: barang masuk ("purchase_in")
 * dan penyesuaian stok/opname ("adjustment").
 *
 * `quantityDelta` dikirim sebagai string angka desimal bertanda (+ / -) agar
 * tidak kehilangan presisi floating point sebelum dikonversi ke skala integer
 * millis oleh helper di `@/lib/money`.
 */

import { z } from "zod";
import { signedQuantityToMillis, toSignedQuantityDecimal } from "@/lib/money";

/** Daftar tipe mutasi stok manual yang diizinkan melalui API stok. */
export const STOCK_ADJUSTMENT_TYPES = ["purchase_in", "adjustment"] as const;
/** Tipe union dari nilai STOCK_ADJUSTMENT_TYPES. */
export type StockAdjustmentType = (typeof STOCK_ADJUSTMENT_TYPES)[number];

// Tanda +/- opsional, minimal 1 digit bulat, diikuti opsional titik dan 1-3 digit desimal.
const QUANTITY_DELTA_PATTERN = /^[+-]?\d+(\.\d{1,3})?$/;

/**
 * Skema validasi mutasi stok manual dengan aturan tanda berbeda per tipe:
 * - "purchase_in" wajib bernilai positif (> 0).
 * - "adjustment" boleh positif atau negatif, tetapi tidak boleh nol (0).
 * Setelah lolos validasi, `quantityDelta` dinormalkan ke format decimal(12,3).
 */
export const adjustStockSchema = z
  .object({
    // Opsional: bila tidak dikirim, server memakai outlet aktif dari sesi pengguna.
    outletId: z.uuid("ID outlet tidak valid").optional(),
    itemId: z.uuid("ID item tidak valid"),
    type: z.enum(STOCK_ADJUSTMENT_TYPES, {
      error: "Tipe mutasi harus purchase_in atau adjustment",
    }),
    quantityDelta: z
      .string({ error: "Jumlah mutasi stok wajib berupa teks angka desimal" })
      .trim()
      .regex(
        QUANTITY_DELTA_PATTERN,
        "Jumlah mutasi harus berupa angka desimal dengan maksimal 3 angka di belakang koma",
      ),
    reason: z
      .string({ error: "Alasan mutasi stok wajib diisi" })
      .trim()
      .min(3, "Alasan minimal 3 karakter")
      .max(255, "Alasan maksimal 255 karakter"),
  })
  // Validasi silang antara `type` dan nilai numerik `quantityDelta` memakai integer millis.
  .superRefine((data, ctx) => {
    let millis: number;
    try {
      millis = signedQuantityToMillis(data.quantityDelta);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        path: ["quantityDelta"],
        message:
          error instanceof RangeError
            ? error.message
            : "Jumlah mutasi stok tidak valid",
      });
      return;
    }

    if (data.type === "purchase_in" && millis <= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["quantityDelta"],
        message: "Jumlah barang masuk harus lebih dari 0",
      });
      return;
    }

    if (data.type === "adjustment" && millis === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["quantityDelta"],
        message: "Selisih penyesuaian stok tidak boleh nol",
      });
    }
  })
  // Normalisasi akhir ke 3 angka desimal (mis. "+5" -> "5.000", "-2.5" -> "-2.500").
  .transform((data) => ({
    ...data,
    quantityDelta: toSignedQuantityDecimal(data.quantityDelta),
  }));

/** Tipe input mentah mutasi stok sebelum normalisasi. */
export type AdjustStockInput = z.input<typeof adjustStockSchema>;
/** Tipe data mutasi stok setelah lolos validasi dan normalisasi decimal(12,3). */
export type AdjustStockParsedInput = z.infer<typeof adjustStockSchema>;