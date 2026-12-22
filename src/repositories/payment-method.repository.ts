import { and, asc, eq, ne, sql, type SQL } from "drizzle-orm";
import { paymentMethods } from "@/db/schema.mysql";
import type { PaymentMethodType } from "@/db/schema.mysql";
import type { DbExecutor } from "./types";

export type PaymentMethodRow = typeof paymentMethods.$inferSelect;

export interface InsertPaymentMethodInput {
  id: string;
  tenantId: string;
  name: string;
  type: PaymentMethodType;
  isActive: boolean;
  requiresReference: boolean;
  sortOrder: number;
}

export async function listPaymentMethods(
  exec: DbExecutor,
  tenantId: string,
  includeInactive = false,
): Promise<PaymentMethodRow[]> {
  const conditions: SQL<unknown>[] = [eq(paymentMethods.tenantId, tenantId)];
  if (!includeInactive) {
    conditions.push(eq(paymentMethods.isActive, true));
  }

  return exec
    .select()
    .from(paymentMethods)
    .where(and(...conditions))
    .orderBy(asc(paymentMethods.sortOrder), asc(paymentMethods.name));
}

export async function listActivePaymentMethods(
  exec: DbExecutor,
  tenantId: string,
): Promise<PaymentMethodRow[]> {
  return listPaymentMethods(exec, tenantId, false);
}

export async function findPaymentMethodById(
  exec: DbExecutor,
  tenantId: string,
  paymentMethodId: string,
): Promise<PaymentMethodRow | null> {
  const [row] = await exec
    .select()
    .from(paymentMethods)
    .where(
      and(
        eq(paymentMethods.tenantId, tenantId),
        eq(paymentMethods.id, paymentMethodId),
      ),
    )
    .limit(1);

  return row ?? null;
}

export async function listPaymentMethodsForUpdate(
  exec: DbExecutor,
  tenantId: string,
): Promise<PaymentMethodRow[]> {
  return exec
    .select()
    .from(paymentMethods)
    .where(eq(paymentMethods.tenantId, tenantId))
    .orderBy(asc(paymentMethods.id))
    .for("update");
}

export async function findPaymentMethodByNameInsensitive(
  exec: DbExecutor,
  tenantId: string,
  name: string,
  excludeId?: string,
): Promise<PaymentMethodRow | null> {
  const conditions: SQL<unknown>[] = [
    eq(paymentMethods.tenantId, tenantId),
    sql`LOWER(${paymentMethods.name}) = ${name.toLowerCase()}`,
  ];
  if (excludeId) {
    conditions.push(ne(paymentMethods.id, excludeId));
  }

  const [row] = await exec
    .select()
    .from(paymentMethods)
    .where(and(...conditions))
    .limit(1);

  return row ?? null;
}

export async function insertPaymentMethod(
  exec: DbExecutor,
  input: InsertPaymentMethodInput,
): Promise<void> {
  await exec.insert(paymentMethods).values({
    id: input.id,
    tenantId: input.tenantId,
    name: input.name,
    type: input.type,
    isActive: input.isActive,
    requiresReference: input.requiresReference,
    sortOrder: input.sortOrder,
  });
}

export async function updatePaymentMethodById(
  exec: DbExecutor,
  tenantId: string,
  paymentMethodId: string,
  patch: {
    name?: string;
    requiresReference?: boolean;
    isActive?: boolean;
    sortOrder?: number;
  },
): Promise<void> {
  await exec
    .update(paymentMethods)
    .set(patch)
    .where(
      and(
        eq(paymentMethods.tenantId, tenantId),
        eq(paymentMethods.id, paymentMethodId),
      ),
    );
}
