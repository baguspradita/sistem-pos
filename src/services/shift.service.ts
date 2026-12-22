import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import type { ShiftStatus } from "@/db/schema.mysql";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import { addMoney, subtractMoney } from "@/lib/money";
import type {
  CloseShiftParsedInput,
  OpenShiftParsedInput,
} from "@/lib/validators/shift";
import { lockOutletForUpdate } from "@/repositories/outlet.repository";
import { sumCompletedCashPaymentsForShift } from "@/repositories/payment.repository";
import {
  closeShift as closeShiftRecord,
  findOpenShiftByOutlet,
  findOpenShiftByOutletForUpdate,
  insertShift,
} from "@/repositories/shift.repository";
import { getActorName } from "./actor";
import { recordAnalyticsEvent } from "./analytics.service";
import { recordAuditLog } from "./audit.service";
import { resolveOutlet } from "./outlet-context";
import type { TenantContext } from "./tenant-context";

export interface ShiftDto {
  id: string;
  outletId: string;
  cashierId: string;
  status: ShiftStatus;
  openingCash: number;
  cashSales: number | null;
  expectedCash: number | null;
  actualCash: number | null;
  cashDifference: number | null;
  closingNote: string | null;
  openedAt: Date;
  closedAt: Date | null;
}

function assertShiftPermission(ctx: TenantContext): void {
  if (!canAccess(ctx.role, "shift:manage")) {
    throw new ForbiddenError("Anda tidak memiliki izin mengelola shift kasir.");
  }
}

export async function getCurrentShift(
  ctx: TenantContext,
  requestedOutletId?: string,
): Promise<{ outletId: string; shift: ShiftDto | null }> {
  assertShiftPermission(ctx);

  const outletId = await resolveOutlet(ctx, requestedOutletId);
  const shift = await findOpenShiftByOutlet(db, ctx.tenantId, outletId);

  if (!shift) {
    return { outletId, shift: null };
  }

  const cashSales = await sumCompletedCashPaymentsForShift(
    db,
    ctx.tenantId,
    shift.id,
  );
  const expectedCash = addMoney(shift.openingCash, cashSales);

  return {
    outletId,
    shift: {
      id: shift.id,
      outletId: shift.outletId,
      cashierId: shift.cashierId,
      status: shift.status,
      openingCash: shift.openingCash,
      cashSales,
      expectedCash,
      actualCash: shift.actualCash,
      cashDifference: shift.cashDifference,
      closingNote: shift.closingNote,
      openedAt: shift.openedAt,
      closedAt: shift.closedAt,
    },
  };
}

export async function openShift(
  ctx: TenantContext,
  input: OpenShiftParsedInput,
): Promise<ShiftDto> {
  assertShiftPermission(ctx);

  const outletId = await resolveOutlet(ctx, input.outletId);
  const actorName = await getActorName(ctx);
  const shiftId = uuidv7();
  const openedAt = new Date();

  await db.transaction(async (tx) => {
    // Kunci outlet agar dua request buka shift tidak lolos bersamaan.
    const outletLocked = await lockOutletForUpdate(
      tx,
      ctx.tenantId,
      outletId,
    );
    if (!outletLocked) {
      throw new NotFoundError("Outlet tidak ditemukan atau sudah tidak aktif.");
    }

    const existing = await findOpenShiftByOutlet(tx, ctx.tenantId, outletId);
    if (existing) {
      throw new ConflictError(
        "Masih ada shift terbuka di outlet ini. Tutup shift tersebut terlebih dahulu.",
      );
    }

    await insertShift(tx, {
      id: shiftId,
      tenantId: ctx.tenantId,
      outletId,
      cashierId: ctx.userId,
      openingCash: input.openingCash,
      openedAt,
    });

    await recordAuditLog(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorNameSnapshot: actorName,
      action: "shift.opened",
      entityType: "shift",
      entityId: shiftId,
      afterValue: {
        outletId,
        openingCash: input.openingCash,
      },
    });
  });

  return {
    id: shiftId,
    outletId,
    cashierId: ctx.userId,
    status: "open",
    openingCash: input.openingCash,
    cashSales: null,
    expectedCash: null,
    actualCash: null,
    cashDifference: null,
    closingNote: null,
    openedAt,
    closedAt: null,
  };
}

/**
 * Kas seharusnya = saldo awal + pembayaran tunai pada shift ini. Penjualan
 * non-tunai dan penjualan yang dibatalkan tidak ikut dihitung.
 */
export async function closeShift(
  ctx: TenantContext,
  input: CloseShiftParsedInput,
): Promise<ShiftDto> {
  assertShiftPermission(ctx);

  const outletId = await resolveOutlet(ctx, input.outletId);
  const actorName = await getActorName(ctx);
  const closedAt = new Date();

  return db.transaction(async (tx) => {
    const shift = await findOpenShiftByOutletForUpdate(
      tx,
      ctx.tenantId,
      outletId,
    );
    if (!shift) {
      throw new ConflictError("Tidak ada shift terbuka untuk ditutup.");
    }

    const cashSales = await sumCompletedCashPaymentsForShift(
      tx,
      ctx.tenantId,
      shift.id,
    );
    const expectedCash = addMoney(shift.openingCash, cashSales);
    const cashDifference = subtractMoney(input.actualCash, expectedCash);
    const note = input.note?.trim() ?? "";

    if (cashDifference !== 0 && note.length === 0) {
      throw new ValidationError(
        "Catatan wajib diisi bila kas fisik berbeda dari seharusnya.",
        {
          note: ["Catatan wajib diisi bila ada selisih kas"],
        },
      );
    }

    const closed = await closeShiftRecord(tx, {
      tenantId: ctx.tenantId,
      shiftId: shift.id,
      expectedCash,
      actualCash: input.actualCash,
      cashDifference,
      closingNote: note.length > 0 ? note : null,
      closedAt,
    });

    if (!closed) {
      throw new ConflictError("Shift sudah ditutup.");
    }

    await recordAuditLog(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorNameSnapshot: actorName,
      action: "shift.closed",
      entityType: "shift",
      entityId: shift.id,
      beforeValue: {
        openingCash: shift.openingCash,
      },
      afterValue: {
        cashSales,
        expectedCash,
        actualCash: input.actualCash,
        cashDifference,
        closingNote: note.length > 0 ? note : null,
      },
    });

    const differenceBucket =
      cashDifference === 0 ? "exact" : cashDifference > 0 ? "over" : "short";
    await recordAnalyticsEvent(tx, {
      tenantId: ctx.tenantId,
      eventName: "shift_closed",
      properties: {
        outletId,
        differenceBucket,
      },
    });

    return {
      id: shift.id,
      outletId,
      cashierId: shift.cashierId,
      status: "closed" as const,
      openingCash: shift.openingCash,
      cashSales,
      expectedCash,
      actualCash: input.actualCash,
      cashDifference,
      closingNote: note.length > 0 ? note : null,
      openedAt: shift.openedAt,
      closedAt,
    };
  });
}
