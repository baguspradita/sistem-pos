import type { UserRole } from "@/db/schema.mysql";
import { ForbiddenError } from "@/lib/auth/errors";

export interface TenantContext {
  tenantId: string;
  userId: string;
  role: UserRole;
}

export function toTenantContext(session: {
  tenantId: string;
  userId: string;
  role: UserRole;
}): TenantContext {
  return {
    tenantId: session.tenantId,
    userId: session.userId,
    role: session.role,
  };
}

export function assertSameTenant(
  resourceTenantId: string,
  ctx: TenantContext,
): void {
  if (!resourceTenantId || resourceTenantId !== ctx.tenantId) {
    throw new ForbiddenError(
      "Akses ditolak: resource bukan milik usaha Anda.",
    );
  }
}