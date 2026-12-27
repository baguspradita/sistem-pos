import { and, eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { v7 as uuidv7 } from "uuid";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { POST as postRegisterRoute } from "@/app/api/auth/register/route";
import {
  GET as getOutletsRoute,
  POST as postOutletsRoute,
} from "@/app/api/outlets/route";
import { PATCH as patchTenantSettingsRoute } from "@/app/api/tenant/settings/route";
import { db, pool } from "@/db";
import {
  analyticsEvents,
  auditLogs,
  loginAttempts,
  outlets,
  paymentMethods,
  tenants,
  units,
  userOutlets,
  userSessions,
  users,
} from "@/db/schema.mysql";
import { AppError, ForbiddenError } from "@/lib/auth/errors";
import { REGISTER_RATE_LIMIT_EMAIL } from "@/lib/auth/rate-limit";
import { SESSION_COOKIE_NAME, signSessionToken } from "@/lib/auth/session";
import { updateTenantSettingsSchema } from "@/lib/validators/auth";
import {
  isRegistrationOpen,
  registerOwnerAndTenant,
  type AuthResult,
} from "@/services/auth.service";
import {
  createOutlet,
  listOutletsWithEntitlement,
  type CreateOutletResult,
} from "@/services/outlet.service";
import type { TenantContext } from "@/services/tenant-context";
import {
  getTenantSettings,
  updateTenantSettings,
} from "@/services/tenant.service";
import { createUser } from "@/services/user.service";

const cookieState = vi.hoisted(() => ({
  sessionToken: undefined as string | undefined,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "pos_session" && cookieState.sessionToken
        ? { name, value: cookieState.sessionToken }
        : undefined,
    set: () => undefined,
  }),
}));

const runId = uuidv7();
const trackedTenantIds = new Set<string>();
const trackedEmails = new Set<string>();
const trackedRegisterIps = new Set<string>();

function makeTestEmail(label: string): string {
  const email = `m6-test-${runId}-${label}@example.test`.toLowerCase();
  trackedEmails.add(email);
  return email;
}

function toTenantContext(auth: AuthResult): TenantContext {
  return {
    tenantId: auth.user.tenantId,
    userId: auth.user.id,
    role: auth.user.role,
  };
}

async function registerTrackedTenant(label: string): Promise<{
  auth: AuthResult;
  ctx: TenantContext;
  email: string;
}> {
  const email = makeTestEmail(label);
  const auth = await registerOwnerAndTenant({
    businessName: `Toko M6 ${label}`,
    businessType: "retail",
    timezone: "Asia/Jakarta",
    ownerName: `Owner M6 ${label}`,
    email,
    password: "Password123!",
  });
  trackedTenantIds.add(auth.tenant.id);
  return { auth, ctx: toTenantContext(auth), email };
}

async function createSessionToken(ctx: TenantContext): Promise<string> {
  const jti = uuidv7();
  await db.insert(userSessions).values({
    id: jti,
    tenantId: ctx.tenantId,
    userId: ctx.userId,
    expiresAt: new Date(Date.now() + 3600 * 1000),
    revokedAt: null,
  });
  return signSessionToken({
    userId: ctx.userId,
    tenantId: ctx.tenantId,
    role: ctx.role,
    jti,
  });
}

function makeSameOriginJsonRequest(
  url: string,
  method: "POST" | "PATCH",
  body: Record<string, unknown>,
  sessionToken?: string,
  extraHeaders?: Record<string, string>,
): NextRequest {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    host: "localhost:3000",
    origin: "http://localhost:3000",
    "sec-fetch-site": "same-origin",
    ...extraHeaders,
  };
  if (sessionToken) {
    headers.cookie = `${SESSION_COOKIE_NAME}=${sessionToken}`;
  }
  return new NextRequest(url, {
    method,
    headers,
    body: JSON.stringify(body),
  });
}

afterEach(() => {
  cookieState.sessionToken = undefined;
});

