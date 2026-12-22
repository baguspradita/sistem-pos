import { and, asc, eq } from "drizzle-orm";
import { outlets } from "@/db/schema.mysql";
import type { DbExecutor } from "./types";

/**
 * Mengunci baris outlet di dalam transaksi. Dipakai saat buka shift supaya
 * dua request paralel tidak bisa sama-sama melihat belum ada shift terbuka.
 */
export async function lockOutletForUpdate(
  exec: DbExecutor,
  tenantId: string,
  outletId: string,
): Promise<boolean> {
  const [row] = await exec
    .select({ id: outlets.id })
    .from(outlets)
    .where(
      and(
        eq(outlets.id, outletId),
        eq(outlets.tenantId, tenantId),
        eq(outlets.isActive, true),
      ),
    )
    .limit(1)
    .for("update");

  return Boolean(row);
}

/**
 * Daftar seluruh outlet aktif milik tenant (digunakan sebagai fallback pemilik
 * saat membaca laporan lintas outlet bila user_outlets kosong).
 */
export async function listActiveOutletsByTenant(
  exec: DbExecutor,
  tenantId: string,
): Promise<{ id: string; name: string }[]> {
  return exec
    .select({ id: outlets.id, name: outlets.name })
    .from(outlets)
    .where(and(eq(outlets.tenantId, tenantId), eq(outlets.isActive, true)))
    .orderBy(asc(outlets.createdAt), asc(outlets.name));
}
