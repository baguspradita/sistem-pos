/**
 * @file payment-strategy.ts
 * Strategi validasi dan perhitungan penyelesaian pembayaran (tunai vs non-tunai).
 *
 * File ini sengaja dibuat murni (tanpa akses database) menggunakan fungsi biasa
 * agar mudah dibaca, diuji secara unit test, dan dipakai ulang oleh `checkout.service.ts`
 * tanpa perlu hierarki kelas OOP yang rumit.
 *
 * Aturan domain utama:
 * 1. Tunai (`type === "cash"`): `cashReceived` wajib diisi dan >= `total`;
 *    kembalian (`changeAmount`) dihitung dari selisih `cashReceived - total`.
 * 2. Non-tunai (selain `"cash"`): `cashReceived` wajib kosong (`undefined`),
 *    kembalian selalu `null`, dan `referenceNumber` wajib bila metode menandai `requiresReference`.
 * 3. Nomor referensi opsional maupun wajib harus minimal 4 karakter setelah di-trim.
 */
import type { PaymentMethodType } from "@/db/schema.mysql";
import { ValidationError } from "@/lib/auth/errors";
import { formatRupiah, subtractMoney } from "@/lib/money";

/**
 * Snapshot aturan metode pembayaran yang relevan saat menghitung penyelesaian.
 */
export interface PaymentMethodSnapshot {
  /** Nama metode pembayaran (dipakai dalam pesan error agar jelas bagi kasir). */
  name: string;
  /** Jenis metode pembayaran (`cash` atau tipe non-tunai). */
  type: PaymentMethodType;
  /** Penanda apakah nomor referensi (mis. ID transaksi QRIS/transfer) wajib diisi. */
  requiresReference: boolean;
}

/**
 * Input pembayaran yang dikirim dari klien pada saat checkout.
 */
export interface PaymentRequestInput {
  /** Nominal uang tunai yang diserahkan pembeli; hanya untuk metode `cash`. */
  cashReceived?: number;
  /** Nomor referensi pembayaran eksternal atau catatan struk EDC/QRIS. */
  referenceNumber?: string;
}

/**
 * Hasil penyelesaian pembayaran yang siap disimpan ke tabel `payments`.
 */
export interface PaymentSettlement {
  /** Nominal yang dibayarkan (selalu sama dengan `total` transaksi). */
  amount: number;
  /** Uang tunai diterima; `null` untuk pembayaran non-tunai. */
  cashReceived: number | null;
  /** Kembalian tunai; `null` untuk pembayaran non-tunai. */
  changeAmount: number | null;
  /** Nomor referensi yang sudah dirapikan (`trim`), atau `null` bila kosong. */
  referenceNumber: string | null;
}

// Batas minimum panjang nomor referensi agar kode transaksi seperti "-" atau "12" ditolak.
const MIN_REFERENCE_LENGTH = 4;

/**
 * Merapikan nomor referensi: string kosong diubah menjadi `null`,
 * sedangkan nilai yang diisi wajib minimal 4 karakter.
 *
 * @param referenceNumber Nomor referensi mentah dari input pembayaran.
 * @returns String referensi yang sudah di-trim, atau `null` jika tidak diisi.
 * @throws {ValidationError} Jika panjang referensi setelah trim kurang dari 4 karakter.
 */
function normalizeReference(referenceNumber?: string): string | null {
  const reference = referenceNumber?.trim() ?? "";
  if (reference.length === 0) return null;
  if (reference.length < MIN_REFERENCE_LENGTH) {
    throw new ValidationError("Nomor referensi minimal 4 karakter.", {
      "payment.referenceNumber": ["Nomor referensi minimal 4 karakter"],
    });
  }
  return reference;
}

/**
 * Memvalidasi dan menghitung penyelesaian pembayaran tunai (`cash`).
 * Uang diterima tidak boleh kosong atau kurang dari total belanja.
 *
 * @param total Total tagihan transaksi menurut perhitungan server.
 * @param input Input nominal uang diterima dan referensi opsional.
 * @returns Hasil settlement berisi `cashReceived` dan `changeAmount`.
 * @throws {ValidationError} Jika uang diterima kosong, kurang dari total, atau referensi terlalu pendek.
 */
export function settleCashPayment(
  total: number,
  input: PaymentRequestInput,
): PaymentSettlement {
  if (input.cashReceived === undefined) {
    throw new ValidationError(
      "Uang diterima wajib diisi untuk pembayaran tunai.",
      {
        "payment.cashReceived": ["Uang diterima wajib diisi"],
      },
    );
  }

  if (input.cashReceived < total) {
    throw new ValidationError("Uang diterima kurang dari total transaksi.", {
      "payment.cashReceived": [
        `Kurang ${formatRupiah(total - input.cashReceived)}`,
      ],
    });
  }

  return {
    amount: total,
    cashReceived: input.cashReceived,
    // Pakai helper subtractMoney agar aritmatika uang tetap konsisten dan aman dari galat floating-point.
    changeAmount: subtractMoney(input.cashReceived, total),
    referenceNumber: normalizeReference(input.referenceNumber),
  };
}

/**
 * Memvalidasi dan membentuk penyelesaian pembayaran non-tunai (mis. QRIS, transfer, debit).
 * Menolak `cashReceived` agar tidak ada data uang fisik tercatat pada transaksi non-tunai.
 *
 * @param total Total tagihan transaksi menurut perhitungan server.
 * @param method Snapshot metode pembayaran yang dipilih.
 * @param input Input pembayaran dari klien.
 * @returns Hasil settlement dengan `cashReceived` dan `changeAmount` bernilai `null`.
 * @throws {ValidationError} Jika `cashReceived` ikut dikirim, referensi kurang panjang, atau referensi wajib tapi kosong.
 */
export function settleNonCashPayment(
  total: number,
  method: PaymentMethodSnapshot,
  input: PaymentRequestInput,
): PaymentSettlement {
  if (input.cashReceived !== undefined) {
    throw new ValidationError(
      "Uang diterima hanya dipakai untuk pembayaran tunai.",
      {
        "payment.cashReceived": [
          "Hapus uang diterima untuk metode non-tunai",
        ],
      },
    );
  }

  const referenceNumber = normalizeReference(input.referenceNumber);

  // Beberapa metode (mis. transfer/EDC) mewajibkan nomor referensi untuk rekonsiliasi mutasi bank.
  if (method.requiresReference && !referenceNumber) {
    throw new ValidationError(
      `Nomor referensi wajib diisi untuk ${method.name}.`,
      {
        "payment.referenceNumber": ["Nomor referensi wajib diisi"],
      },
    );
  }

  return {
    amount: total,
    cashReceived: null,
    changeAmount: null,
    referenceNumber,
  };
}

/**
 * Memilih strategi penyelesaian pembayaran berdasarkan tipe metode (`cash` vs non-tunai),
 * tanpa menggunakan hierarki kelas.
 *
 * @param total Total tagihan transaksi yang sah dari server.
 * @param method Snapshot aturan metode pembayaran.
 * @param input Detail pembayaran dari request checkout.
 * @returns Objek penyelesaian pembayaran yang siap dicatat ke tabel `payments`.
 * @throws {ValidationError} Jika input melanggar aturan strategi tunai atau non-tunai.
 */
export function settlePayment(
  total: number,
  method: PaymentMethodSnapshot,
  input: PaymentRequestInput,
): PaymentSettlement {
  if (method.type === "cash") {
    return settleCashPayment(total, input);
  }

  return settleNonCashPayment(total, method, input);
}
