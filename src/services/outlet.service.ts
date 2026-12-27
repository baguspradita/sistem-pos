import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import { AppError, ForbiddenError, NotFoundError } from "@/lib/auth/errors";
import type { TenantPlan } from "@/lib/config/app-mode";
import type { CreateOutletInput } from "@/lib/validators/outlet";
import {
  countActiveOutletsByTenant,
  findTenantEntitlement,
  insertOutlet,
  insertUserOutletLink,
  listActiveOutletDetailsByTenant,
  lockTenantEntitlementForUpdate,
  type OutletDetailRow,
} from "@/repositories/outlet.repository";
import { getActorName } from "./actor";
import { recordAuditLog } from "./audit.service";
import { listUserOutlets } from "./outlet-context";
import type { TenantContext } from "./tenant-context";

export interface OutletsWithEntitlementResult {
  outlets: OutletDetailRow[];
  plan: TenantPlan;
  maxOutlets: number;
  activeOutletCount: number;
  canCreateOutlet: boolean;
}

export interface CreateOutletResult {
  outlet: OutletDetailRow;
  plan: TenantPlan;
  maxOutlets: number;
  activeOutletCount: number;
  canCreateOutlet: boolean;
}

export async function listOutletsWithEntitlement(
  ctx: TenantContext,
): Promise<OutletsWithEntitlementResult> {
  const [outletsList, tenant, activeOutletCount] = await Promise.all([
    ctx.role === "owner"
      ? listActiveOutletDetailsByTenant(db, ctx.tenantId)
      : listUserOutlets(ctx),
    findTenantEntitlement(db, ctx.tenantId),
    countActiveOutletsByTenant(db, ctx.tenantId),
  ]);

  if (!tenant) {
    throw new NotFoundError("Data usaha tidak ditemukan.");
  }

  const canCreateOutlet =
    ctx.role === "owner" &&
    tenant.plan === "multi_outlet" &&
    activeOutletCount < tenant.maxOutlets;

  return {
    outlets: outletsList,
    plan: tenant.plan,
    maxOutlets: tenant.maxOutlets,
    activeOutletCount,
    canCreateOutlet,
  };
}

export async function createOutlet(
  ctx: TenantContext,
  input: CreateOutletInput,
): Promise<CreateOutletResult> {
  if (ctx.role !== "owner") {
    throw new ForbiddenError("Hanya pemilik usaha yang dapat menambah cabang.");
  }

  const actorName = await getActorName(ctx);
  const outletId = uuidv7();
  const address = input.address ?? null;
  const phone = input.phone ?? null;

  return db.transaction(async (tx) => {
    const tenant = await lockTenantEntitlementForUpdate(tx, ctx.tenantId);
    if (!tenant) {
      throw new NotFoundError("Data usaha tidak ditemukan.");
    }

    const activeOutletCount = await countActiveOutletsByTenant(
      tx,
      ctx.tenantId,
    );

    if (
      tenant.plan !== "multi_outlet" ||
      activeOutletCount >= tenant.maxOutlets
    ) {
      throw new AppError(
        `Paket saat ini dibatasi maksimal ${tenant.maxOutlets} toko. Aktifkan paket Multi-Cabang untuk menambah outlet.`,
        403,
        "OUTLET_LIMIT_REACHED",
      );
    }

    await insertOutlet(tx, {
      id: outletId,
      tenantId: ctx.tenantId,
      name: input.name,
      address,
      phone,
      isActive: true,
    });

    await insertUserOutletLink(tx, {
      id: uuidv7(),
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      outletId,
    });

    await recordAuditLog(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorNameSnapshot: actorName,
      action: "outlet.created",
      entityType: "outlet",
      entityId: outletId,
      beforeValue: null,
      afterValue: {
        name: input.name,
        address,
        phone,
      },
    });

    const nextActiveOutletCount = activeOutletCount + 1;

    return {
      outlet: {
        id: outletId,
        name: input.name,
        address,
        phone,
      },
      plan: tenant.plan,
      maxOutlets: tenant.maxOutlets,
      activeOutletCount: nextActiveOutletCount,
      canCreateOutlet: nextActiveOutletCount < tenant.maxOutlets,
    };
  });
}