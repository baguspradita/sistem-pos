import { and, asc, desc, eq, like, or, sql, type SQL } from "drizzle-orm";
import {
  categories,
  items,
  stockLedger,
  stockLevels,
  units,
  users,
} from "@/db/schema.mysql";
import type { StockLedgerType, StockReferenceType } from "@/db/schema.mysql";
import type { DbExecutor } from "./types";

export interface StockKey {
  tenantId: string;
  outletId: string;
  itemId: string;
}

export interface InsertStockLedgerInput extends StockKey {
  id: string;
  type: StockLedgerType;
  quantityDelta: string;
  quantityAfter: string;
  reason?: string | null;
  referenceType: StockReferenceType;
  referenceId?: string | null;
  createdBy?: string | null;
}

export type StockLevelRow = typeof stockLevels.$inferSelect;

export async function getStockLevel(
  exec: DbExecutor,
  key: StockKey,
): Promise<StockLevelRow | null> {
  const [row] = await exec
    .select()
    .from(stockLevels)
    .where(
      and(
        eq(stockLevels.tenantId, key.tenantId),
        eq(stockLevels.outletId, key.outletId),
        eq(stockLevels.itemId, key.itemId),
      ),
    )
    .limit(1);

  return row ?? null;
}

export async function getStockLevelForUpdate(
  exec: DbExecutor,
  key: StockKey,
): Promise<StockLevelRow | null> {
  const [row] = await exec
    .select()
    .from(stockLevels)
    .where(
      and(
        eq(stockLevels.tenantId, key.tenantId),
        eq(stockLevels.outletId, key.outletId),
        eq(stockLevels.itemId, key.itemId),
      ),
    )
    .limit(1)
    .for("update");

  return row ?? null;
}

/**
 * Pengurangan stok bersyarat. Mengembalikan false bila stok tidak mencukupi,
 * dan dalam kondisi itu tidak ada baris yang berubah.
 */
export async function decrementStockIfAvailable(
  exec: DbExecutor,
  key: StockKey,
  quantity: string,
): Promise<boolean> {
  const [result] = await exec
    .update(stockLevels)
    .set({
      quantity: sql`${stockLevels.quantity} - ${quantity}`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(stockLevels.tenantId, key.tenantId),
        eq(stockLevels.outletId, key.outletId),
        eq(stockLevels.itemId, key.itemId),
        sql`${stockLevels.quantity} >= ${quantity}`,
      ),
    );

  return result.affectedRows > 0;
}

export async function incrementStock(
  exec: DbExecutor,
  key: StockKey,
  quantity: string,
): Promise<boolean> {
  const [result] = await exec
    .update(stockLevels)
    .set({
      quantity: sql`${stockLevels.quantity} + ${quantity}`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(stockLevels.tenantId, key.tenantId),
        eq(stockLevels.outletId, key.outletId),
        eq(stockLevels.itemId, key.itemId),
      ),
    );

  return result.affectedRows > 0;
}

export async function insertStockLedger(
  exec: DbExecutor,
  input: InsertStockLedgerInput,
): Promise<void> {
  await exec.insert(stockLedger).values({
    id: input.id,
    tenantId: input.tenantId,
    outletId: input.outletId,
    itemId: input.itemId,
    type: input.type,
    quantityDelta: input.quantityDelta,
    quantityAfter: input.quantityAfter,
    reason: input.reason ?? null,
    referenceType: input.referenceType,
    referenceId: input.referenceId ?? null,
    createdBy: input.createdBy ?? null,
  });
}

export async function listStockLedgerByReference(
  exec: DbExecutor,
  tenantId: string,
  referenceType: StockReferenceType,
  referenceId: string,
): Promise<(typeof stockLedger.$inferSelect)[]> {
  return exec
    .select()
    .from(stockLedger)
    .where(
      and(
        eq(stockLedger.tenantId, tenantId),
        eq(stockLedger.referenceType, referenceType),
        eq(stockLedger.referenceId, referenceId),
      ),
    );
}

