import { and, asc, eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
  type UserRole,
} from "@/db/schema.mysql";
import {
  AuthError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RateLimitError,
  ValidationError,
} from "@/lib/auth/errors";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import {
  canAccess,
  PERMISSIONS,
  type Permission,
} from "@/lib/auth/permissions";
import {
  checkLoginRateLimit,
  checkRegisterRateLimit,
  MAX_GLOBAL_LOGIN_ATTEMPTS,
  MAX_LOGIN_ATTEMPTS,
  MAX_REGISTER_ATTEMPTS,
  recordFailedLogin,
  REGISTER_RATE_LIMIT_EMAIL,
  resetLoginRateLimit,
} from "@/lib/auth/rate-limit";
import {
  signSessionToken,
  verifySessionToken,
} from "@/lib/auth/session";
import { formatAuditIpLabel } from "@/lib/constants/audit-labels";
import {
  assertSameOriginRequest,
  extractClientIp,
  extractRequestAuditMeta,
  parseJsonBody,
  UNVERIFIED_DIRECT_IP,
} from "@/lib/http/api-response";
import {
  createUserSchema,
  loginSchema,
  registerSchema,
  updateTenantSettingsSchema,
  updateUserSchema,
} from "@/lib/validators/auth";
import {
  authenticateUser,
  registerOwnerAndTenant,
  type AuthResult,
} from "@/services/auth.service";
import { assertSameTenant, type TenantContext } from "@/services/tenant-context";
import {
  getTenantSettings,
  updateTenantSettings,
} from "@/services/tenant.service";
import {
  createUser,
  listTenantOutlets,
  listUsers,
  updateUser,
} from "@/services/user.service";

const runId = uuidv7();
const trackedTenantIds = new Set<string>();
const trackedEmails = new Set<string>();
const trackedRegisterIps = new Set<string>();

function trackEmail(email: string): string {
  const normalized = email.trim().toLowerCase();
  trackedEmails.add(normalized);
  return normalized;
}

function makeTestEmail(label: string): string {
  return trackEmail(`m1-test-${runId}-${label}@example.test`);
}

function toTenantContext(auth: AuthResult): TenantContext {
  return {
    tenantId: auth.user.tenantId,
    userId: auth.user.id,
    role: auth.user.role,
  };
}

async function registerTrackedTenant(
  label: string,
  overrides?: Partial<{
    businessName: string;
    businessType: "retail" | "fnb" | "fashion" | "service" | "fresh_goods" | "other";
    timezone: "Asia/Jakarta" | "Asia/Makassar" | "Asia/Jayapura";
    ownerName: string;
    password: string;
  }>,
): Promise<{ auth: AuthResult; email: string; password: string }> {
  const email = makeTestEmail(label);
  const password = overrides?.password ?? "Password123!";
  const auth = await registerOwnerAndTenant({
    businessName: overrides?.businessName ?? `Toko Test ${label}`,
    businessType: overrides?.businessType ?? "retail",
    timezone: overrides?.timezone ?? "Asia/Jakarta",
    ownerName: overrides?.ownerName ?? `Pemilik ${label}`,
    email,
    password,
  });
  trackedTenantIds.add(auth.tenant.id);
  return { auth, email, password };
}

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

describe("M1 Password hashing & verification", () => {
  it("hashes password with bcrypt salt and verifies matching plain password", async () => {
    const plain = "RahasiaUMKM2026!";
    const hash1 = await hashPassword(plain);
    const hash2 = await hashPassword(plain);

    expect(hash1).not.toBe(plain);
    expect(hash1.startsWith("$2")).toBe(true);
    expect(hash1).not.toBe(hash2);
    await expect(verifyPassword(plain, hash1)).resolves.toBe(true);
    await expect(verifyPassword(plain, hash2)).resolves.toBe(true);
  });

  it("rejects mismatched, empty, or malformed password inputs", async () => {
    const hash = await hashPassword("PasswordBenar123");

    await expect(verifyPassword("PasswordSalah123", hash)).resolves.toBe(false);
    await expect(verifyPassword("", hash)).resolves.toBe(false);
    await expect(verifyPassword("PasswordBenar123", "")).resolves.toBe(false);
    await expect(
      verifyPassword("PasswordBenar123", "not-a-valid-bcrypt-hash"),
    ).resolves.toBe(false);
  });
});

