import type { UserRole } from "@/db/schema.mysql";

export const PERMISSIONS = [
  "dashboard:view",
  "pos:operate",
  "shift:manage",
  "items:view",
  "items:manage",
  "stock:manage",
  "payment_methods:manage",
  "sales:read",
  "reports:view",
  "sales:void",
  "users:view",
  "users:manage",
  "settings:read",
  "settings:manage",
  "audit:view",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<UserRole, ReadonlySet<Permission>> = {
  owner: new Set<Permission>(PERMISSIONS),
  manager: new Set<Permission>([
    "dashboard:view",
    "pos:operate",
    "shift:manage",
    "items:view",
    "items:manage",
    "stock:manage",
    "payment_methods:manage",
    "sales:read",
    "reports:view",
    "sales:void",
    "settings:read",
  ]),
  cashier: new Set<Permission>([
    "dashboard:view",
    "pos:operate",
    "shift:manage",
    "items:view",
    "sales:read",
    "settings:read",
  ]),
};

export const ROLE_LABELS: Record<UserRole, string> = {
  owner: "Pemilik",
  manager: "Manajer",
  cashier: "Kasir",
};

export function canAccess(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}