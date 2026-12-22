import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import {
  absQuantityDecimal,
  addQuantityDecimal,
  quantityToMillis,
} from "@/lib/money";
import type { VoidSaleParsedInput } from "@/lib/validators/sale";
import {
  findSaleByIdForUpdate,
  markSaleVoided,
} from "@/repositories/sale.repository";
import {
  getStockLevelForUpdate,
  incrementStock,
  insertStockLedger,
  listStockLedgerByReference,
} from "@/repositories/stock.repository";
import { getActorName } from "./actor";
import { recordAuditLog } from "./audit.service";
import type { TenantContext } from "./tenant-context";

export interface VoidSaleResultDto {
  id: string;
  receiptNumber: string;
  status: "voided";
  voidReason: string;
  voidedBy: string;
  voidedAt: Date;
  restoredItemsCount: number;
}

/**
 * Membatalkan transaksi penjualan oleh owner/manager. Mengembalikan stok item
 * yang sebelumnya terpotong melalui ledger void_return tanpa mengubah snapshot
 * total shift yang sudah ada.
 */
export async function voidSale(
  ctx: TenantContext,
  saleId: string,
  input: VoidSaleParsedInput,
): Promise<VoidSaleResultDto> {
  if (!canAccess(ctx.role, "sales:void")) {
    throw new ForbiddenError(
      "Anda tidak memiliki izin untuk membatalkan transaksi.",
    );
  }

  const actorName = await getActorName(ctx);
  const voidedAt = new Date();

  return db.transaction(async (tx) => {
    const sale = await findSaleByIdForUpdate(tx, ctx.tenantId, saleId);
    if (!sale) {
      throw new NotFoundError("Transaksi tidak ditemukan.");
    }

    if (sale.status === "voided") {
      throw new ConflictError("Transaksi sudah dibatalkan sebelumnya.");
    }

    const updated = await markSaleVoided(tx, {
      tenantId: ctx.tenantId,
      saleId,
      voidedBy: ctx.userId,
      voidReason: input.reason,
      voidedAt,
    });
    if (!updated) {
      throw new ConflictError("Transaksi sudah dibatalkan sebelumnya.");
    }

    const ledgerEntries = await listStockLedgerByReference(
      tx,
      ctx.tenantId,
      "sale",
      saleId,
    );
    // Urutkan per itemId menaik agar urutan row lock konsisten dengan checkout.
    const deductedEntries = ledgerEntries
      .filter(
        (entry) =>
          entry.type === "sale" && entry.quantityDelta.trim().startsWith("-"),
      )
      .sort((left, right) => left.itemId.localeCompare(right.itemId));

    let restoredItemsCount = 0;

    for (const entry of deductedEntries) {
      const restoredQty = absQuantityDecimal(entry.quantityDelta);
      if (quantityToMillis(restoredQty) === 0) {
        continue;
      }

      const key = {
        tenantId: ctx.tenantId,
        outletId: sale.outletId,
        itemId: entry.itemId,
      };

      const stock = await getStockLevelForUpdate(tx, key);
      if (!stock) {
        throw new ConflictError(
          "Data stok item tidak ditemukan di outlet ini.",
        );
      }

      const incremented = await incrementStock(tx, key, restoredQty);
      if (!incremented) {
        throw new ConflictError("Gagal mengembalikan stok item.");
      }

      const quantityAfter = addQuantityDecimal(stock.quantity, restoredQty);

      await insertStockLedger(tx, {
        id: uuidv7(),
        tenantId: ctx.tenantId,
        outletId: sale.outletId,
        itemId: entry.itemId,
        type: "void_return",
        quantityDelta: restoredQty,
        quantityAfter,
        reason: input.reason,
        referenceType: "void",
        referenceId: saleId,
        createdBy: ctx.userId,
      });

      restoredItemsCount += 1;
    }

    await recordAuditLog(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorNameSnapshot: actorName,
      action: "sale.voided",
      entityType: "sale",
      entityId: saleId,
      beforeValue: {
        status: "completed",
        total: sale.total,
        receiptNumber: sale.receiptNumber,
      },
      afterValue: {
        status: "voided",
        voidReason: input.reason,
      },
    });

    return {
      id: sale.id,
      receiptNumber: sale.receiptNumber,
      status: "voided",
      voidReason: input.reason,
      voidedBy: ctx.userId,
      voidedAt,
      restoredItemsCount,
    };
  });
}
