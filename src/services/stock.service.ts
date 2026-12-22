import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import type { StockLedgerType, StockReferenceType } from "@/db/schema.mysql";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import {
  absQuantityDecimal,
  computeStockAfterDelta,
  isSignedWholeQuantity,
  signedQuantityToMillis,
} from "@/lib/money";
import type { AdjustStockParsedInput } from "@/lib/validators/stock";
import { findCheckoutItemsForUpdate } from "@/repositories/item.repository";
import {
  decrementStockIfAvailable,
  getStockLevelForUpdate,
  incrementStock,
  insertStockLedger,
  insertStockLevel,
  listRecentStockLedgerForOutlet,
  listStockLevelItemsForOutlet,
} from "@/repositories/stock.repository";
import { getActorName } from "./actor";
import { recordAuditLog } from "./audit.service";
import { resolveOutlet } from "./outlet-context";
import type { TenantContext } from "./tenant-context";

export interface StockItemLevelDto {
  itemId: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  categoryName: string | null;
  unitId: string;
  unitName: string;
  unitSymbol: string;
  unitAllowDecimal: boolean;
  quantity: string;
  updatedAt: Date | null;
}

export interface StockLedgerEntryDto {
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

export interface StockOverviewDto {
  outletId: string;
  items: StockItemLevelDto[];
  ledger: StockLedgerEntryDto[];
}

export interface StockAdjustmentResultDto {
  outletId: string;
  itemId: string;
  itemName: string;
  unitSymbol: string;
  type: "purchase_in" | "adjustment";
  quantityBefore: string;
  quantityDelta: string;
  quantityAfter: string;
  reason: string;
  ledgerId: string;
  createdAt: Date;
}

const DEFAULT_LEDGER_LIMIT = 50;

export async function listStockOverview(
  ctx: TenantContext,
  options: { outletId?: string; search?: string } = {},
): Promise<StockOverviewDto> {
  if (!canAccess(ctx.role, "items:view") && !canAccess(ctx.role, "stock:manage")) {
    throw new ForbiddenError("Anda tidak memiliki izin melihat data stok.");
  }

  const outletId = await resolveOutlet(ctx, options.outletId);

  const [itemRows, ledgerRows] = await Promise.all([
    listStockLevelItemsForOutlet(db, {
      tenantId: ctx.tenantId,
      outletId,
      search: options.search,
    }),
    listRecentStockLedgerForOutlet(
      db,
      ctx.tenantId,
      outletId,
      DEFAULT_LEDGER_LIMIT,
    ),
  ]);

  return {
    outletId,
    items: itemRows.map((row) => ({
      itemId: row.itemId,
      name: row.name,
      sku: row.sku,
      barcode: row.barcode,
      categoryName: row.categoryName ?? null,
      unitId: row.unitId,
      unitName: row.unitName,
      unitSymbol: row.unitSymbol,
      unitAllowDecimal: row.unitAllowDecimal,
      quantity: row.quantity ?? "0.000",
      updatedAt: row.updatedAt ?? null,
    })),
    ledger: ledgerRows.map((row) => ({
      id: row.id,
      itemId: row.itemId,
      itemName: row.itemName,
      unitSymbol: row.unitSymbol,
      unitAllowDecimal: row.unitAllowDecimal,
      type: row.type,
      quantityDelta: row.quantityDelta,
      quantityAfter: row.quantityAfter,
      reason: row.reason ?? null,
      referenceType: row.referenceType,
      referenceId: row.referenceId ?? null,
      createdBy: row.createdBy ?? null,
      actorName: row.actorName ?? null,
      createdAt: row.createdAt,
    })),
  };
}

/**
 * Mencatat barang masuk (purchase_in) atau penyesuaian manual (adjustment)
 * secara atomik dengan mengunci item dan level stok outlet.
 */
export async function adjustStock(
  ctx: TenantContext,
  input: AdjustStockParsedInput,
): Promise<StockAdjustmentResultDto> {
  if (!canAccess(ctx.role, "stock:manage")) {
    throw new ForbiddenError(
      "Anda tidak memiliki izin untuk mengelola penyesuaian stok.",
    );
  }

  let requestedDeltaMillis: number;
  try {
    requestedDeltaMillis = signedQuantityToMillis(input.quantityDelta);
  } catch (error) {
    throw new ValidationError(
      error instanceof RangeError
        ? error.message
        : "Jumlah mutasi stok tidak valid.",
      { quantityDelta: ["Format jumlah mutasi stok tidak valid"] },
    );
  }

  if (input.type === "purchase_in" && requestedDeltaMillis <= 0) {
    throw new ValidationError("Jumlah barang masuk harus lebih dari 0.", {
      quantityDelta: ["Jumlah barang masuk harus lebih dari 0"],
    });
  }

  if (input.type === "adjustment" && requestedDeltaMillis === 0) {
    throw new ValidationError("Selisih penyesuaian stok tidak boleh nol.", {
      quantityDelta: ["Selisih penyesuaian stok tidak boleh nol"],
    });
  }

  const outletId = await resolveOutlet(ctx, input.outletId);
  const actorName = await getActorName(ctx);
  const createdAt = new Date();

  return db.transaction(async (tx) => {
    const [item] = await findCheckoutItemsForUpdate(tx, ctx.tenantId, [
      input.itemId,
    ]);
    if (!item) {
      throw new NotFoundError("Item tidak ditemukan.");
    }

    if (item.type !== "barang" || !item.trackStock) {
      throw new ValidationError(
        `Item ${item.name} bukan barang dengan pelacakan stok aktif.`,
        {
          itemId: ["Hanya item bertipe barang dengan lacak stok aktif yang dapat disesuaikan"],
        },
      );
    }

    if (!item.unitAllowDecimal && !isSignedWholeQuantity(input.quantityDelta)) {
      throw new ValidationError(
        `Item ${item.name} tidak boleh menggunakan kuantitas desimal.`,
        {
          quantityDelta: ["Kuantitas harus bilangan bulat untuk item ini"],
        },
      );
    }

    const key = {
      tenantId: ctx.tenantId,
      outletId,
      itemId: item.id,
    };

    const existingStock = await getStockLevelForUpdate(tx, key);
    const quantityBefore = existingStock?.quantity ?? "0.000";

    let computed: ReturnType<typeof computeStockAfterDelta>;
    try {
      computed = computeStockAfterDelta(quantityBefore, input.quantityDelta);
    } catch (error) {
      throw new ValidationError(
        error instanceof RangeError
          ? error.message
          : "Jumlah stok melebihi batas yang didukung.",
        { quantityDelta: ["Jumlah mutasi melebihi batas yang didukung"] },
      );
    }

    if (computed.afterMillis < 0 || computed.quantityAfter === null) {
      throw new ConflictError(
        `Stok ${item.name} tidak boleh menjadi negatif (tersedia ${quantityBefore} ${item.unitSymbol}).`,
      );
    }

    let stockLevelId: string;
    if (!existingStock) {
      stockLevelId = uuidv7();
      await insertStockLevel(tx, {
        id: stockLevelId,
        ...key,
        quantity: computed.quantityAfter,
      });
    } else if (computed.deltaMillis > 0) {
      const incremented = await incrementStock(
        tx,
        key,
        absQuantityDecimal(computed.deltaDecimal),
      );
      if (!incremented) {
        throw new ConflictError(`Gagal memperbarui stok ${item.name}.`);
      }
      stockLevelId = existingStock.id;
    } else {
      const decremented = await decrementStockIfAvailable(
        tx,
        key,
        absQuantityDecimal(computed.deltaDecimal),
      );
      if (!decremented) {
        throw new ConflictError(`Stok ${item.name} tidak mencukupi.`);
      }
      stockLevelId = existingStock.id;
    }

    const ledgerId = uuidv7();
    await insertStockLedger(tx, {
      id: ledgerId,
      ...key,
      type: input.type,
      quantityDelta: computed.deltaDecimal,
      quantityAfter: computed.quantityAfter,
      reason: input.reason,
      referenceType: "manual",
      referenceId: null,
      createdBy: ctx.userId,
    });

    await recordAuditLog(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorNameSnapshot: actorName,
      action: "stock.adjusted",
      entityType: "stock_level",
      entityId: stockLevelId,
      beforeValue: {
        outletId,
        itemId: item.id,
        itemName: item.name,
        quantity: quantityBefore,
      },
      afterValue: {
        outletId,
        itemId: item.id,
        itemName: item.name,
        type: input.type,
        quantityDelta: computed.deltaDecimal,
        quantityAfter: computed.quantityAfter,
        reason: input.reason,
      },
    });

    return {
      outletId,
      itemId: item.id,
      itemName: item.name,
      unitSymbol: item.unitSymbol,
      type: input.type,
      quantityBefore,
      quantityDelta: computed.deltaDecimal,
      quantityAfter: computed.quantityAfter,
      reason: input.reason,
      ledgerId,
      createdAt,
    };
  });
}