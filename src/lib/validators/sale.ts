import { z } from "zod";
import { MAX_MONEY_AMOUNT, toQuantityDecimal } from "@/lib/money";

export const MAX_SALE_LINES = 100;
export const MIN_IDEMPOTENCY_KEY_LENGTH = 16;
export const MAX_IDEMPOTENCY_KEY_LENGTH = 64;
export const MAX_REFERENCE_NUMBER_LENGTH = 128;

const quantitySchema = z
  .union([z.string(), z.number()], {
    error: "Kuantitas harus berupa angka atau teks angka",
  })
  .transform((value, ctx) => {
    try {
      const decimal = toQuantityDecimal(value);
      if (decimal === "0.000") {
        ctx.addIssue({
          code: "custom",
          message: "Kuantitas harus lebih dari nol",
        });
        return z.NEVER;
      }
      return decimal;
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        message:
          error instanceof RangeError
            ? error.message
            : "Kuantitas tidak valid",
      });
      return z.NEVER;
    }
  });

export const saleItemInputSchema = z.object({
  itemId: z.uuid("ID item tidak valid"),
  quantity: quantitySchema,
});

export const salePaymentInputSchema = z.object({
  methodId: z.uuid("ID metode pembayaran tidak valid"),
  // Nominal pembayaran tidak dikirim klien: total selalu dihitung server.
  cashReceived: z
    .number({ error: "Uang diterima harus berupa angka" })
    .int("Uang diterima harus berupa bilangan bulat Rupiah")
    .min(0, "Uang diterima minimal Rp 0")
    .max(MAX_MONEY_AMOUNT, "Uang diterima terlalu besar")
    .optional(),
  referenceNumber: z
    .string({ error: "Nomor referensi harus berupa teks" })
    .trim()
    .max(
      MAX_REFERENCE_NUMBER_LENGTH,
      "Nomor referensi maksimal 128 karakter",
    )
    .optional(),
});

export const createSaleSchema = z
  .object({
    outletId: z.uuid("ID outlet tidak valid").optional(),
    idempotencyKey: z
      .string({ error: "Kunci idempotensi wajib diisi" })
      .trim()
      .min(
        MIN_IDEMPOTENCY_KEY_LENGTH,
        "Kunci idempotensi minimal 16 karakter",
      )
      .max(
        MAX_IDEMPOTENCY_KEY_LENGTH,
        "Kunci idempotensi maksimal 64 karakter",
      )
      .regex(
        /^[A-Za-z0-9_-]+$/,
        "Kunci idempotensi hanya boleh berisi huruf, angka, minus, dan garis bawah",
      ),
    clientTotal: z
      .number({ error: "Total dari klien harus berupa angka" })
      .int("Total dari klien harus berupa bilangan bulat Rupiah")
      .min(0, "Total dari klien minimal Rp 0")
      .max(MAX_MONEY_AMOUNT, "Total dari klien terlalu besar"),
    items: z
      .array(saleItemInputSchema)
      .min(1, "Minimal satu item harus dipilih")
      .max(MAX_SALE_LINES, `Maksimal ${MAX_SALE_LINES} baris per transaksi`),
    payment: salePaymentInputSchema,
  })
  .superRefine((data, ctx) => {
    const seen = new Set<string>();

    data.items.forEach((item, index) => {
      if (seen.has(item.itemId)) {
        ctx.addIssue({
          code: "custom",
          path: ["items", index, "itemId"],
          message: "Item yang sama tidak boleh muncul lebih dari sekali",
        });
      }
      seen.add(item.itemId);
    });
  });

export const voidSaleSchema = z.object({
  reason: z
    .string({ error: "Alasan pembatalan wajib diisi" })
    .trim()
    .min(3, "Alasan pembatalan minimal 3 karakter")
    .max(500, "Alasan pembatalan maksimal 500 karakter"),
});

export type SaleItemInput = z.infer<typeof saleItemInputSchema>;
export type SalePaymentInput = z.infer<typeof salePaymentInputSchema>;
export type CreateSaleInput = z.input<typeof createSaleSchema>;
export type CreateSaleParsedInput = z.infer<typeof createSaleSchema>;
export type VoidSaleInput = z.input<typeof voidSaleSchema>;
export type VoidSaleParsedInput = z.infer<typeof voidSaleSchema>;
