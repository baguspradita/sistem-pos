import { and, asc, count, desc, eq, gte, lt, lte, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import { outlets, saleItems, sales, users } from "@/db/schema.mysql";
import type { SaleStatus } from "@/db/schema.mysql";
import type { DbExecutor } from "./types";

export type SaleRow = typeof sales.$inferSelect;
export type SaleItemRow = typeof saleItems.$inferSelect;

export interface InsertSaleInput {
  id: string;
  tenantId: string;
  outletId: string;
  shiftId?: string | null;
  cashierId: string;
  idempotencyKey: string;
  receiptNumber: string;
  subtotal: number;
  total: number;
  clientTotal: number;
  hasPriceDiscrepancy: boolean;
  status?: SaleStatus;
  soldAt: Date;
}

export interface InsertSaleItemInput {
  id: string;
  itemId?: string | null;
  itemNameSnapshot: string;
  unitNameSnapshot: string;
  unitAllowDecimalSnapshot: boolean;
  priceSnapshot: number;
  quantity: string;
  subtotal: number;
}

export async function insertSale(
  exec: DbExecutor,
  input: InsertSaleInput,
): Promise<void> {
  await exec.insert(sales).values({
    id: input.id,
    tenantId: input.tenantId,
    outletId: input.outletId,
    shiftId: input.shiftId ?? null,
    cashierId: input.cashierId,
    idempotencyKey: input.idempotencyKey,
    receiptNumber: input.receiptNumber,
    subtotal: input.subtotal,
    total: input.total,
    clientTotal: input.clientTotal,
    hasPriceDiscrepancy: input.hasPriceDiscrepancy,
    status: input.status ?? "completed",
    soldAt: input.soldAt,
  });
}

export async function insertSaleItems(
  exec: DbExecutor,
  tenantId: string,
  saleId: string,
  items: InsertSaleItemInput[],
): Promise<void> {
  if (items.length === 0) return;

  await exec.insert(saleItems).values(
    items.map((item) => ({
      id: item.id,
      tenantId,
      saleId,
      itemId: item.itemId ?? null,
      itemNameSnapshot: item.itemNameSnapshot,
      unitNameSnapshot: item.unitNameSnapshot,
      unitAllowDecimalSnapshot: item.unitAllowDecimalSnapshot,
      priceSnapshot: item.priceSnapshot,
      quantity: item.quantity,
      subtotal: item.subtotal,
    })),
  );
}

export async function findSaleByIdempotencyKey(
  exec: DbExecutor,
  tenantId: string,
  idempotencyKey: string,
): Promise<SaleRow | null> {
  const [row] = await exec
    .select()
    .from(sales)
    .where(
      and(
        eq(sales.tenantId, tenantId),
        eq(sales.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);

  return row ?? null;
}

export async function findSaleById(
  exec: DbExecutor,
  tenantId: string,
  saleId: string,
): Promise<SaleRow | null> {
  const [row] = await exec
    .select()
    .from(sales)
    .where(and(eq(sales.tenantId, tenantId), eq(sales.id, saleId)))
    .limit(1);

  return row ?? null;
}

export async function findSaleByIdForUpdate(
  exec: DbExecutor,
  tenantId: string,
  saleId: string,
): Promise<SaleRow | null> {
  const [row] = await exec
    .select()
    .from(sales)
    .where(and(eq(sales.tenantId, tenantId), eq(sales.id, saleId)))
    .limit(1)
    .for("update");

  return row ?? null;
}

export async function listSaleItems(
  exec: DbExecutor,
  tenantId: string,
  saleId: string,
): Promise<SaleItemRow[]> {
  return exec
    .select()
    .from(saleItems)
    .where(and(eq(saleItems.tenantId, tenantId), eq(saleItems.saleId, saleId)))
    .orderBy(asc(saleItems.createdAt));
}

/**
 * Void hanya berlaku untuk penjualan berstatus completed. Mengembalikan false
 * bila penjualan sudah dibatalkan sebelumnya atau tidak ditemukan.
 */
export async function markSaleVoided(
  exec: DbExecutor,
  input: {
    tenantId: string;
    saleId: string;
    voidedBy: string;
    voidReason: string;
    voidedAt: Date;
  },
): Promise<boolean> {
  const [result] = await exec
    .update(sales)
    .set({
      status: "voided",
      voidedBy: input.voidedBy,
      voidReason: input.voidReason,
      voidedAt: input.voidedAt,
    })
    .where(
      and(
        eq(sales.tenantId, input.tenantId),
        eq(sales.id, input.saleId),
        eq(sales.status, "completed"),
      ),
    );

  return result.affectedRows > 0;
}

export interface SaleListRow extends SaleRow {
  cashierName: string;
}

export interface SaleDetailHeaderRow extends SaleRow {
  outletName: string;
  cashierName: string;
  voidedByName: string | null;
}

export interface ListSalesQuery {
  tenantId: string;
  outletId: string;
  status?: SaleStatus;
  soldAtFrom?: Date;
  soldAtToExclusive?: Date;
  soldAtToInclusive?: Date;
  limit: number;
}

export async function listSalesWithCashier(
  exec: DbExecutor,
  query: ListSalesQuery,
): Promise<SaleListRow[]> {
  const conditions: SQL<unknown>[] = [
    eq(sales.tenantId, query.tenantId),
    eq(sales.outletId, query.outletId),
  ];

  if (query.status) {
    conditions.push(eq(sales.status, query.status));
  }
  if (query.soldAtFrom) {
    conditions.push(gte(sales.soldAt, query.soldAtFrom));
  }
  if (query.soldAtToExclusive) {
    conditions.push(lt(sales.soldAt, query.soldAtToExclusive));
  }
  if (query.soldAtToInclusive) {
    conditions.push(lte(sales.soldAt, query.soldAtToInclusive));
  }

  return exec
    .select({
      id: sales.id,
      tenantId: sales.tenantId,
      outletId: sales.outletId,
      shiftId: sales.shiftId,
      cashierId: sales.cashierId,
      idempotencyKey: sales.idempotencyKey,
      receiptNumber: sales.receiptNumber,
      subtotal: sales.subtotal,
      total: sales.total,
      clientTotal: sales.clientTotal,
      hasPriceDiscrepancy: sales.hasPriceDiscrepancy,
      status: sales.status,
      voidReason: sales.voidReason,
      voidedBy: sales.voidedBy,
      voidedAt: sales.voidedAt,
      soldAt: sales.soldAt,
      createdAt: sales.createdAt,
      cashierName: users.name,
    })
    .from(sales)
    .innerJoin(
      users,
      and(eq(users.id, sales.cashierId), eq(users.tenantId, sales.tenantId)),
    )
    .where(and(...conditions))
    .orderBy(desc(sales.soldAt), desc(sales.id))
    .limit(query.limit);
}

export async function findSaleDetailHeader(
  exec: DbExecutor,
  tenantId: string,
  saleId: string,
): Promise<SaleDetailHeaderRow | null> {
  const cashier = alias(users, "cashier");
  const voidedByUser = alias(users, "voided_by_user");

  const [row] = await exec
    .select({
      id: sales.id,
      tenantId: sales.tenantId,
      outletId: sales.outletId,
      shiftId: sales.shiftId,
      cashierId: sales.cashierId,
      idempotencyKey: sales.idempotencyKey,
      receiptNumber: sales.receiptNumber,
      subtotal: sales.subtotal,
      total: sales.total,
      clientTotal: sales.clientTotal,
      hasPriceDiscrepancy: sales.hasPriceDiscrepancy,
      status: sales.status,
      voidReason: sales.voidReason,
      voidedBy: sales.voidedBy,
      voidedAt: sales.voidedAt,
      soldAt: sales.soldAt,
      createdAt: sales.createdAt,
      outletName: outlets.name,
      cashierName: cashier.name,
      voidedByName: voidedByUser.name,
    })
    .from(sales)
    .innerJoin(
      outlets,
      and(eq(outlets.id, sales.outletId), eq(outlets.tenantId, sales.tenantId)),
    )
    .innerJoin(
      cashier,
      and(eq(cashier.id, sales.cashierId), eq(cashier.tenantId, sales.tenantId)),
    )
    .leftJoin(
      voidedByUser,
      and(
        eq(voidedByUser.id, sales.voidedBy),
        eq(voidedByUser.tenantId, sales.tenantId),
      ),
    )
    .where(and(eq(sales.tenantId, tenantId), eq(sales.id, saleId)))
    .limit(1);

  return row ?? null;
}

export async function countCompletedSalesByCashier(
  exec: DbExecutor,
  tenantId: string,
  cashierId: string,
): Promise<number> {
  const [row] = await exec
    .select({ total: count() })
    .from(sales)
    .where(
      and(
        eq(sales.tenantId, tenantId),
        eq(sales.cashierId, cashierId),
        eq(sales.status, "completed"),
      ),
    );

  return Number(row?.total ?? 0);
}
