import { z } from "zod";
import { MAX_MONEY_AMOUNT } from "@/lib/money";

const cashAmountSchema = (label: string) =>
  z
    .number({ error: `${label} harus berupa angka` })
    .int(`${label} harus berupa bilangan bulat Rupiah`)
    .min(0, `${label} minimal Rp 0`)
    .max(MAX_MONEY_AMOUNT, `${label} terlalu besar`);

export const openShiftSchema = z.object({
  outletId: z.uuid("ID outlet tidak valid").optional(),
  openingCash: cashAmountSchema("Saldo awal"),
});

export const closeShiftSchema = z.object({
  outletId: z.uuid("ID outlet tidak valid").optional(),
  actualCash: cashAmountSchema("Kas fisik"),
  note: z
    .string({ error: "Catatan harus berupa teks" })
    .trim()
    .max(500, "Catatan maksimal 500 karakter")
    .optional(),
});

export type OpenShiftInput = z.input<typeof openShiftSchema>;
export type OpenShiftParsedInput = z.infer<typeof openShiftSchema>;
export type CloseShiftInput = z.input<typeof closeShiftSchema>;
export type CloseShiftParsedInput = z.infer<typeof closeShiftSchema>;
