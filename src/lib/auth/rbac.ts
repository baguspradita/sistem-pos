import type { UserRole } from "@/db/schema.mysql";
import { AuthError, ForbiddenError } from "./errors";
import { canAccess, ROLE_LABELS, type Permission } from "./permissions";
import { getSession, type AuthenticatedSession } from "./session";

export { AuthError, ForbiddenError, canAccess, ROLE_LABELS, type Permission };

export async function requireAuth(): Promise<AuthenticatedSession> {
  const session = await getSession();
  if (!session) {
    throw new AuthError();
  }
  return session;
}

export async function requireRole(
  allowedRoles: readonly UserRole[],
): Promise<AuthenticatedSession> {
  const session = await requireAuth();
  if (!allowedRoles.includes(session.role)) {
    throw new ForbiddenError();
  }
  return session;
}

export async function requirePermission(
  permission: Permission,
): Promise<AuthenticatedSession> {
  const session = await requireAuth();
  if (!canAccess(session.role, permission)) {
    throw new ForbiddenError();
  }
  return session;
}