describe("M1 Zod validation schemas", () => {
  it("validates registerSchema and normalizes email & trimmed names", () => {
    const parsed = registerSchema.safeParse({
      businessName: "  Warung Maju Jaya  ",
      businessType: "fnb",
      timezone: "Asia/Makassar",
      ownerName: "  Budi Santoso  ",
      email: "  OWNER.Maju@Example.COM ",
      password: "Password123",
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toEqual({
        businessName: "Warung Maju Jaya",
        businessType: "fnb",
        timezone: "Asia/Makassar",
        ownerName: "Budi Santoso",
        email: "owner.maju@example.com",
        password: "Password123",
      });
    }

    expect(
      registerSchema.safeParse({
        businessName: "A",
        businessType: "fnb",
        timezone: "Asia/Jakarta",
        ownerName: "Budi",
        email: "budi@example.com",
        password: "Password123",
      }).success,
    ).toBe(false);

    expect(
      registerSchema.safeParse({
        businessName: "Warung Maju",
        businessType: "unknown_type",
        timezone: "Asia/Jakarta",
        ownerName: "Budi",
        email: "budi@example.com",
        password: "Password123",
      }).success,
    ).toBe(false);

    expect(
      registerSchema.safeParse({
        businessName: "Warung Maju",
        businessType: "retail",
        timezone: "UTC",
        ownerName: "Budi",
        email: "invalid-email",
        password: "short",
      }).success,
    ).toBe(false);
  });

  it("enforces 72-byte UTF-8 password cap across auth schemas", () => {
    const valid72BytesAscii = "a".repeat(72);
    const invalid73BytesAscii = "a".repeat(73);
    const valid72BytesEmoji = "😀".repeat(18);
    const invalid76BytesEmoji = "😀".repeat(19);

    expect(
      registerSchema.safeParse({
        businessName: "Warung Maju",
        businessType: "retail",
        timezone: "Asia/Jakarta",
        ownerName: "Budi",
        email: "budi@example.com",
        password: valid72BytesAscii,
      }).success,
    ).toBe(true);
    expect(
      registerSchema.safeParse({
        businessName: "Warung Maju",
        businessType: "retail",
        timezone: "Asia/Jakarta",
        ownerName: "Budi",
        email: "budi@example.com",
        password: valid72BytesEmoji,
      }).success,
    ).toBe(true);
    expect(
      registerSchema.safeParse({
        businessName: "Warung Maju",
        businessType: "retail",
        timezone: "Asia/Jakarta",
        ownerName: "Budi",
        email: "budi@example.com",
        password: invalid73BytesAscii,
      }).success,
    ).toBe(false);
    expect(
      registerSchema.safeParse({
        businessName: "Warung Maju",
        businessType: "retail",
        timezone: "Asia/Jakarta",
        ownerName: "Budi",
        email: "budi@example.com",
        password: invalid76BytesEmoji,
      }).success,
    ).toBe(false);

    expect(
      createUserSchema.safeParse({
        name: "Kasir Baru",
        email: "kasir@example.com",
        password: invalid76BytesEmoji,
        role: "cashier",
      }).success,
    ).toBe(false);
    expect(
      loginSchema.safeParse({
        email: "kasir@example.com",
        password: invalid73BytesAscii,
      }).success,
    ).toBe(false);
    expect(
      loginSchema.safeParse({
        email: "kasir@example.com",
        password: invalid76BytesEmoji,
      }).success,
    ).toBe(false);
  });

  it("validates loginSchema and rejects invalid email or empty password", () => {
    const parsed = loginSchema.safeParse({
      email: "  Kasir@Example.COM ",
      password: "x",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.email).toBe("kasir@example.com");
    }

    expect(
      loginSchema.safeParse({
        email: "kasir@example.com",
        password: "",
      }).success,
    ).toBe(false);

    expect(
      loginSchema.safeParse({
        email: "bukan-email",
        password: "Password123",
      }).success,
    ).toBe(false);
  });

  it("validates createUserSchema for cashier role and rejects manager, owner, or bad UUID", () => {
    const validOutletId = uuidv7();
    const parsed = createUserSchema.safeParse({
      name: "  Siti Aminah  ",
      email: "  Siti@Example.COM ",
      password: "Password123",
      role: "cashier",
      outletIds: [validOutletId],
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.name).toBe("Siti Aminah");
      expect(parsed.data.email).toBe("siti@example.com");
      expect(parsed.data.outletIds).toEqual([validOutletId]);
    }

    expect(
      createUserSchema.safeParse({
        name: "Owner Kedua",
        email: "owner2@example.com",
        password: "Password123",
        role: "owner",
      }).success,
    ).toBe(false);

    expect(
      createUserSchema.safeParse({
        name: "Manajer",
        email: "manajer@example.com",
        password: "Password123",
        role: "manager",
      }).success,
    ).toBe(false);

    expect(
      createUserSchema.safeParse({
        name: "Kasir",
        email: "kasir-bad-outlet@example.com",
        password: "Password123",
        role: "cashier",
        outletIds: ["not-a-uuid"],
      }).success,
    ).toBe(false);

    expect(
      createUserSchema.safeParse({
        name: "Kasir",
        email: "kasir-short-pass@example.com",
        password: "123",
        role: "cashier",
      }).success,
    ).toBe(false);
  });

  it("validates updateUserSchema and rejects empty update, manager, or owner role assignment", () => {
    expect(updateUserSchema.safeParse({ name: "Nama Baru" }).success).toBe(true);
    expect(updateUserSchema.safeParse({ role: "cashier" }).success).toBe(true);
    expect(updateUserSchema.safeParse({ isActive: false }).success).toBe(true);

    expect(updateUserSchema.safeParse({}).success).toBe(false);
    expect(updateUserSchema.safeParse({ role: "manager" }).success).toBe(false);
    expect(updateUserSchema.safeParse({ role: "owner" }).success).toBe(false);
    expect(updateUserSchema.safeParse({ isActive: "false" }).success).toBe(
      false,
    );
  });

  it("validates updateTenantSettingsSchema and normalizes empty optional strings to null", () => {
    const parsed = updateTenantSettingsSchema.safeParse({
      name: "  Toko Sejahtera  ",
      phone: "   ",
      address: "",
      receiptWidth: 80,
      receiptHeader: "Selamat Datang",
      receiptFooter: null,
      moduleStock: false,
      onboardingCompleted: true,
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.name).toBe("Toko Sejahtera");
      expect(parsed.data.phone).toBeNull();
      expect(parsed.data.address).toBeNull();
      expect(parsed.data.receiptWidth).toBe(80);
      expect(parsed.data.receiptHeader).toBe("Selamat Datang");
      expect(parsed.data.receiptFooter).toBeNull();
      expect(parsed.data.moduleStock).toBe(false);
      expect(parsed.data.onboardingCompleted).toBe(true);
    }

    expect(updateTenantSettingsSchema.safeParse({}).success).toBe(false);
    expect(
      updateTenantSettingsSchema.safeParse({ receiptWidth: 72 }).success,
    ).toBe(false);
    expect(updateTenantSettingsSchema.safeParse({ name: "A" }).success).toBe(
      false,
    );
  });
});

describe("M1 registerOwnerAndTenant()", () => {
  it("atomically creates tenant, Outlet Utama, owner, userOutlets, 4 units, 2 paymentMethods, and analytics event", async () => {
    const email = makeTestEmail("register-atomic");
    const rawPassword = "OwnerPassword123!";
    const result = await registerOwnerAndTenant({
      businessName: "Kopi Nusantara Test",
      businessType: "fnb",
      timezone: "Asia/Jakarta",
      ownerName: "Andi Wijaya",
      email,
      password: rawPassword,
    });
    trackedTenantIds.add(result.tenant.id);

    expect(result.user.role).toBe("owner");
    expect(result.user.email).toBe(email);
    expect(result.user.tenantId).toBe(result.tenant.id);
    expect(result.tenant.businessType).toBe("fnb");
    expect(result.tenant.timezone).toBe("Asia/Jakarta");

    const tenantRows = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, result.tenant.id));
    expect(tenantRows).toHaveLength(1);
    expect(tenantRows[0]).toMatchObject({
      id: result.tenant.id,
      name: "Kopi Nusantara Test",
      businessType: "fnb",
      timezone: "Asia/Jakarta",
      currency: "IDR",
      receiptWidth: 58,
      moduleStock: true,
      moduleShift: true,
      moduleCustomer: false,
      moduleTax: false,
      onboardingCompleted: false,
    });

    const outletRows = await db
      .select()
      .from(outlets)
      .where(eq(outlets.tenantId, result.tenant.id));
    expect(outletRows).toHaveLength(1);
    expect(outletRows[0]).toMatchObject({
      tenantId: result.tenant.id,
      name: "Outlet Utama",
      isActive: true,
    });

    const userRows = await db
      .select()
      .from(users)
      .where(eq(users.tenantId, result.tenant.id));
    expect(userRows).toHaveLength(1);
    expect(userRows[0]).toMatchObject({
      id: result.user.id,
      tenantId: result.tenant.id,
      name: "Andi Wijaya",
      email,
      role: "owner",
      isActive: true,
    });
    await expect(
      verifyPassword(rawPassword, userRows[0].passwordHash),
    ).resolves.toBe(true);

    const userOutletRows = await db
      .select()
      .from(userOutlets)
      .where(eq(userOutlets.tenantId, result.tenant.id));
    expect(userOutletRows).toHaveLength(1);
    expect(userOutletRows[0]).toMatchObject({
      tenantId: result.tenant.id,
      userId: result.user.id,
      outletId: outletRows[0].id,
    });

    const unitRows = await db
      .select({
        name: units.name,
        symbol: units.symbol,
        allowDecimal: units.allowDecimal,
      })
      .from(units)
      .where(eq(units.tenantId, result.tenant.id))
      .orderBy(asc(units.name));
    expect(unitRows).toEqual([
      { name: "kg", symbol: "kg", allowDecimal: true },
      { name: "liter", symbol: "liter", allowDecimal: true },
      { name: "pcs", symbol: "pcs", allowDecimal: false },
      { name: "porsi", symbol: "porsi", allowDecimal: false },
    ]);

    const paymentMethodRows = await db
      .select({
        name: paymentMethods.name,
        type: paymentMethods.type,
        isActive: paymentMethods.isActive,
        requiresReference: paymentMethods.requiresReference,
        sortOrder: paymentMethods.sortOrder,
      })
      .from(paymentMethods)
      .where(eq(paymentMethods.tenantId, result.tenant.id))
      .orderBy(asc(paymentMethods.sortOrder));
    expect(paymentMethodRows).toEqual([
      {
        name: "Tunai",
        type: "cash",
        isActive: true,
        requiresReference: false,
        sortOrder: 1,
      },
      {
        name: "QRIS",
        type: "non_cash",
        isActive: true,
        requiresReference: true,
        sortOrder: 2,
      },
    ]);

    const eventRows = await db
      .select()
      .from(analyticsEvents)
      .where(eq(analyticsEvents.tenantId, result.tenant.id));
    expect(eventRows).toHaveLength(1);
    expect(eventRows[0].eventName).toBe("signup_completed");
  });

  it("throws ConflictError (409) on duplicate email without leaving partial rows", async () => {
    const { email } = await registerTrackedTenant("duplicate-email");

    let caughtError: unknown;
    try {
      await registerOwnerAndTenant({
        businessName: "Toko Duplikat",
        businessType: "retail",
        timezone: "Asia/Jakarta",
        ownerName: "Duplikat",
        email: `  ${email.toUpperCase()}  `,
        password: "Password123!",
      });
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(ConflictError);
    expect((caughtError as ConflictError).statusCode).toBe(409);
    expect((caughtError as ConflictError).code).toBe("CONFLICT");

    const matchingUsers = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email));
    expect(matchingUsers).toHaveLength(1);
  });

  it("handles concurrent duplicate email registration atomically with one ConflictError (409)", async () => {
    const email = makeTestEmail("concurrent-dup");
    const businessName = `Toko Concurrent ${runId}`;
    const payload = {
      businessName,
      businessType: "retail" as const,
      timezone: "Asia/Jakarta" as const,
      ownerName: "Owner Concurrent",
      email,
      password: "Password123!",
    };

    const outcomes = await Promise.allSettled([
      registerOwnerAndTenant(payload),
      registerOwnerAndTenant(payload),
    ]);

    const fulfilled = outcomes.filter(
      (outcome): outcome is PromiseFulfilledResult<AuthResult> =>
        outcome.status === "fulfilled",
    );
    const rejected = outcomes.filter(
      (outcome): outcome is PromiseRejectedResult =>
        outcome.status === "rejected",
    );

    for (const item of fulfilled) {
      trackedTenantIds.add(item.value.tenant.id);
    }

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictError);
    expect((rejected[0].reason as ConflictError).statusCode).toBe(409);

    const tenantRows = await db
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.name, businessName));
    expect(tenantRows).toHaveLength(1);
  });
});

