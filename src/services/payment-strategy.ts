import type { PaymentMethodType } from "@/db/schema.mysql";
import { ValidationError } from "@/lib/auth/errors";
import { formatRupiah, subtractMoney } from "@/lib/money";

export interface PaymentMethodSnapshot {
  name: string;
  type: PaymentMethodType;
  requiresReference: boolean;
}

export interface PaymentRequestInput {
  cashReceived?: number;
  referenceNumber?: string;
}

export interface PaymentSettlement {
  amount: number;
  cashReceived: number | null;
  changeAmount: number | null;
  referenceNumber: string | null;
}

const MIN_REFERENCE_LENGTH = 4;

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
    changeAmount: subtractMoney(input.cashReceived, total),
    referenceNumber: normalizeReference(input.referenceNumber),
  };
}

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

/** Menentukan aturan pembayaran berdasarkan tipe metode, tanpa hierarki kelas. */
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
