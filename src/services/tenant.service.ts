import { and, count, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  items,
  outlets,
  paymentMethods,
  sales,
  tenants,
  users,
  type BusinessType,
  type ReceiptWidth,
  type TenantTimezone,
} from "@/db/schema.mysql";
import { ForbiddenError, NotFoundError } from "@/lib/auth/errors";
import type { TenantPlan } from "@/lib/config/app-mode";
import type { UpdateTenantSettingsInput } from "@/lib/validators/auth";
import { recordAnalyticsEvent } from "./analytics.service";
import { recordAuditLog } from "./audit.service";
import { assertSameTenant, type TenantContext } from "./tenant-context";

export interface TenantSettingsDto {
  id: string;
  name: string;
  businessType: BusinessType;
  timezone: TenantTimezone;
  currency: string;
  plan: TenantPlan;
  maxOutlets: number;
  activeOutletCount: number;
  isSingleStorePlan: boolean;
  phone: string | null;
  address: string | null;
  logoUrl: string | null;
  qrisImageUrl: string | null;
  receiptWidth: ReceiptWidth;
  receiptHeader: string | null;
  receiptFooter: string | null;
  moduleStock: boolean;
  moduleShift: boolean;
  moduleCustomer: boolean;
  moduleTax: boolean;
  onboardingCompleted: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface OnboardingChecklistStatus {
  accountCreated: boolean;
  profileConfigured: boolean;
  staffAdded: boolean;
  staffCount: number;
  itemCount: number;
  paymentMethodCount: number;
  outletCount: number;
  saleCount: number;
  createdAt: Date;
  onboardingCompleted: boolean;
}

export async function getTenantSettings(
  ctx: TenantContext,
): Promise<TenantSettingsDto> {
  const [rows, outletCountRows] = await Promise.all([
    db
      .select({
        id: tenants.id,
        name: tenants.name,
        businessType: tenants.businessType,
        timezone: tenants.timezone,
        currency: tenants.currency,
        plan: tenants.plan,
        maxOutlets: tenants.maxOutlets,
        phone: tenants.phone,
        address: tenants.address,
        logoUrl: tenants.logoUrl,
        qrisImageUrl: tenants.qrisImageUrl,
        receiptWidth: tenants.receiptWidth,
        receiptHeader: tenants.receiptHeader,
        receiptFooter: tenants.receiptFooter,
        moduleStock: tenants.moduleStock,
        moduleShift: tenants.moduleShift,
        moduleCustomer: tenants.moduleCustomer,
        moduleTax: tenants.moduleTax,
        onboardingCompleted: tenants.onboardingCompleted,
        createdAt: tenants.createdAt,
        updatedAt: tenants.updatedAt,
      })
      .from(tenants)
      .where(eq(tenants.id, ctx.tenantId))
      .limit(1),
    db
      .select({ total: count() })
      .from(outlets)
      .where(
        and(eq(outlets.tenantId, ctx.tenantId), eq(outlets.isActive, true)),
      ),
  ]);

  const tenant = rows[0];
  if (!tenant) {
    throw new NotFoundError("Data usaha tidak ditemukan.");
  }

  assertSameTenant(tenant.id, ctx);

  const activeOutletCount = Number(outletCountRows[0]?.total ?? 0);

  return {
    ...tenant,
    activeOutletCount,
    isSingleStorePlan: tenant.plan === "single" || tenant.maxOutlets <= 1,
  };
}

export async function updateTenantSettings(
  ctx: TenantContext,
  input: UpdateTenantSettingsInput,
): Promise<TenantSettingsDto> {
  if (ctx.role !== "owner") {
    throw new ForbiddenError();
  }

  await db.transaction(async (tx) => {
    const existingRows = await tx
      .select()
      .from(tenants)
      .where(eq(tenants.id, ctx.tenantId))
      .for("update")
      .limit(1);

    const existing = existingRows[0];
    if (!existing) {
      throw new NotFoundError("Data usaha tidak ditemukan.");
    }

    assertSameTenant(existing.id, ctx);

    const nextValues = {
      name: input.name !== undefined ? input.name : existing.name,
      phone: input.phone !== undefined ? input.phone : existing.phone,
      address: input.address !== undefined ? input.address : existing.address,
      logoUrl: input.logoUrl !== undefined ? input.logoUrl : existing.logoUrl,
      qrisImageUrl:
        input.qrisImageUrl !== undefined
          ? input.qrisImageUrl
          : existing.qrisImageUrl,
      receiptWidth:
        input.receiptWidth !== undefined
          ? input.receiptWidth
          : existing.receiptWidth,
      receiptHeader:
        input.receiptHeader !== undefined
          ? input.receiptHeader
          : existing.receiptHeader,
      receiptFooter:
        input.receiptFooter !== undefined
          ? input.receiptFooter
          : existing.receiptFooter,
      moduleStock:
        input.moduleStock !== undefined
          ? input.moduleStock
          : existing.moduleStock,
      moduleShift:
        input.moduleShift !== undefined
          ? input.moduleShift
          : existing.moduleShift,
      moduleCustomer:
        input.moduleCustomer !== undefined
          ? input.moduleCustomer
          : existing.moduleCustomer,
      moduleTax:
        input.moduleTax !== undefined ? input.moduleTax : existing.moduleTax,
      onboardingCompleted:
        input.onboardingCompleted !== undefined
          ? input.onboardingCompleted
          : existing.onboardingCompleted,
    };

    await tx
      .update(tenants)
      .set(nextValues)
      .where(eq(tenants.id, ctx.tenantId));

    const actorRows = await tx
      .select({ name: users.name })
      .from(users)
      .where(and(eq(users.id, ctx.userId), eq(users.tenantId, ctx.tenantId)))
      .limit(1);

    const actorName = actorRows[0]?.name ?? "Pemilik";

    await recordAuditLog(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorNameSnapshot: actorName,
      action: "settings_updated",
      entityType: "tenant",
      entityId: ctx.tenantId,
      beforeValue: {
        name: existing.name,
        phone: existing.phone,
        address: existing.address,
        logoUrl: existing.logoUrl,
        qrisImageUrl: existing.qrisImageUrl,
        receiptWidth: existing.receiptWidth,
        receiptHeader: existing.receiptHeader,
        receiptFooter: existing.receiptFooter,
        moduleStock: existing.moduleStock,
        moduleShift: existing.moduleShift,
        moduleCustomer: existing.moduleCustomer,
        moduleTax: existing.moduleTax,
        onboardingCompleted: existing.onboardingCompleted,
      },
      afterValue: nextValues,
    });

    if (input.onboardingCompleted === true && !existing.onboardingCompleted) {
      const [itemCountRow] = await tx
        .select({ total: count() })
        .from(items)
        .where(
          and(eq(items.tenantId, ctx.tenantId), eq(items.isActive, true)),
        );
      const initialItemCount = Number(itemCountRow?.total ?? 0);
      const durationSeconds = Math.max(
        0,
        Math.round((Date.now() - existing.createdAt.getTime()) / 1000),
      );

      await recordAnalyticsEvent(tx, {
        tenantId: ctx.tenantId,
        eventName: "onboarding_completed",
        properties: {
          durationSeconds,
          initialItemCount,
        },
      });
    }
  });

