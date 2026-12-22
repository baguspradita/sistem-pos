import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { payments, sales } from "@/db/schema.mysql";
import type { PaymentMethodType } from "@/db/schema.mysql";
import type { DbExecutor } from "./types";

export type PaymentRow = typeof payments.$inferSelect;

export interface InsertPaymentInput {
  id: string;
  tenantId: string;
  saleId: string;
  paymentMethodId?: string | null;
  methodNameSnapshot: string;
  methodType: PaymentMethodType;
  amount: number;
  cashReceived?: number | null;
  changeAmount?: number | null;
  referenceNumber?: string | null;
}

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

export async function listPaymentsBySaleIds(
  exec: DbExecutor,
  tenantId: string,
  saleIds: string[],
): Promise<PaymentRow[]> {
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
 * Total pembayaran tunai pada satu shift, hanya dari penjualan yang tidak
 * dibatalkan. Dipakai untuk menghitung kas seharusnya saat tutup shift.
 */
export async function sumCompletedCashPaymentsForShift(
  exec: DbExecutor,
  tenantId: string,
  shiftId: string,
): Promise<number> {
  const [row] = await exec
    .select({
      total: sql<string | null>`COALESCE(SUM(${payments.amount}), 0)`,
    })
    .from(payments)
    .innerJoin(sales, eq(sales.id, payments.saleId))
    .where(
      and(
        eq(payments.tenantId, tenantId),
        eq(sales.tenantId, tenantId),
        eq(sales.shiftId, shiftId),
        eq(sales.status, "completed"),
        eq(payments.methodType, "cash"),
      ),
    );

  return Number(row?.total ?? 0);
}