describe("M1 Cross-tenant isolation", () => {
  let tenantA: { auth: AuthResult; email: string; password: string };
  let tenantB: { auth: AuthResult; email: string; password: string };
  let ctxA: TenantContext;
  let ctxB: TenantContext;
  let outletBId: string;
  let staffAId: string;
  let staffBId: string;
  let staffBEmail: string;

  beforeAll(async () => {
    tenantA = await registerTrackedTenant("iso-a", {
      businessName: "Usaha Alpha",
    });
    tenantB = await registerTrackedTenant("iso-b", {
      businessName: "Usaha Beta",
    });
    ctxA = toTenantContext(tenantA.auth);
    ctxB = toTenantContext(tenantB.auth);

    const outletsB = await listTenantOutlets(ctxB);
    outletBId = outletsB[0].id;

    const staffA = await createUser(ctxA, {
      name: "Kasir Alpha",
      email: makeTestEmail("iso-staff-a"),
      password: "Password123!",
      role: "cashier",
    });
    staffAId = staffA.id;

    staffBEmail = makeTestEmail("iso-staff-b");
    const staffB = await createUser(ctxB, {
      name: "Kasir Beta",
      email: staffBEmail,
      password: "Password123!",
      role: "cashier",
    });
    staffBId = staffB.id;
  });

  it("enforces assertSameTenant and isolates listUsers and listTenantOutlets", async () => {
    expect(() => assertSameTenant(tenantA.auth.tenant.id, ctxA)).not.toThrow();
    expect(() => assertSameTenant(tenantB.auth.tenant.id, ctxA)).toThrowError(
      ForbiddenError,
    );
    expect(() => assertSameTenant("", ctxA)).toThrowError(ForbiddenError);

    const outletsA = await listTenantOutlets(ctxA);
    expect(outletsA).toHaveLength(1);
    expect(outletsA[0].id).not.toBe(outletBId);

    const usersA = await listUsers(ctxA);
    const usersB = await listUsers(ctxB);
    expect(usersA.map((u) => u.id).sort()).toEqual(
      [tenantA.auth.user.id, staffAId].sort(),
    );
    expect(usersA.every((u) => u.tenantId === tenantA.auth.tenant.id)).toBe(
      true,
    );
    expect(usersB.map((u) => u.id).sort()).toEqual(
      [tenantB.auth.user.id, staffBId].sort(),
    );
    expect(usersB.every((u) => u.tenantId === tenantB.auth.tenant.id)).toBe(
      true,
    );
  });

  it("blocks cross-tenant createUser outlet assignment, duplicate email, and cross-tenant updateUser", async () => {
    const rejectedEmail = makeTestEmail("iso-cross-outlet");
    await expect(
      createUser(ctxA, {
        name: "Kasir Lintas Tenant",
        email: rejectedEmail,
        password: "Password123!",
        role: "cashier",
        outletIds: [outletBId],
      }),
    ).rejects.toThrowError(ValidationError);

    const rejectedRows = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, rejectedEmail));
    expect(rejectedRows).toHaveLength(0);

    await expect(
      createUser(ctxA, {
        name: "Duplikat Lintas Tenant",
        email: staffBEmail,
        password: "Password123!",
        role: "cashier",
      }),
    ).rejects.toThrowError(ConflictError);

    await expect(
      updateUser(ctxA, staffBId, { name: "Hacked Beta", isActive: false }),
    ).rejects.toThrowError(NotFoundError);

    await expect(
      updateUser(ctxA, tenantB.auth.user.id, { name: "Hacked Owner Beta" }),
    ).rejects.toThrowError(NotFoundError);

    const untouchedStaffB = (await listUsers(ctxB)).find(
      (u) => u.id === staffBId,
    );
    expect(untouchedStaffB).toMatchObject({
      name: "Kasir Beta",
      role: "cashier",
      isActive: true,
    });
  });

  it("isolates getTenantSettings and updateTenantSettings between tenants", async () => {
    const settingsA = await getTenantSettings(ctxA);
    const settingsB = await getTenantSettings(ctxB);
    expect(settingsA.id).toBe(tenantA.auth.tenant.id);
    expect(settingsB.id).toBe(tenantB.auth.tenant.id);

    await expect(
      getTenantSettings({
        tenantId: uuidv7(),
        userId: ctxA.userId,
        role: "owner",
      }),
    ).rejects.toThrowError(NotFoundError);

    const updatedA = await updateTenantSettings(
      ctxA,
      updateTenantSettingsSchema.parse({
        name: "Usaha Alpha Baru",
        receiptWidth: 80,
        moduleCustomer: true,
        phone: "081234567890",
      }),
    );
    expect(updatedA).toMatchObject({
      name: "Usaha Alpha Baru",
      receiptWidth: 80,
      moduleCustomer: true,
      phone: "081234567890",
    });

    const settingsBAfter = await getTenantSettings(ctxB);
    expect(settingsBAfter).toMatchObject({
      name: "Usaha Beta",
      receiptWidth: 58,
      moduleCustomer: false,
      phone: null,
    });
  });

  it("forbids non-owner staff from mutating users or settings while allowing read-only settings", async () => {
    const cashierCtxA: TenantContext = {
      tenantId: tenantA.auth.tenant.id,
      userId: staffAId,
      role: "cashier",
    };
    const cashierCtxB: TenantContext = {
      tenantId: tenantB.auth.tenant.id,
      userId: staffBId,
      role: "cashier",
    };

    await expect(
      createUser(cashierCtxB, {
        name: "Tidak Berwenang",
        email: makeTestEmail("iso-unauth-create"),
        password: "Password123!",
        role: "cashier",
      }),
    ).rejects.toThrowError(ForbiddenError);

    await expect(
      updateUser(cashierCtxB, staffBId, { name: "Self Cashier" }),
    ).rejects.toThrowError(ForbiddenError);

    await expect(
      updateTenantSettings(
        cashierCtxA,
        updateTenantSettingsSchema.parse({ name: "Cashier Hijack" }),
      ),
    ).rejects.toThrowError(ForbiddenError);

    await expect(listUsers(cashierCtxA)).rejects.toThrowError(ForbiddenError);
    await expect(listUsers(cashierCtxB)).rejects.toThrowError(ForbiddenError);
    await expect(listTenantOutlets(cashierCtxA)).rejects.toThrowError(
      ForbiddenError,
    );
    await expect(listTenantOutlets(cashierCtxB)).rejects.toThrowError(
      ForbiddenError,
    );

    const settingsReadByCashier = await getTenantSettings(cashierCtxA);
    expect(settingsReadByCashier.id).toBe(tenantA.auth.tenant.id);
  });
});

