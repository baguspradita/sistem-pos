import { and, asc, count, eq } from "drizzle-orm";
import { outlets, tenants, userOutlets } from "@/db/schema.mysql";
import type { TenantPlan } from "@/lib/config/app-mode";
import type { DbExecutor } from "./types";

export interface TenantEntitlementRow {
  id: string;
  plan: TenantPlan;
  maxOutlets: number;
}

export interface OutletDetailRow {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
}

export interface InsertOutletValues {
  id: string;
  tenantId: string;
  name: string;
  address: string | null;
  phone: string | null;
  isActive: boolean;
}

export interface InsertUserOutletValues {
  id: string;
  tenantId: string;
  userId: string;
  outletId: string;
}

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

export async function listActiveOutletDetailsByTenant(
  exec: DbExecutor,
  tenantId: string,
): Promise<OutletDetailRow[]> {
  return exec
    .select({
      id: outlets.id,
      name: outlets.name,
      address: outlets.address,
      phone: outlets.phone,
    })
    .from(outlets)
    .where(and(eq(outlets.tenantId, tenantId), eq(outlets.isActive, true)))
    .orderBy(asc(outlets.createdAt), asc(outlets.name));
}

export async function findTenantEntitlement(
  exec: DbExecutor,
  tenantId: string,
): Promise<TenantEntitlementRow | null> {
  const [row] = await exec
    .select({
      id: tenants.id,
      plan: tenants.plan,
      maxOutlets: tenants.maxOutlets,
    })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  return row ?? null;
}

export async function lockTenantEntitlementForUpdate(
  exec: DbExecutor,
  tenantId: string,
): Promise<TenantEntitlementRow | null> {
  const [row] = await exec
    .select({
      id: tenants.id,
      plan: tenants.plan,
      maxOutlets: tenants.maxOutlets,
    })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1)
    .for("update");

  return row ?? null;
}

export async function countActiveOutletsByTenant(
  exec: DbExecutor,
  tenantId: string,
): Promise<number> {
  const [row] = await exec
    .select({ total: count() })
    .from(outlets)
    .where(and(eq(outlets.tenantId, tenantId), eq(outlets.isActive, true)));

  return Number(row?.total ?? 0);
}

export async function insertOutlet(
  exec: DbExecutor,
  values: InsertOutletValues,
): Promise<void> {
  await exec.insert(outlets).values(values);
}

export async function insertUserOutletLink(
  exec: DbExecutor,
  values: InsertUserOutletValues,
): Promise<void> {
  await exec.insert(userOutlets).values(values);
}

export async function hasAnyTenant(exec: DbExecutor): Promise<boolean> {
  const [row] = await exec.select({ id: tenants.id }).from(tenants).limit(1);
  return Boolean(row);
}
