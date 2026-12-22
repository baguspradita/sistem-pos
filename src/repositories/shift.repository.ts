import { and, desc, eq } from "drizzle-orm";
import { shifts } from "@/db/schema.mysql";
import type { DbExecutor } from "./types";

export type ShiftRow = typeof shifts.$inferSelect;

export interface InsertShiftInput {
  id: string;
  tenantId: string;
  outletId: string;
  cashierId: string;
  openingCash: number;
  openedAt?: Date;
}

export async function insertShift(
  exec: DbExecutor,
  input: InsertShiftInput,
): Promise<void> {
  await exec.insert(shifts).values({
    id: input.id,
    tenantId: input.tenantId,
    outletId: input.outletId,
    cashierId: input.cashierId,
    openingCash: input.openingCash,
    ...(input.openedAt ? { openedAt: input.openedAt } : {}),
  });
}

export async function findOpenShiftByOutlet(
  exec: DbExecutor,
  tenantId: string,
  outletId: string,
): Promise<ShiftRow | null> {
  const [row] = await exec
    .select()
    .from(shifts)
    .where(
      and(
        eq(shifts.tenantId, tenantId),
        eq(shifts.outletId, outletId),
        eq(shifts.status, "open"),
      ),
    )
    .orderBy(desc(shifts.openedAt))
    .limit(1);

  return row ?? null;
}

export async function findOpenShiftByOutletForUpdate(
  exec: DbExecutor,
  tenantId: string,
  outletId: string,
): Promise<ShiftRow | null> {
  const [row] = await exec
    .select()
    .from(shifts)
    .where(
      and(
        eq(shifts.tenantId, tenantId),
        eq(shifts.outletId, outletId),
        eq(shifts.status, "open"),
      ),
    )
    .orderBy(desc(shifts.openedAt))
    .limit(1)
    .for("update");

  return row ?? null;
}

export async function findShiftById(
  exec: DbExecutor,
  tenantId: string,
  shiftId: string,
): Promise<ShiftRow | null> {
  const [row] = await exec
    .select()
    .from(shifts)
    .where(and(eq(shifts.tenantId, tenantId), eq(shifts.id, shiftId)))
    .limit(1);

  return row ?? null;
}

/**
 * Menutup shift hanya bila statusnya masih open, sehingga dua request tutup
 * yang berjalan bersamaan tidak bisa menimpa hasil perhitungan satu sama lain.
 */
export async function closeShift(
  exec: DbExecutor,
  input: {
    tenantId: string;
    shiftId: string;
    expectedCash: number;
    actualCash: number;
    cashDifference: number;
    closingNote?: string | null;
    closedAt: Date;
  },
): Promise<boolean> {
  const [result] = await exec
    .update(shifts)
    .set({
      status: "closed",
      expectedCash: input.expectedCash,
      actualCash: input.actualCash,
      cashDifference: input.cashDifference,
      closingNote: input.closingNote ?? null,
      closedAt: input.closedAt,
    })
    .where(
      and(
        eq(shifts.tenantId, input.tenantId),
        eq(shifts.id, input.shiftId),
        eq(shifts.status, "open"),
      ),
    );

  return result.affectedRows > 0;
}