describe("M1 RBAC permission matrix & owner self-protection", () => {
  it("enforces exact RBAC permission matrix across owner and cashier", () => {
    const expectedByRole: Record<UserRole, ReadonlySet<Permission>> = {
      owner: new Set<Permission>(PERMISSIONS),
      cashier: new Set<Permission>([
        "dashboard:view",
        "pos:operate",
        "shift:manage",
        "items:view",
        "sales:read",
        "settings:read",
      ]),
    };

    for (const role of ["owner", "cashier"] as const) {
      for (const permission of PERMISSIONS) {
        expect(canAccess(role, permission)).toBe(
          expectedByRole[role].has(permission),
        );
      }
    }

    expect(canAccess("manager" as UserRole, "dashboard:view")).toBe(false);
    expect(canAccess("unknown" as UserRole, "dashboard:view")).toBe(false);
  });

  it("blocks deactivating or demoting owner while allowing owner rename and staff management", async () => {
    const { auth } = await registerTrackedTenant("owner-protection");
    const ownerCtx = toTenantContext(auth);

    await expect(
      updateUser(ownerCtx, auth.user.id, { isActive: false }),
    ).rejects.toThrowError(ValidationError);

    await expect(
      updateUser(ownerCtx, auth.user.id, { role: "cashier" }),
    ).rejects.toThrowError(ValidationError);

    const ownerAfterBlocked = await db
      .select({ role: users.role, isActive: users.isActive })
      .from(users)
      .where(eq(users.id, auth.user.id));
    expect(ownerAfterBlocked).toEqual([{ role: "owner", isActive: true }]);

    const renamedOwner = await updateUser(ownerCtx, auth.user.id, {
      name: "Pemilik Baru",
    });
    expect(renamedOwner.name).toBe("Pemilik Baru");
    expect(renamedOwner.role).toBe("owner");
    expect(renamedOwner.isActive).toBe(true);

    const staff = await createUser(ownerCtx, {
      name: "Staf Awal",
      email: makeTestEmail("owner-protect-staff"),
      password: "Password123!",
      role: "cashier",
    });

    const updatedStaff = await updateUser(ownerCtx, staff.id, {
      name: "Staf Nonaktif",
      role: "cashier",
      isActive: false,
    });
    expect(updatedStaff.name).toBe("Staf Nonaktif");
    expect(updatedStaff.role).toBe("cashier");
    expect(updatedStaff.isActive).toBe(false);

    const reactivatedStaff = await updateUser(ownerCtx, staff.id, {
      isActive: true,
    });
    expect(reactivatedStaff.isActive).toBe(true);
  });
});

