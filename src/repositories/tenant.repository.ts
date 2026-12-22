import { eq } from "drizzle-orm";
import { tenants } from "@/db/schema.mysql";
import type { ReceiptWidth, TenantTimezone } from "@/db/schema.mysql";
import type { DbExecutor } from "./types";

export interface TenantBusinessSettings {
  id: string;
  timezone: TenantTimezone;
  receiptWidth: number;
  moduleStock: boolean;
  moduleShift: boolean;
}

export interface TenantReceiptConfig {
  name: string;
  address: string | null;
  phone: string | null;
  logoUrl: string | null;
  receiptWidth: ReceiptWidth;
  receiptHeader: string | null;
  receiptFooter: string | null;
}

export async function findTenantBusinessSettings(
  exec: DbExecutor,
  tenantId: string,
): Promise<TenantBusinessSettings | null> {
  const [row] = await exec
    .select({
      id: tenants.id,
      timezone: tenants.timezone,
      receiptWidth: tenants.receiptWidth,
      moduleStock: tenants.moduleStock,
      moduleShift: tenants.moduleShift,
    })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  return row ?? null;
}

export async function findTenantReceiptConfig(
  exec: DbExecutor,
  tenantId: string,
): Promise<TenantReceiptConfig | null> {
  const [row] = await exec
    .select({
      name: tenants.name,
      address: tenants.address,
      phone: tenants.phone,
      logoUrl: tenants.logoUrl,
      receiptWidth: tenants.receiptWidth,
      receiptHeader: tenants.receiptHeader,
      receiptFooter: tenants.receiptFooter,
    })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);

  return row ?? null;
}