afterAll(async () => {
  try {
    const emailList = Array.from(trackedEmails);
    if (emailList.length > 0) {
      const orphanedUsers = await db
        .select({ tenantId: users.tenantId })
        .from(users)
        .where(inArray(users.email, emailList));
      for (const row of orphanedUsers) {
        trackedTenantIds.add(row.tenantId);
      }
    }

    const tenantIdList = Array.from(trackedTenantIds);
    if (tenantIdList.length > 0) {
      await db
        .delete(auditLogs)
        .where(inArray(auditLogs.tenantId, tenantIdList));
      await db
        .delete(analyticsEvents)
        .where(inArray(analyticsEvents.tenantId, tenantIdList));
      await db
        .delete(userSessions)
        .where(inArray(userSessions.tenantId, tenantIdList));
      await db
        .delete(userOutlets)
        .where(inArray(userOutlets.tenantId, tenantIdList));
      await db
        .delete(paymentMethods)
        .where(inArray(paymentMethods.tenantId, tenantIdList));
      await db.delete(units).where(inArray(units.tenantId, tenantIdList));
      await db.delete(users).where(inArray(users.tenantId, tenantIdList));
      await db.delete(outlets).where(inArray(outlets.tenantId, tenantIdList));
      await db.delete(tenants).where(inArray(tenants.id, tenantIdList));
    }

    if (emailList.length > 0) {
      await db
        .delete(loginAttempts)
        .where(inArray(loginAttempts.email, emailList));
    }

    const registerIpList = Array.from(trackedRegisterIps);
    if (registerIpList.length > 0) {
      await db
        .delete(loginAttempts)
        .where(
          and(
            eq(loginAttempts.email, REGISTER_RATE_LIMIT_EMAIL),
            inArray(loginAttempts.ipAddress, registerIpList),
          ),
        );
    }
  } finally {
    await pool.end();
  }
});