describe("M1 Login rate limiting", () => {
  it("locks on 5th consecutive failed attempt, isolates by email+IP, and resets cleanly", async () => {
    const email = makeTestEmail("rate-limit");
    const ipPrimary = "203.0.113.10";
    const ipOther = "203.0.113.11";

    expect(await checkLoginRateLimit(email, ipPrimary)).toEqual({
      allowed: true,
    });

    for (let attempt = 1; attempt < MAX_LOGIN_ATTEMPTS; attempt++) {
      const recorded = await recordFailedLogin(email, ipPrimary);
      expect(recorded).toEqual({ attempts: attempt, locked: false });
      expect(await checkLoginRateLimit(email, ipPrimary)).toEqual({
        allowed: true,
      });
    }

    const fifth = await recordFailedLogin(email, ipPrimary);
    expect(fifth.attempts).toBe(MAX_LOGIN_ATTEMPTS);
    expect(fifth.locked).toBe(true);
    expect(fifth.retryAfterSeconds).toBeGreaterThan(0);

    const blocked = await checkLoginRateLimit(
      `  ${email.toUpperCase()}  `,
      ipPrimary,
    );
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    // Different IP stays unaffected
    expect(await checkLoginRateLimit(email, ipOther)).toEqual({
      allowed: true,
    });

    // Subsequent attempt while locked keeps locked state
    const sixth = await recordFailedLogin(email, ipPrimary);
    expect(sixth.locked).toBe(true);
    expect(sixth.attempts).toBe(MAX_LOGIN_ATTEMPTS);

    // Resetting clears the lock and restarts count at 1 on next failure
    await resetLoginRateLimit(email, ipPrimary);
    expect(await checkLoginRateLimit(email, ipPrimary)).toEqual({
      allowed: true,
    });

    const afterReset = await recordFailedLogin(email, ipPrimary);
    expect(afterReset).toEqual({ attempts: 1, locked: false });
  });

  it("resets rate limit on successful authenticateUser and throws RateLimitError (429) once locked", async () => {
    const { email, password, auth } = await registerTrackedTenant("auth-rate");
    const ip = "198.51.100.25";

    // 4 failed attempts leave account unlocked
    for (let i = 0; i < MAX_LOGIN_ATTEMPTS - 1; i++) {
      await expect(
        authenticateUser({ email, password: "WrongPassword!" }, ip),
      ).rejects.toThrowError(AuthError);
    }

    // Successful login resets failed-attempt counter
    const loginSuccess = await authenticateUser({ email, password }, ip);
    expect(loginSuccess.user.id).toBe(auth.user.id);

    // Confirm counter was reset: 1 failed attempt should not lock
    await expect(
      authenticateUser({ email, password: "WrongPassword!" }, ip),
    ).rejects.toThrowError(AuthError);
    expect(await checkLoginRateLimit(email, ip)).toEqual({ allowed: true });

    // Remaining 4 consecutive failures trigger lockout on 5th total failure
    for (let i = 1; i < MAX_LOGIN_ATTEMPTS; i++) {
      await expect(
        authenticateUser({ email, password: "WrongPassword!" }, ip),
      ).rejects.toThrowError(AuthError);
    }
    expect((await checkLoginRateLimit(email, ip)).allowed).toBe(false);

    // Locked account rejects with RateLimitError (429) even with correct password
    let rateLimitErr: unknown;
    try {
      await authenticateUser({ email, password }, ip);
    } catch (error) {
      rateLimitErr = error;
    }
    expect(rateLimitErr).toBeInstanceOf(RateLimitError);
    expect((rateLimitErr as RateLimitError).statusCode).toBe(429);
    expect((rateLimitErr as RateLimitError).retryAfterSeconds).toBeGreaterThan(
      0,
    );

    // Deactivated staff user cannot authenticate even with valid password
    const ownerCtx = toTenantContext(auth);
    const staffEmail = makeTestEmail("auth-inactive-staff");
    const staffPassword = "StaffPassword123!";
    const staff = await createUser(ownerCtx, {
      name: "Kasir Nonaktif",
      email: staffEmail,
      password: staffPassword,
      role: "cashier",
    });
    await updateUser(ownerCtx, staff.id, { isActive: false });

    await expect(
      authenticateUser({ email: staffEmail, password: staffPassword }, ip),
    ).rejects.toThrowError(ForbiddenError);
  });

  it("enforces atomic lockout under concurrent bursts and global per-email IP-spoofing protection", async () => {
    const { email, password, auth } = await registerTrackedTenant(
      "atomic-burst",
    );
    const burstIp = "203.0.113.77";

    // Fire 10 concurrent bad-password logins: at most 5 reach bcrypt (AuthError), rest fail with 429.
    const burstResults = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        authenticateUser({ email, password: "WrongPassword!" }, burstIp),
      ),
    );
    const authErrors = burstResults.filter(
      (res) => res.status === "rejected" && res.reason instanceof AuthError,
    );
    const rateLimitErrors = burstResults.filter(
      (res) =>
        res.status === "rejected" && res.reason instanceof RateLimitError,
    );
    expect(authErrors.length).toBe(MAX_LOGIN_ATTEMPTS);
    expect(rateLimitErrors.length).toBe(10 - MAX_LOGIN_ATTEMPTS);

    // Clear IP1 lock and test global per-email cap (15 attempts across distinct IPs).
    await resetLoginRateLimit(email, burstIp);

    const spoofedIps = [
      "198.51.100.1",
      "198.51.100.2",
      "198.51.100.3",
      "198.51.100.4",
    ];
    let totalSent = 0;
    for (const spoofIp of spoofedIps) {
      const attemptsForIp =
        totalSent + (MAX_LOGIN_ATTEMPTS - 1) <= MAX_GLOBAL_LOGIN_ATTEMPTS
          ? MAX_LOGIN_ATTEMPTS - 1
          : MAX_GLOBAL_LOGIN_ATTEMPTS - totalSent;
      for (let i = 0; i < attemptsForIp; i++) {
        await expect(
          authenticateUser({ email, password: "WrongPassword!" }, spoofIp),
        ).rejects.toThrowError(AuthError);
        totalSent++;
      }
    }
    expect(totalSent).toBe(MAX_GLOBAL_LOGIN_ATTEMPTS);

    // 16th attempt from a brand-new IP is still blocked by the global per-email lock.
    await expect(
      authenticateUser({ email, password }, "198.51.100.99"),
    ).rejects.toThrowError(RateLimitError);

    // Resetting clears both IP and global buckets so legitimate login succeeds.
    await resetLoginRateLimit(email, "198.51.100.99");
    const recovered = await authenticateUser(
      { email, password },
      "198.51.100.99",
    );
    expect(recovered.user.id).toBe(auth.user.id);
  });

  it("enforces registration rate limit of 5 attempts per hour per IP", async () => {
    const testIp = `203.0.113.${Math.floor(Math.random() * 200) + 20}`;
    const otherIp = `203.0.114.${Math.floor(Math.random() * 200) + 20}`;
    trackedRegisterIps.add(testIp);
    trackedRegisterIps.add(otherIp);

    for (let i = 0; i < MAX_REGISTER_ATTEMPTS; i++) {
      expect(await checkRegisterRateLimit(testIp)).toEqual({ allowed: true });
    }

    const blocked = await checkRegisterRateLimit(testIp);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    expect(await checkRegisterRateLimit(otherIp)).toEqual({ allowed: true });
  });
});