export async function insertStockLevel(
  exec: DbExecutor,
  input: StockKey & { id: string; quantity: string },
): Promise<void> {
  await exec.insert(stockLevels).values({
    id: input.id,
    tenantId: input.tenantId,
    outletId: input.outletId,
    itemId: input.itemId,
    quantity: input.quantity,
  });
}

export interface StockLevelItemRow {
  itemId: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  categoryName: string | null;
  unitId: string;
  unitName: string;
  unitSymbol: string;
  unitAllowDecimal: boolean;
  quantity: string | null;
  updatedAt: Date | null;
}

export interface StockLedgerDetailRow {
  id: string;
  itemId: string;
  itemName: string;
  unitSymbol: string;
  unitAllowDecimal: boolean;
  type: StockLedgerType;
  quantityDelta: string;
  quantityAfter: string;
  reason: string | null;
  referenceType: StockReferenceType;
  referenceId: string | null;
  createdBy: string | null;
  actorName: string | null;
  createdAt: Date;
}

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export async function listStockLevelItemsForOutlet(
  exec: DbExecutor,
  input: { tenantId: string; outletId: string; search?: string },
): Promise<StockLevelItemRow[]> {
  const conditions: SQL<unknown>[] = [
    eq(items.tenantId, input.tenantId),
    eq(items.isActive, true),
    eq(items.type, "barang"),
    eq(items.trackStock, true),
  ];

  const trimmedSearch = input.search?.trim();
  if (trimmedSearch) {
    const pattern = `%${escapeLikePattern(trimmedSearch)}%`;
    conditions.push(
      or(
        like(items.name, pattern),
        like(items.sku, pattern),
        like(items.barcode, pattern),
      )!,
    );
  }

  return exec
    .select({
      itemId: items.id,
      name: items.name,
      sku: items.sku,
      barcode: items.barcode,
      categoryName: categories.name,
      unitId: units.id,
      unitName: units.name,
      unitSymbol: units.symbol,
      unitAllowDecimal: units.allowDecimal,
      quantity: stockLevels.quantity,
      updatedAt: stockLevels.updatedAt,
    })
    .from(items)
    .innerJoin(
      units,
      and(eq(units.id, items.unitId), eq(units.tenantId, items.tenantId)),
    )
    .leftJoin(
      categories,
      and(
        eq(categories.id, items.categoryId),
        eq(categories.tenantId, items.tenantId),
      ),
    )
    .leftJoin(
      stockLevels,
      and(
        eq(stockLevels.tenantId, items.tenantId),
        eq(stockLevels.outletId, input.outletId),
        eq(stockLevels.itemId, items.id),
      ),
    )
    .where(and(...conditions))
    .orderBy(asc(items.name));
}

export async function listRecentStockLedgerForOutlet(
  exec: DbExecutor,
  tenantId: string,
  outletId: string,
  limit = 50,
): Promise<StockLedgerDetailRow[]> {
  return exec
    .select({
      id: stockLedger.id,
      itemId: stockLedger.itemId,
      itemName: items.name,
      unitSymbol: units.symbol,
      unitAllowDecimal: units.allowDecimal,
      type: stockLedger.type,
      quantityDelta: stockLedger.quantityDelta,
      quantityAfter: stockLedger.quantityAfter,
      reason: stockLedger.reason,
      referenceType: stockLedger.referenceType,
      referenceId: stockLedger.referenceId,
      createdBy: stockLedger.createdBy,
      actorName: users.name,
      createdAt: stockLedger.createdAt,
    })
    .from(stockLedger)
    .innerJoin(
      items,
      and(
        eq(items.id, stockLedger.itemId),
        eq(items.tenantId, stockLedger.tenantId),
      ),
    )
    .innerJoin(
      units,
      and(eq(units.id, items.unitId), eq(units.tenantId, items.tenantId)),
    )
    .leftJoin(
      users,
      and(
        eq(users.id, stockLedger.createdBy),
        eq(users.tenantId, stockLedger.tenantId),
      ),
    )
    .where(
      and(
        eq(stockLedger.tenantId, tenantId),
        eq(stockLedger.outletId, outletId),
      ),
    )
    .orderBy(desc(stockLedger.createdAt), desc(stockLedger.id))
    .limit(limit);
}
