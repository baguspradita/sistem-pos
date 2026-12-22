import { z } from "zod";
import { signedQuantityToMillis, toSignedQuantityDecimal } from "@/lib/money";

export const STOCK_ADJUSTMENT_TYPES = ["purchase_in", "adjustment"] as const;
export type StockAdjustmentType = (typeof STOCK_ADJUSTMENT_TYPES)[number];

const QUANTITY_DELTA_PATTERN = /^[+-]?\d+(\.\d{1,3})?$/;

export const adjustStockSchema = z
  .object({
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
  .transform((data) => ({
    ...data,
    quantityDelta: toSignedQuantityDecimal(data.quantityDelta),
  }));

export type AdjustStockInput = z.input<typeof adjustStockSchema>;
export type AdjustStockParsedInput = z.infer<typeof adjustStockSchema>;