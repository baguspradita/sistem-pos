/**
 * @file payment.repository.ts
 * Repository untuk penyimpanan dan pembacaan data pembayaran transaksi penjualan.
 *
 * Satu penjualan dapat memiliki lebih dari satu baris pembayaran (misalnya split
 * payment tunai + QRIS). Seluruh query selalu dibatasi `tenantId` dan diisolasi di
 * sini agar perhitungan kas shift maupun tampilan struk memakai aturan yang seragam.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { payments, sales } from "@/db/schema.mysql";
import type { PaymentMethodType } from "@/db/schema.mysql";
import type { DbExecutor } from "./types";

/**
 * Tipe satu baris hasil `SELECT` dari tabel `payments`.
 * Menggunakan `$inferSelect` milik Drizzle agar tipe TypeScript selalu sinkron
 * otomatis dengan definisi kolom di `schema.mysql.ts`.
 */
export type PaymentRow = typeof payments.$inferSelect;

/**
 * Input untuk mencatat satu baris pembayaran pada sebuah penjualan.
 * Nama dan tipe metode disimpan sebagai snapshot agar histori pembayaran tidak
 * berubah apabila master metode pembayaran nantinya diganti atau dinonaktifkan.
 */
export interface InsertPaymentInput {
  /** ID unik baris pembayaran. */
  id: string;
  /** ID tenant pemilik transaksi. */
  tenantId: string;
  /** ID penjualan yang dibayar. */
  saleId: string;
  /** ID master metode pembayaran terkait (boleh null jika tidak terikat master). */
  paymentMethodId?: string | null;
  /** Snapshot nama metode saat transaksi terjadi (misalnya "Tunai" atau "QRIS"). */
  methodNameSnapshot: string;
  /** Jenis metode pembayaran (`cash`, non-tunai, dan lainnya sesuai skema). */
  methodType: PaymentMethodType;
  /** Nominal pembayaran yang tercatat untuk baris ini. */
  amount: number;
  /** Jumlah uang tunai yang diterima dari pelanggan (khusus tunai). */
  cashReceived?: number | null;
  /** Nominal kembalian yang diberikan kepada pelanggan (khusus tunai). */
  changeAmount?: number | null;
  /** Nomor referensi bukti pembayaran non-tunai bila diperlukan. */
  referenceNumber?: string | null;
}

/**
 * Menyimpan satu catatan pembayaran ke tabel `payments`.
 * Nilai opsional yang `undefined` dikonversi menjadi `null` agar penyimpanan ke
 * kolom nullable MySQL selalu eksplisit dan konsisten.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param input Data pembayaran yang akan dicatat.
 */
export async function insertPayment(
  exec: DbExecutor,
  input: InsertPaymentInput,
): Promise<void> {
  await exec.insert(payments).values({
    id: input.id,
    tenantId: input.tenantId,
    saleId: input.saleId,
    paymentMethodId: input.paymentMethodId ?? null,
    methodNameSnapshot: input.methodNameSnapshot,
    methodType: input.methodType,
    amount: input.amount,
    cashReceived: input.cashReceived ?? null,
    changeAmount: input.changeAmount ?? null,
    referenceNumber: input.referenceNumber ?? null,
  });
}

/**
 * Mengambil seluruh baris pembayaran milik satu penjualan secara kronologis.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik transaksi.
 * @param saleId ID penjualan yang pembayarannya ingin diambil.
 * @returns Daftar pembayaran terurut dari yang paling awal dibuat.
 */
export async function listPaymentsBySale(
  exec: DbExecutor,
  tenantId: string,
  saleId: string,
): Promise<PaymentRow[]> {
  return exec
    .select()
    .from(payments)
    .where(
      and(eq(payments.tenantId, tenantId), eq(payments.saleId, saleId)),
    )
    .orderBy(asc(payments.createdAt));
}

/**
 * Mengambil pembayaran untuk banyak penjualan sekaligus dalam satu query (`IN`).
 * Pola batch ini mencegah masalah query N+1 ketika menampilkan daftar penjualan.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik transaksi.
 * @param saleIds Daftar ID penjualan yang ingin dimuat pembayarannya.
 * @returns Daftar pembayaran terurut berdasarkan waktu buat; array kosong bila `saleIds` kosong.
 */
export async function listPaymentsBySaleIds(
  exec: DbExecutor,
  tenantId: string,
  saleIds: string[],
): Promise<PaymentRow[]> {
  // Hindari `IN ()` kosong karena MySQL akan melempar syntax error.
  if (saleIds.length === 0) return [];

  return exec
    .select()
    .from(payments)
    .where(
      and(eq(payments.tenantId, tenantId), inArray(payments.saleId, saleIds)),
    )
    .orderBy(asc(payments.createdAt));
}

/**
 * Menghitung total pembayaran tunai pada satu shift dari penjualan berstatus
 * `completed` (penjualan yang dibatalkan/void tidak ikut dihitung).
 * Dipakai untuk menentukan kas seharusnya (`expectedCash`) saat menutup shift.
 *
 * @param exec Koneksi database atau objek transaksi aktif.
 * @param tenantId ID tenant pemilik shift dan penjualan.
 * @param shiftId ID shift yang total kas masuknya ingin dihitung.
 * @returns Total nominal pembayaran tunai yang valid (0 bila belum ada transaksi tunai).
 */
export async function sumCompletedCashPaymentsForShift(
  exec: DbExecutor,
  tenantId: string,
  shiftId: string,
): Promise<number> {
  const [row] = await exec
    .select({
      // `COALESCE(..., 0)` memastikan hasil tetap 0 (bukan NULL) ketika belum ada baris cocok.
      total: sql<string | null>`COALESCE(SUM(${payments.amount}), 0)`,
    })
    .from(payments)
    .innerJoin(sales, eq(sales.id, payments.saleId))
    .where(
      and(
        // Filter `tenantId` pada kedua tabel agar relasi lintas tenant selalu tertolak.
        eq(payments.tenantId, tenantId),
        eq(sales.tenantId, tenantId),
        eq(sales.shiftId, shiftId),
        eq(sales.status, "completed"),
        eq(payments.methodType, "cash"),
      ),
    );

  // Driver MySQL dapat mengembalikan hasil `SUM` sebagai string desimal, sehingga perlu dikonversi ke number.
  return Number(row?.total ?? 0);
}
