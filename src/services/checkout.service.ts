import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import { analyticsEvents } from "@/db/schema.mysql";
import type { PaymentMethodType, SaleStatus } from "@/db/schema.mysql";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import { businessDateKey, formatReceiptNumber } from "@/lib/datetime";
import { isMysqlDuplicateEntryError } from "@/lib/db/errors";
import {
  calculateSaleTotals,
  isWholeQuantity,
  multiplyMoney,
  negateQuantityDecimal,
  quantityToMillis,
  subtractQuantityDecimal,
} from "@/lib/money";
import type { CreateSaleParsedInput } from "@/lib/validators/sale";
import {
  findCheckoutItemsForUpdate,
  type CheckoutItemRow,
} from "@/repositories/item.repository";
import {
  insertPayment,
  listPaymentsBySale,
} from "@/repositories/payment.repository";
import { findPaymentMethodById } from "@/repositories/payment-method.repository";
import { nextSaleNumber } from "@/repositories/sale-counter.repository";
import {
  countCompletedSalesByCashier,
  findSaleById,
  findSaleByIdempotencyKey,
  insertSale,
  insertSaleItems,
  listSaleItems,
} from "@/repositories/sale.repository";
import {
  findOpenShiftByOutlet,
  findOpenShiftByOutletForUpdate,
} from "@/repositories/shift.repository";
import {
  decrementStockIfAvailable,
  getStockLevelForUpdate,
  insertStockLedger,
} from "@/repositories/stock.repository";
import { findTenantBusinessSettings } from "@/repositories/tenant.repository";
import type { DbExecutor } from "@/repositories/types";
import { getActorName } from "./actor";
import { recordAnalyticsEvent } from "./analytics.service";
import { recordAuditLog } from "./audit.service";
import { resolveOutlet } from "./outlet-context";
import { settlePayment } from "./payment-strategy";
import type { TenantContext } from "./tenant-context";

export interface CheckoutSaleItemDto {
  itemId: string | null;
  name: string;
  unitName: string;
  unitAllowDecimal: boolean;
  unitPrice: number;
  quantity: string;
  subtotal: number;
}

export interface CheckoutSaleDto {
  id: string;
  receiptNumber: string;
  status: SaleStatus;
  outletId: string;
  shiftId: string | null;
  subtotal: number;
  total: number;
  clientTotal: number;
  hasPriceDiscrepancy: boolean;
  cashReceived: number | null;
  changeAmount: number | null;
  referenceNumber: string | null;
  paymentMethod: {
    name: string;
    type: PaymentMethodType;
  } | null;
  soldAt: Date;
  items: CheckoutSaleItemDto[];
}

interface CheckoutLine {
  item: CheckoutItemRow;
  quantity: string;
  subtotal: number;
}

async function loadSaleResult(
  exec: DbExecutor,
  tenantId: string,
  saleId: string,
): Promise<CheckoutSaleDto> {
  const sale = await findSaleById(exec, tenantId, saleId);
  if (!sale) {
    throw new NotFoundError("Transaksi tidak ditemukan.");
  }

  const [items, payments] = await Promise.all([
    listSaleItems(exec, tenantId, saleId),
    listPaymentsBySale(exec, tenantId, saleId),
  ]);

  const payment = payments[0];

  return {
    id: sale.id,
    receiptNumber: sale.receiptNumber,
    status: sale.status,
    outletId: sale.outletId,
    shiftId: sale.shiftId,
    subtotal: sale.subtotal,
    total: sale.total,
    clientTotal: sale.clientTotal,
    hasPriceDiscrepancy: sale.hasPriceDiscrepancy,
    cashReceived: payment?.cashReceived ?? null,
    changeAmount: payment?.changeAmount ?? null,
    referenceNumber: payment?.referenceNumber ?? null,
    paymentMethod: payment
      ? { name: payment.methodNameSnapshot, type: payment.methodType }
      : null,
    soldAt: sale.soldAt,
    items: items.map((item) => ({
      itemId: item.itemId,
      name: item.itemNameSnapshot,
      unitName: item.unitNameSnapshot,
      unitAllowDecimal: item.unitAllowDecimalSnapshot,
      unitPrice: item.priceSnapshot,
      quantity: item.quantity,
      subtotal: item.subtotal,
    })),
  };
}

