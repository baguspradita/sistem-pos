import { and, eq, inArray } from "drizzle-orm";
import { items, units } from "@/db/schema.mysql";
import type { ItemType } from "@/db/schema.mysql";
import type { DbExecutor } from "./types";

export interface CheckoutItemRow {
  id: string;
  name: string;
  type: ItemType;
  price: number;
  trackStock: boolean;
  isActive: boolean;
  unitId: string;
  unitName: string;
  unitSymbol: string;
  unitAllowDecimal: boolean;
}

/**
 * Mengunci baris item yang dipakai checkout. Harga dan status diambil dari
 * database pada saat transaksi, bukan dari kiriman klien.
 */
export async function findCheckoutItemsForUpdate(
  exec: DbExecutor,
  tenantId: string,
  itemIds: string[],
): Promise<CheckoutItemRow[]> {
  if (itemIds.length === 0) return [];

  return exec
    .select({
      id: items.id,
      name: items.name,
      type: items.type,
      price: items.price,
      trackStock: items.trackStock,
      isActive: items.isActive,
      unitId: items.unitId,
      unitName: units.name,
      unitSymbol: units.symbol,
      unitAllowDecimal: units.allowDecimal,
    })
    .from(items)
    .innerJoin(
      units,
      and(eq(units.id, items.unitId), eq(units.tenantId, items.tenantId)),
    )
    .where(and(eq(items.tenantId, tenantId), inArray(items.id, itemIds)))
    .for("update");
}