describe("M6 Single-Store Entitlement & Outlet Guards", () => {
  it("assigns single-store default entitlement on registration and reports canCreateOutlet=false", async () => {
    const { auth, ctx } = await registerTrackedTenant("default-entitlement");

    const [tenantRow] = await db
      .select({
        plan: tenants.plan,
        maxOutlets: tenants.maxOutlets,
      })
      .from(tenants)
      .where(eq(tenants.id, auth.tenant.id))
      .limit(1);
    expect(tenantRow).toEqual({ plan: "single", maxOutlets: 1 });

    const settings = await getTenantSettings(ctx);
    expect(settings).toMatchObject({
      plan: "single",
      maxOutlets: 1,
      activeOutletCount: 1,
      isSingleStorePlan: true,
    });

    const entitlement = await listOutletsWithEntitlement(ctx);
    expect(entitlement.plan).toBe("single");
    expect(entitlement.maxOutlets).toBe(1);
    expect(entitlement.activeOutletCount).toBe(1);
    expect(entitlement.canCreateOutlet).toBe(false);
    expect(entitlement.outlets).toHaveLength(1);
    expect(entitlement.outlets[0].name).toBe("Outlet Utama");

    cookieState.sessionToken = await createSessionToken(ctx);
    const getRes = await getOutletsRoute();
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      plan: string;
      maxOutlets: number;
      activeOutletCount: number;
      canCreateOutlet: boolean;
      outlets: { id: string; name: string }[];
    };
    expect(getBody).toMatchObject({
      plan: "single",
      maxOutlets: 1,
      activeOutletCount: 1,
      canCreateOutlet: false,
    });
    expect(getBody.outlets).toHaveLength(1);
  });

  it("blocks owner from creating a second outlet on single plan via service and POST /api/outlets (403 OUTLET_LIMIT_REACHED)", async () => {
    const { auth, ctx } = await registerTrackedTenant("single-guard");

    let serviceError: unknown;
    try {
      await createOutlet(ctx, {
        name: "Cabang Kedua",
        address: "Jl. Mawar No. 2",
        phone: "081200000002",
      });
    } catch (error) {
      serviceError = error;
    }

    expect(serviceError).toBeInstanceOf(AppError);
    expect((serviceError as AppError).statusCode).toBe(403);
    expect((serviceError as AppError).code).toBe("OUTLET_LIMIT_REACHED");

    const ownerToken = await createSessionToken(ctx);
    cookieState.sessionToken = ownerToken;
    const routeRes = await postOutletsRoute(
      makeSameOriginJsonRequest(
        "http://localhost:3000/api/outlets",
        "POST",
        {
          name: "Cabang Kedua API",
          address: "Jl. Melati No. 3",
          phone: "081200000003",
        },
        ownerToken,
      ),
    );
    expect(routeRes.status).toBe(403);
    const routeBody = (await routeRes.json()) as {
      error: string;
      code: string;
    };
    expect(routeBody.code).toBe("OUTLET_LIMIT_REACHED");

    const outletRows = await db
      .select({ id: outlets.id })
      .from(outlets)
      .where(eq(outlets.tenantId, auth.tenant.id));
    expect(outletRows).toHaveLength(1);

    const createdAuditRows = await db
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, auth.tenant.id),
          eq(auditLogs.action, "outlet.created"),
        ),
      );
    expect(createdAuditRows).toHaveLength(0);
  });

  it("serializes concurrent createOutlet calls with FOR UPDATE so multi_outlet quota (2) is never exceeded", async () => {
    const { auth, ctx } = await registerTrackedTenant("concurrent-limit");

    await db
      .update(tenants)
      .set({ plan: "multi_outlet", maxOutlets: 2 })
      .where(eq(tenants.id, auth.tenant.id));

    const beforeEntitlement = await listOutletsWithEntitlement(ctx);
    expect(beforeEntitlement).toMatchObject({
      plan: "multi_outlet",
      maxOutlets: 2,
      activeOutletCount: 1,
      canCreateOutlet: true,
    });

    const outcomes = await Promise.allSettled([
      createOutlet(ctx, {
        name: "Cabang Paralel A",
        address: "Jl. Kenanga A",
        phone: "081211110001",
      }),
      createOutlet(ctx, {
        name: "Cabang Paralel B",
        address: "Jl. Kenanga B",
        phone: "081211110002",
      }),
    ]);

    const fulfilled = outcomes.filter(
      (outcome): outcome is PromiseFulfilledResult<CreateOutletResult> =>
        outcome.status === "fulfilled",
    );
    const rejected = outcomes.filter(
      (outcome): outcome is PromiseRejectedResult =>
        outcome.status === "rejected",
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(AppError);
    expect((rejected[0].reason as AppError).statusCode).toBe(403);
    expect((rejected[0].reason as AppError).code).toBe("OUTLET_LIMIT_REACHED");

    const createdResult = fulfilled[0].value;
    expect(createdResult.plan).toBe("multi_outlet");
    expect(createdResult.maxOutlets).toBe(2);
    expect(createdResult.activeOutletCount).toBe(2);
    expect(createdResult.canCreateOutlet).toBe(false);

    const outletRows = await db
      .select({ id: outlets.id, isActive: outlets.isActive })
      .from(outlets)
      .where(eq(outlets.tenantId, auth.tenant.id));
    expect(outletRows).toHaveLength(2);
    expect(outletRows.every((row) => row.isActive)).toBe(true);

    const linkRows = await db
      .select({
        userId: userOutlets.userId,
        outletId: userOutlets.outletId,
      })
      .from(userOutlets)
      .where(
        and(
          eq(userOutlets.tenantId, auth.tenant.id),
          eq(userOutlets.userId, auth.user.id),
          eq(userOutlets.outletId, createdResult.outlet.id),
        ),
      );
    expect(linkRows).toHaveLength(1);

    const auditRows = await db
      .select({
        action: auditLogs.action,
        entityType: auditLogs.entityType,
        entityId: auditLogs.entityId,
        actorId: auditLogs.actorId,
        beforeValue: auditLogs.beforeValue,
        afterValue: auditLogs.afterValue,
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, auth.tenant.id),
          eq(auditLogs.action, "outlet.created"),
        ),
      );
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]).toMatchObject({
      action: "outlet.created",
      entityType: "outlet",
      entityId: createdResult.outlet.id,
      actorId: auth.user.id,
      beforeValue: null,
      afterValue: {
        name: createdResult.outlet.name,
        address: createdResult.outlet.address,
        phone: createdResult.outlet.phone,
      },
    });

    const afterEntitlement = await listOutletsWithEntitlement(ctx);
    expect(afterEntitlement.activeOutletCount).toBe(2);
    expect(afterEntitlement.canCreateOutlet).toBe(false);
  });

  it("rejects manager and cashier on createOutlet and POST /api/outlets even with available multi_outlet quota", async () => {
    const { auth, ctx } = await registerTrackedTenant("rbac-guard");

    await db
      .update(tenants)
      .set({ plan: "multi_outlet", maxOutlets: 5 })
      .where(eq(tenants.id, auth.tenant.id));

    const manager = await createUser(ctx, {
      name: "Manajer M6",
      email: makeTestEmail("rbac-manager"),
      password: "Password123!",
      role: "manager",
    });
    const cashier = await createUser(ctx, {
      name: "Kasir M6",
      email: makeTestEmail("rbac-cashier"),
      password: "Password123!",
      role: "cashier",
    });

    const managerCtx: TenantContext = {
      tenantId: auth.tenant.id,
      userId: manager.id,
      role: "manager",
    };
    const cashierCtx: TenantContext = {
      tenantId: auth.tenant.id,
      userId: cashier.id,
      role: "cashier",
    };

    for (const [label, staffCtx] of [
      ["Manajer", managerCtx],
      ["Kasir", cashierCtx],
    ] as const) {
      await expect(
        createOutlet(staffCtx, {
          name: `Cabang Ilegal ${label}`,
          address: null,
          phone: null,
        }),
      ).rejects.toThrowError(ForbiddenError);

      const staffToken = await createSessionToken(staffCtx);
      cookieState.sessionToken = staffToken;
      const res = await postOutletsRoute(
        makeSameOriginJsonRequest(
          "http://localhost:3000/api/outlets",
          "POST",
          { name: `Cabang Route Ilegal ${label}` },
          staffToken,
        ),
      );
      expect(res.status).toBe(403);
      const body = (await res.json()) as { code: string };
      expect(body.code).toBe("FORBIDDEN");
    }

    const outletRows = await db
      .select({ id: outlets.id })
      .from(outlets)
      .where(eq(outlets.tenantId, auth.tenant.id));
    expect(outletRows).toHaveLength(1);

    const createdAuditRows = await db
      .select({ id: auditLogs.id })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, auth.tenant.id),
          eq(auditLogs.action, "outlet.created"),
        ),
      );
    expect(createdAuditRows).toHaveLength(0);
  });

  it("strips plan and maxOutlets from tenant settings updates (mass-assignment protection)", async () => {
    const { auth, ctx } = await registerTrackedTenant("mass-assignment");

    const parsed = updateTenantSettingsSchema.parse({
      name: "Nama Baru",
      plan: "multi_outlet",
      maxOutlets: 99,
    });
    expect(parsed.name).toBe("Nama Baru");
    expect("plan" in parsed).toBe(false);
    expect("maxOutlets" in parsed).toBe(false);

    const updatedViaService = await updateTenantSettings(ctx, parsed);
    expect(updatedViaService).toMatchObject({
      name: "Nama Baru",
      plan: "single",
      maxOutlets: 1,
      isSingleStorePlan: true,
    });

    const ownerToken = await createSessionToken(ctx);
    cookieState.sessionToken = ownerToken;
    const patchRes = await patchTenantSettingsRoute(
      makeSameOriginJsonRequest(
        "http://localhost:3000/api/tenant/settings",
        "PATCH",
        {
          name: "Nama Baru API",
          plan: "multi_outlet",
          maxOutlets: 99,
        },
        ownerToken,
      ),
    );
    expect(patchRes.status).toBe(200);
    const patchBody = (await patchRes.json()) as {
      settings: {
        name: string;
        plan: string;
        maxOutlets: number;
        isSingleStorePlan: boolean;
      };
    };
    expect(patchBody.settings).toMatchObject({
      name: "Nama Baru API",
      plan: "single",
      maxOutlets: 1,
      isSingleStorePlan: true,
    });

    const [persistedTenant] = await db
      .select({
        name: tenants.name,
        plan: tenants.plan,
        maxOutlets: tenants.maxOutlets,
      })
      .from(tenants)
      .where(eq(tenants.id, auth.tenant.id))
      .limit(1);
    expect(persistedTenant).toEqual({
      name: "Nama Baru API",
      plan: "single",
      maxOutlets: 1,
    });

    const settingsAuditRows = await db
      .select({ afterValue: auditLogs.afterValue })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, auth.tenant.id),
          eq(auditLogs.action, "settings_updated"),
        ),
      );
    expect(settingsAuditRows.length).toBeGreaterThanOrEqual(1);
    for (const row of settingsAuditRows) {
      expect(row.afterValue).not.toHaveProperty("plan");
      expect(row.afterValue).not.toHaveProperty("maxOutlets");
    }
  });

  it("closes registration when SINGLE_TENANT_MODE=true and a tenant already exists", async () => {
    // Ensure at least one tenant exists even when this test runs in isolation.
    await registerTrackedTenant("single-tenant-seed");

    const previousSingleTenantMode = process.env.SINGLE_TENANT_MODE;
    const previousTrustedProxyCount = process.env.TRUSTED_PROXY_COUNT;
    const blockedEmail = makeTestEmail("blocked-registration");
    const testIp = `203.0.113.${Math.floor(Math.random() * 200) + 20}`;
    trackedRegisterIps.add(testIp);

    const payload = {
      businessName: "Usaha Ditolak",
      businessType: "retail" as const,
      timezone: "Asia/Jakarta" as const,
      ownerName: "Calon Pemilik",
      email: blockedEmail,
      password: "Password123!",
    };

    try {
      process.env.SINGLE_TENANT_MODE = "true";
      process.env.TRUSTED_PROXY_COUNT = "1";

      await expect(isRegistrationOpen()).resolves.toBe(false);

      let serviceError: unknown;
      try {
        await registerOwnerAndTenant(payload);
      } catch (error) {
        serviceError = error;
      }
      expect(serviceError).toBeInstanceOf(AppError);
      expect((serviceError as AppError).statusCode).toBe(403);
      expect((serviceError as AppError).code).toBe("REGISTRATION_CLOSED");

      const routeRes = await postRegisterRoute(
        makeSameOriginJsonRequest(
          "http://localhost:3000/api/auth/register",
          "POST",
          payload,
          undefined,
          { "x-forwarded-for": testIp },
        ),
      );
      expect(routeRes.status).toBe(403);
      const routeBody = (await routeRes.json()) as {
        error: string;
        code: string;
      };
      expect(routeBody.code).toBe("REGISTRATION_CLOSED");

      const createdUsers = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, blockedEmail));
      expect(createdUsers).toHaveLength(0);
    } finally {
      if (previousSingleTenantMode === undefined) {
        delete process.env.SINGLE_TENANT_MODE;
      } else {
        process.env.SINGLE_TENANT_MODE = previousSingleTenantMode;
      }
      if (previousTrustedProxyCount === undefined) {
        delete process.env.TRUSTED_PROXY_COUNT;
      } else {
        process.env.TRUSTED_PROXY_COUNT = previousTrustedProxyCount;
      }
    }

    await expect(isRegistrationOpen()).resolves.toBe(true);
  });
});