  return getTenantSettings(ctx);
}

export async function getOnboardingStatus(
  ctx: TenantContext,
): Promise<OnboardingChecklistStatus> {
  const [
    tenant,
    staffCountRows,
    itemCountRows,
    paymentCountRows,
    outletCountRows,
    saleCountRows,
  ] = await Promise.all([
    getTenantSettings(ctx),
    db
      .select({ total: count() })
      .from(users)
      .where(eq(users.tenantId, ctx.tenantId)),
    db
      .select({ total: count() })
      .from(items)
      .where(and(eq(items.tenantId, ctx.tenantId), eq(items.isActive, true))),
    db
      .select({ total: count() })
      .from(paymentMethods)
      .where(
        and(
          eq(paymentMethods.tenantId, ctx.tenantId),
          eq(paymentMethods.isActive, true),
        ),
      ),
    db
      .select({ total: count() })
      .from(outlets)
      .where(
        and(eq(outlets.tenantId, ctx.tenantId), eq(outlets.isActive, true)),
      ),
    db
      .select({ total: count() })
      .from(sales)
      .where(
        and(eq(sales.tenantId, ctx.tenantId), eq(sales.status, "completed")),
      ),
  ]);

  const totalUsers = Number(staffCountRows[0]?.total ?? 0);
  const staffCount = Math.max(0, totalUsers - 1);
  const itemCount = Number(itemCountRows[0]?.total ?? 0);
  const paymentMethodCount = Number(paymentCountRows[0]?.total ?? 0);
  const outletCount = Number(outletCountRows[0]?.total ?? 0);
  const saleCount = Number(saleCountRows[0]?.total ?? 0);

  const profileConfigured = Boolean(
    tenant.phone ||
      tenant.address ||
      tenant.receiptHeader ||
      tenant.receiptFooter ||
      tenant.onboardingCompleted,
  );

  return {
    accountCreated: true,
    profileConfigured,
    staffAdded: staffCount > 0,
    staffCount,
    itemCount,
    paymentMethodCount,
    outletCount,
    saleCount,
    createdAt: tenant.createdAt,
    onboardingCompleted: tenant.onboardingCompleted,
  };
}