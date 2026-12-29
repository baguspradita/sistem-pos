/**
 * Skema validasi Zod untuk transaksi penjualan kasir dan pembatalan (void).
 *
 * Prinsip keamanan transaksi di modul ini:
 * 1. `idempotencyKey` wajib dikirim agar request ulang (mis. klik ganda atau
 *    koneksi putus-nyambung) tidak membuat dua transaksi terpisah.
 * 2. Nominal pembayaran final selalu dihitung ulang di server; klien hanya
 *    mengirim `clientTotal` sebagai pembanding terhadap harga terbaru.
 * 3. Item yang sama tidak boleh muncul dua kali dalam satu struk agar
 *    pengurangan stok dan tampilan baris transaksi tetap jelas.
 */

import { z } from "zod";
import { MAX_MONEY_AMOUNT, toQuantityDecimal } from "@/lib/money";

/** Jumlah maksimum baris item dalam satu transaksi penjualan. */
export const MAX_SALE_LINES = 100;
/** Panjang minimum kunci idempotensi per transaksi dari klien. */
export const MIN_IDEMPOTENCY_KEY_LENGTH = 16;
/** Panjang maksimum kunci idempotensi per transaksi dari klien. */
export const MAX_IDEMPOTENCY_KEY_LENGTH = 64;
/** Panjang maksimum nomor referensi pembayaran non-tunai (mis. ID transfer/EDC). */
export const MAX_REFERENCE_NUMBER_LENGTH = 128;

/**
 * Skema kuantitas baris penjualan: menerima angka atau string angka (mis. 0.5
 * atau "0.5"), menormalkannya menjadi string decimal(12,3), dan menolak nilai 0.
 */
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
        // z.NEVER menghentikan pipeline validasi setelah issue ditambahkan.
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

/** Skema satu baris item yang dipilih kasir saat checkout. */
export const saleItemInputSchema = z.object({
  itemId: z.uuid("ID item tidak valid"),
  quantity: quantitySchema,
});

/** Skema rincian pembayaran transaksi dari klien. */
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

/**
 * Skema pembuatan transaksi penjualan baru beserta pengecekan anti-duplikasi
 * `itemId` di dalam array `items`.
 */
export const createSaleSchema = z
  .object({
    // Opsional: jika tidak dikirim, server memakai outlet aktif dari sesi pengguna.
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
      // Batasi ke karakter aman URL/header (tanpa spasi atau simbol khusus).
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
  // Gunakan Set untuk mendeteksi itemId duplikat dalam sekali jalan (kompleksitas O(n)).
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

/** Skema pembatalan (void) transaksi penjualan dengan alasan wajib. */
export const voidSaleSchema = z.object({
  reason: z
    .string({ error: "Alasan pembatalan wajib diisi" })
    .trim()
    .min(3, "Alasan pembatalan minimal 3 karakter")
    .max(500, "Alasan pembatalan maksimal 500 karakter"),
});

/** Tipe baris item setelah kuantitas dinormalkan ke string decimal(12,3). */
export type SaleItemInput = z.infer<typeof saleItemInputSchema>;
/** Tipe rincian pembayaran hasil validasi. */
export type SalePaymentInput = z.infer<typeof salePaymentInputSchema>;
/** Tipe input mentah transaksi penjualan (kuantitas boleh string atau number). */
export type CreateSaleInput = z.input<typeof createSaleSchema>;
/** Tipe data transaksi penjualan setelah lolos validasi dan normalisasi Zod. */
export type CreateSaleParsedInput = z.infer<typeof createSaleSchema>;
/** Tipe input mentah permintaan pembatalan transaksi. */
export type VoidSaleInput = z.input<typeof voidSaleSchema>;
/** Tipe data pembatalan transaksi setelah di-trim dan divalidasi. */
export type VoidSaleParsedInput = z.infer<typeof voidSaleSchema>;
