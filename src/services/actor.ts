import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema.mysql";
import type { TenantContext } from "./tenant-context";

export async function getActorName(ctx: TenantContext): Promise<string> {
  const [row] = await db
    .select({ name: users.name })
    .from(users)
    .where(and(eq(users.id, ctx.userId), eq(users.tenantId, ctx.tenantId)))
    .limit(1);

  return row?.name ?? "Kasir";
}
