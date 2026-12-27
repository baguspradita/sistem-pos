import { z } from "zod";

const optionalNullableText = (maxLength: number, maxMessage: string) =>
  z
    .union([
      z
        .string({ error: "Input harus berupa teks." })
        .trim()
        .max(maxLength, maxMessage),
      z.null(),
    ])
    .optional()
    .transform((value) => (value === "" ? null : value));

export const createOutletSchema = z.object({
  name: z
    .string({ error: "Nama outlet wajib diisi (min. 2 karakter)." })
    .trim()
    .min(2, "Nama outlet wajib diisi (min. 2 karakter).")
    .max(160, "Nama outlet maksimal 160 karakter."),
  address: optionalNullableText(500, "Alamat outlet maksimal 500 karakter."),
  phone: optionalNullableText(32, "Nomor telepon maksimal 32 karakter."),
});

export type CreateOutletInput = z.infer<typeof createOutletSchema>;