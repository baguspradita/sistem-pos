import { and, eq, sql } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { saleCounters } from "@/db/schema.mysql";
import type { DbExecutor } from "./types";

/**
 * Mengambil nomor struk berikutnya untuk satu outlet pada satu tanggal bisnis.
 * INSERT ... ON DUPLICATE KEY UPDATE membuat satu statement atomik, sehingga
 * dua checkout paralel mendapat nomor berbeda tanpa saling menimpa.
 */
export async function nextSaleNumber(
  exec: DbExecutor,
  tenantId: string,
  outletId: string,
  dateKey: string,
): Promise<number> {
  await exec
    .insert(saleCounters)
    .values({
      id: uuidv7(),
      tenantId,
      outletId,
      dateKey,
      lastNumber: 1,
    })
    .onDuplicateKeyUpdate({
      set: {
        lastNumber: sql`${saleCounters.lastNumber} + 1`,
        updatedAt: new Date(),
      },
    });

  const [row] = await exec
    .select({ lastNumber: saleCounters.lastNumber })
    .from(saleCounters)
    .where(
      and(
        eq(saleCounters.tenantId, tenantId),
        eq(saleCounters.outletId, outletId),
        eq(saleCounters.dateKey, dateKey),
      ),
    )
    .limit(1);

  if (!row) {
    throw new Error("Nomor struk gagal dibuat");
  }

  return row.lastNumber;
}