/**
 * Checkout pembayaran tunai. Semua langkah berjalan dalam satu transaksi:
 * nomor struk, penjualan, stok, ledger, pembayaran, audit, dan analytics.
 */
export async function createSale(
  ctx: TenantContext,
  input: CreateSaleParsedInput,
): Promise<CheckoutSaleDto> {
  if (!canAccess(ctx.role, "pos:operate")) {
    throw new ForbiddenError("Anda tidak memiliki izin membuat transaksi.");
  }

  const outletId = await resolveOutlet(ctx, input.outletId);

  const existing = await findSaleByIdempotencyKey(
    db,
    ctx.tenantId,
    input.idempotencyKey,
  );
  if (existing) {
    return loadSaleResult(db, ctx.tenantId, existing.id);
  }

  const tenant = await findTenantBusinessSettings(db, ctx.tenantId);
  if (!tenant) {
    throw new NotFoundError("Pengaturan usaha tidak ditemukan.");
  }

  if (tenant.moduleShift) {
    const openShift = await findOpenShiftByOutlet(db, ctx.tenantId, outletId);
    if (!openShift) {
      throw new ConflictError(
        "Buka kasir terlebih dahulu sebelum membuat transaksi.",
      );
    }
  }

  const paymentMethod = await findPaymentMethodById(
    db,
    ctx.tenantId,
    input.payment.methodId,
  );
  if (!paymentMethod || !paymentMethod.isActive) {
    throw new ValidationError(
      "Metode pembayaran tidak ditemukan atau tidak aktif.",
    );
  }

  const actorName = await getActorName(ctx);

  try {
    return await db.transaction(async (tx) => {
      const duplicate = await findSaleByIdempotencyKey(
        tx,
        ctx.tenantId,
        input.idempotencyKey,
      );
      if (duplicate) {
        return loadSaleResult(tx, ctx.tenantId, duplicate.id);
      }

      // Kunci baris shift terbuka agar closeShift paralel tidak bisa menutupnya sebelum checkout selesai.
      const shift = await findOpenShiftByOutletForUpdate(
        tx,
        ctx.tenantId,
        outletId,
      );
      if (tenant.moduleShift && !shift) {
        throw new ConflictError(
          "Buka kasir terlebih dahulu sebelum membuat transaksi.",
        );
      }

      const itemIds = Array.from(
        new Set(input.items.map((line) => line.itemId)),
      ).sort();
      const itemRows = await findCheckoutItemsForUpdate(
        tx,
        ctx.tenantId,
        itemIds,
      );

      if (itemRows.length !== itemIds.length) {
        throw new NotFoundError("Sebagian item tidak ditemukan.");
      }

      const itemById = new Map(itemRows.map((item) => [item.id, item]));

      const lines: CheckoutLine[] = input.items.map((line, index) => {
        const item = itemById.get(line.itemId);
        if (!item) {
          throw new NotFoundError("Sebagian item tidak ditemukan.");
        }
        if (!item.isActive) {
          throw new ValidationError(`Item ${item.name} sudah tidak aktif.`);
        }
        if (!item.unitAllowDecimal && !isWholeQuantity(line.quantity)) {
          throw new ValidationError(
            `Item ${item.name} tidak boleh menggunakan kuantitas desimal.`,
            {
              [`items.${index}.quantity`]: [
                "Kuantitas harus bilangan bulat untuk item ini",
              ],
            },
          );
        }

        return {
          item,
          quantity: line.quantity,
          subtotal: multiplyMoney(item.price, line.quantity),
        };
      });

      const totals = calculateSaleTotals(
        lines.map((line) => ({
          unitPrice: line.item.price,
          quantity: line.quantity,
        })),
      );

      const settlement = settlePayment(
        totals.total,
        {
          name: paymentMethod.name,
          type: paymentMethod.type,
          requiresReference: paymentMethod.requiresReference,
        },
        input.payment,
      );

      const soldAt = new Date();
      const dateKey = businessDateKey(soldAt, tenant.timezone);
      const sequence = await nextSaleNumber(
        tx,
        ctx.tenantId,
        outletId,
        dateKey,
      );
      const receiptNumber = formatReceiptNumber(dateKey, sequence);
      const saleId = uuidv7();
      const hasPriceDiscrepancy = input.clientTotal !== totals.total;

      await insertSale(tx, {
        id: saleId,
        tenantId: ctx.tenantId,
        outletId,
        shiftId: shift?.id ?? null,
        cashierId: ctx.userId,
        idempotencyKey: input.idempotencyKey,
        receiptNumber,
        subtotal: totals.subtotal,
        total: totals.total,
        clientTotal: input.clientTotal,
        hasPriceDiscrepancy,
        soldAt,
      });

      if (ctx.role === "cashier") {
        const cashierSaleCount = await countCompletedSalesByCashier(
          tx,
          ctx.tenantId,
          ctx.userId,
        );
        if (cashierSaleCount === 1) {
          await recordAnalyticsEvent(tx, {
            tenantId: ctx.tenantId,
            eventName: "first_transaction_by_new_cashier",
            properties: { outletId },
          });
        }
      }

      const stockKey = (itemId: string) => ({
        tenantId: ctx.tenantId,
        outletId,
        itemId,
      });

      const sortedLines = [...lines].sort((left, right) =>
        left.item.id.localeCompare(right.item.id),
      );

      for (const line of sortedLines) {
        if (!tenant.moduleStock || !line.item.trackStock) continue;

        const key = stockKey(line.item.id);
        const stock = await getStockLevelForUpdate(tx, key);
        if (!stock) {
          throw new ConflictError(
            `Stok ${line.item.name} belum tersedia di outlet ini.`,
          );
        }

        const beforeMillis = quantityToMillis(stock.quantity);
        const lineMillis = quantityToMillis(line.quantity);
        if (beforeMillis < lineMillis) {
          throw new ConflictError(`Stok ${line.item.name} tidak cukup.`);
        }

        const decremented = await decrementStockIfAvailable(
          tx,
          key,
          line.quantity,
        );
        if (!decremented) {
          throw new ConflictError(`Stok ${line.item.name} tidak cukup.`);
        }

        await insertStockLedger(tx, {
          id: uuidv7(),
          ...key,
          type: "sale",
          quantityDelta: negateQuantityDecimal(line.quantity),
          quantityAfter: subtractQuantityDecimal(stock.quantity, line.quantity),
          referenceType: "sale",
          referenceId: saleId,
          createdBy: ctx.userId,
        });
      }

      await insertSaleItems(
        tx,
        ctx.tenantId,
        saleId,
        lines.map((line) => ({
          id: uuidv7(),
          itemId: line.item.id,
          itemNameSnapshot: line.item.name,
          unitNameSnapshot: line.item.unitName,
          unitAllowDecimalSnapshot: line.item.unitAllowDecimal,
          priceSnapshot: line.item.price,
          quantity: line.quantity,
          subtotal: line.subtotal,
        })),
      );

      await insertPayment(tx, {
        id: uuidv7(),
        tenantId: ctx.tenantId,
        saleId,
        paymentMethodId: paymentMethod.id,
        methodNameSnapshot: paymentMethod.name,
        methodType: paymentMethod.type,
        amount: settlement.amount,
        cashReceived: settlement.cashReceived,
        changeAmount: settlement.changeAmount,
        referenceNumber: settlement.referenceNumber,
      });

      await recordAuditLog(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        actorNameSnapshot: actorName,
        action: "sale.created",
        entityType: "sale",
        entityId: saleId,
        afterValue: {
          receiptNumber,
          total: totals.total,
          itemCount: lines.length,
          paymentMethod: paymentMethod.name,
          cashReceived: settlement.cashReceived,
          changeAmount: settlement.changeAmount,
          referenceNumber: settlement.referenceNumber,
        },
      });

      await tx.insert(analyticsEvents).values({
        id: uuidv7(),
        tenantId: ctx.tenantId,
        eventName: "sale_completed",
        properties: {
          total: totals.total,
          itemCount: lines.length,
          paymentMethodType: paymentMethod.type,
        },
      });

      return loadSaleResult(tx, ctx.tenantId, saleId);
    });
  } catch (error) {
    if (isMysqlDuplicateEntryError(error)) {
      const racedSale = await findSaleByIdempotencyKey(
        db,
        ctx.tenantId,
        input.idempotencyKey,
      );
      if (racedSale) {
        return loadSaleResult(db, ctx.tenantId, racedSale.id);
      }
    }
    throw error;
  }
}