describe("M1 Security hardening helpers (JWT claims, AUTH_SECRET, IP, Origin, Content-Type)", () => {
  it("signs and verifies JWT with jti, iss, aud and rejects weak or placeholder AUTH_SECRET", async () => {
    const token = await signSessionToken({
      userId: uuidv7(),
      tenantId: uuidv7(),
      role: "owner",
    });
    const verified = await verifySessionToken(token);
    expect(verified).not.toBeNull();
    expect(verified?.jti).toBeTruthy();

    const originalSecret = process.env.AUTH_SECRET;
    try {
      process.env.AUTH_SECRET = "replace-with-64-char-hex-secret";
      await expect(
        signSessionToken({
          userId: uuidv7(),
          tenantId: uuidv7(),
          role: "owner",
        }),
      ).rejects.toThrow();

      process.env.AUTH_SECRET = "too-short-secret";
      await expect(
        signSessionToken({
          userId: uuidv7(),
          tenantId: uuidv7(),
          role: "owner",
        }),
      ).rejects.toThrow();
    } finally {
      process.env.AUTH_SECRET = originalSecret;
    }
  });

  it("extracts client IP safely according to TRUSTED_PROXY_COUNT and validates with isIP", () => {
    const originalProxyCount = process.env.TRUSTED_PROXY_COUNT;
    try {
      delete process.env.TRUSTED_PROXY_COUNT;
      const spoofedReq = new NextRequest("http://localhost:3000/api/auth/login", {
        headers: {
          "x-forwarded-for": "1.2.3.4",
          "x-real-ip": "5.6.7.8",
        },
      });
      expect(extractClientIp(spoofedReq)).toBe(UNVERIFIED_DIRECT_IP);

      process.env.TRUSTED_PROXY_COUNT = "1";
      const proxiedReq = new NextRequest("http://localhost:3000/api/auth/login", {
        headers: {
          "x-forwarded-for": "9.9.9.9, 203.0.113.55",
        },
      });
      expect(extractClientIp(proxiedReq)).toBe("203.0.113.55");

      const invalidIpReq = new NextRequest("http://localhost:3000/api/auth/login", {
        headers: {
          "x-forwarded-for": "not-an-ip",
        },
      });
      expect(extractClientIp(invalidIpReq)).toBe(UNVERIFIED_DIRECT_IP);

      process.env.TRUSTED_PROXY_COUNT = "0";
      const untrustedMetaReq = new NextRequest(
        "http://localhost:3000/api/auth/login",
        {
          headers: {
            "x-forwarded-for": "1.2.3.4",
            "x-real-ip": "5.6.7.8",
            "user-agent": "BagitaMetaTest/1.0",
          },
        },
      );
      expect(extractRequestAuditMeta(untrustedMetaReq)).toEqual({
        ipAddress: UNVERIFIED_DIRECT_IP,
        userAgent: "BagitaMetaTest/1.0",
      });

      process.env.TRUSTED_PROXY_COUNT = "1";
      const trustedMetaReq = new NextRequest(
        "http://localhost:3000/api/auth/login",
        {
          headers: {
            "x-forwarded-for": "1.2.3.4, 198.51.100.77",
            "user-agent": "BagitaProxyTest/2.0",
          },
        },
      );
      expect(extractRequestAuditMeta(trustedMetaReq)).toEqual({
        ipAddress: "198.51.100.77",
        userAgent: "BagitaProxyTest/2.0",
      });

      const missingAgentReq = new NextRequest(
        "http://localhost:3000/api/auth/login",
        {
          headers: {
            "x-forwarded-for": "198.51.100.77",
          },
        },
      );
      expect(extractRequestAuditMeta(missingAgentReq)).toEqual({
        ipAddress: "198.51.100.77",
        userAgent: null,
      });

      expect(formatAuditIpLabel(null)).toBe("-");
      expect(formatAuditIpLabel(undefined)).toBe("-");
      expect(formatAuditIpLabel("")).toBe("-");
      expect(formatAuditIpLabel("   ")).toBe("-");
      expect(formatAuditIpLabel("unverified-direct")).toBe("Koneksi langsung");
      expect(formatAuditIpLabel(" unverified-direct ")).toBe(
        "Koneksi langsung",
      );
      expect(formatAuditIpLabel("203.0.113.42")).toBe("203.0.113.42");
      expect(formatAuditIpLabel("2001:db8::1")).toBe("2001:db8::1");
    } finally {
      if (originalProxyCount === undefined) {
        delete process.env.TRUSTED_PROXY_COUNT;
      } else {
        process.env.TRUSTED_PROXY_COUNT = originalProxyCount;
      }
    }
  });

  it("enforces Content-Type application/json and same-origin request headers", async () => {
    const wrongContentTypeReq = new NextRequest("http://localhost:3000/api/users", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ email: "a@b.com", password: "x" }),
    });
    await expect(
      parseJsonBody(wrongContentTypeReq, loginSchema),
    ).rejects.toThrowError(ValidationError);

    const sameOriginReq = new NextRequest("http://localhost:3000/api/users", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "sec-fetch-site": "same-origin",
      },
    });
    expect(() => assertSameOriginRequest(sameOriginReq)).not.toThrow();

    const crossOriginReq = new NextRequest("http://localhost:3000/api/users", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "https://evil.example",
      },
    });
    expect(() => assertSameOriginRequest(crossOriginReq)).toThrowError(
      ForbiddenError,
    );

    const nullOriginReq = new NextRequest("http://localhost:3000/api/users", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "null",
      },
    });
    expect(() => assertSameOriginRequest(nullOriginReq)).toThrowError(
      ForbiddenError,
    );

    const missingHeadersReq = new NextRequest("http://localhost:3000/api/users", {
      method: "POST",
      headers: { host: "localhost:3000" },
    });
    expect(() => assertSameOriginRequest(missingHeadersReq)).toThrowError(
      ForbiddenError,
    );
  });
});
