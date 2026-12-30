import { and, desc, eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { v7 as uuidv7 } from "uuid";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POST as postChangePasswordRoute } from "@/app/api/auth/change-password/route";
import { POST as postResetPasswordRoute } from "@/app/api/users/[id]/reset-password/route";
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
import {
  ForbiddenError,
  NotFoundError,
  RateLimitError,
  ValidationError,
} from "@/lib/auth/errors";
import { verifyPassword } from "@/lib/auth/password";
import {
  checkLoginRateLimit,
  GLOBAL_IP_SCOPE,
  MAX_LOGIN_ATTEMPTS,
} from "@/lib/auth/rate-limit";
import {
  revokeUserSessions,
  SESSION_COOKIE_NAME,
  signSessionToken,
} from "@/lib/auth/session";
import {
  changePasswordSchema,
  resetUserPasswordSchema,
} from "@/lib/validators/auth";
import {
  authenticateUser,
  changeOwnPassword,
  registerOwnerAndTenant,
  type AuthResult,
} from "@/services/auth.service";
import type { TenantContext } from "@/services/tenant-context";
import {
  createUser,
  resetCashierPassword,
  type StaffUserDto,
} from "@/services/user.service";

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

const MANAGED_ENV_KEYS = ["APP_ORIGIN"] as const;
type ManagedEnvKey = (typeof MANAGED_ENV_KEYS)[number];

const initialEnv = new Map<ManagedEnvKey, string | undefined>();
for (const key of MANAGED_ENV_KEYS) {
  initialEnv.set(key, process.env[key]);
}

const TEST_ORIGIN = "http://localhost:3000";
const CROSS_ORIGIN = "https://evil.example";
const TEST_HOST = "localhost:3000";
const TEST_CLIENT_IP = "203.0.113.42";
const TEST_USER_AGENT = "BagitaPasswordTest/1.0";
const SESSION_TTL_MS = 3600 * 1000;
const MAX_PASSWORD_UTF8_BYTES = 72;
const DEFAULT_OWNER_PASSWORD = "OwnerPassword123!";
const DEFAULT_CASHIER_PASSWORD = "CashierPassword123!";
const NEW_PASSWORD = "NewStrongPassword456!";
const WRONG_PASSWORD = "WrongPassword999!";
const SENSITIVE_KEY_PATTERN = /password|hash/i;

const runId = uuidv7();
const trackedTenantIds = new Set<string>();
const trackedEmails = new Set<string>();
const trackedUserIds = new Set<string>();

function restoreManagedEnv(): void {
  for (const key of MANAGED_ENV_KEYS) {
    const previous = initialEnv.get(key);
    if (previous === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = previous;
    }
  }
}

function makeTestEmail(label: string): string {
  const email = `m6-password-${runId}-${label}@example.test`.toLowerCase();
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

function toStaffContext(staff: StaffUserDto): TenantContext {
  return {
    tenantId: staff.tenantId,
    userId: staff.id,
    role: staff.role,
  };
}

function makeChangePasswordKey(userId: string): string {
  return `change_password:${userId}`;
}

async function registerTrackedTenant(
  label: string,
  password = DEFAULT_OWNER_PASSWORD,
): Promise<{
  auth: AuthResult;
  ctx: TenantContext;
  email: string;
  password: string;
}> {
  const email = makeTestEmail(label);
  const auth = await registerOwnerAndTenant({
    businessName: `Toko Sandi ${label}`,
    businessType: "retail",
    timezone: "Asia/Jakarta",
    ownerName: `Owner ${label}`,
    email,
    password,
  });
  trackedTenantIds.add(auth.tenant.id);
  trackedUserIds.add(auth.user.id);
  return { auth, ctx: toTenantContext(auth), email, password };
}

async function createTrackedCashier(
  ownerCtx: TenantContext,
  label: string,
  password = DEFAULT_CASHIER_PASSWORD,
): Promise<{
  staff: StaffUserDto;
  ctx: TenantContext;
  email: string;
  password: string;
}> {
  const email = makeTestEmail(`cashier-${label}`);
  const staff = await createUser(ownerCtx, {
    name: `Kasir ${label}`,
    email,
    password,
    role: "cashier",
  });
  trackedUserIds.add(staff.id);
  return { staff, ctx: toStaffContext(staff), email, password };
}

async function createSession(
  ctx: TenantContext,
): Promise<{ jti: string; token: string }> {
  const jti = uuidv7();
  await db.insert(userSessions).values({
    id: jti,
    tenantId: ctx.tenantId,
    userId: ctx.userId,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
    revokedAt: null,
  });
  const token = await signSessionToken({
    userId: ctx.userId,
    tenantId: ctx.tenantId,
    role: ctx.role,
    jti,
  });
  return { jti, token };
}

function makeJsonRequest(
  url: string,
  body: Record<string, unknown>,
  options?: {
    sessionToken?: string;
    origin?: string;
    secFetchSite?: string;
  },
): NextRequest {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    host: TEST_HOST,
    origin: options?.origin ?? TEST_ORIGIN,
    "sec-fetch-site": options?.secFetchSite ?? "same-origin",
  };
  if (options?.sessionToken) {
    headers.cookie = `${SESSION_COOKIE_NAME}=${options.sessionToken}`;
  }
  return new NextRequest(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function getUserPasswordHash(
  tenantId: string,
  userId: string,
): Promise<string> {
  const [row] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(and(eq(users.tenantId, tenantId), eq(users.id, userId)))
    .limit(1);
  if (!row) {
    throw new Error(`Test user ${userId} not found`);
  }
  return row.passwordHash;
}

async function getSessionRevokedMap(
  sessionIds: string[],
): Promise<Map<string, Date | null>> {
  const rows = await db
    .select({
      id: userSessions.id,
      revokedAt: userSessions.revokedAt,
    })
    .from(userSessions)
    .where(inArray(userSessions.id, sessionIds));
  return new Map(rows.map((row) => [row.id, row.revokedAt]));
}

function collectObjectKeys(value: unknown, keys: string[]): void {
  if (value === null || typeof value !== "object") {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectObjectKeys(item, keys);
    }
    return;
  }
  for (const [key, nested] of Object.entries(value)) {
    keys.push(key);
    collectObjectKeys(nested, keys);
  }
}

function expectNoSensitiveAuditData(
  row: {
    beforeValue: Record<string, unknown> | null;
    afterValue: Record<string, unknown> | null;
  },
  secrets: string[],
): void {
  const serialized = JSON.stringify({
    beforeValue: row.beforeValue,
    afterValue: row.afterValue,
  });
  for (const secret of secrets) {
    expect(serialized).not.toContain(secret);
  }

  const keys: string[] = [];
  collectObjectKeys(row.beforeValue, keys);
  collectObjectKeys(row.afterValue, keys);
  for (const key of keys) {
    expect(key).not.toMatch(SENSITIVE_KEY_PATTERN);
  }
}

beforeEach(() => {
  process.env.APP_ORIGIN = TEST_ORIGIN;
  cookieState.sessionToken = undefined;
});

afterEach(() => {
  cookieState.sessionToken = undefined;
  restoreManagedEnv();
});

afterAll(async () => {
  try {
    const emailList = Array.from(trackedEmails);
    if (emailList.length > 0) {
      const orphanedUsers = await db
        .select({ id: users.id, tenantId: users.tenantId })
        .from(users)
        .where(inArray(users.email, emailList));
      for (const row of orphanedUsers) {
        trackedTenantIds.add(row.tenantId);
        trackedUserIds.add(row.id);
      }
    }

    const tenantIdList = Array.from(trackedTenantIds);
    if (tenantIdList.length > 0) {
      // Kumpulkan seluruh userId di bawah tenant uji agar bucket rate limit
      // change_password:<userId> ikut bersih walau ada test gagal di tengah jalan.
      const tenantUsers = await db
        .select({ id: users.id })
        .from(users)
        .where(inArray(users.tenantId, tenantIdList));
      for (const row of tenantUsers) {
        trackedUserIds.add(row.id);
      }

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

    const loginAttemptKeys = new Set<string>(emailList);
    for (const userId of trackedUserIds) {
      loginAttemptKeys.add(makeChangePasswordKey(userId));
    }
    const keyList = Array.from(loginAttemptKeys);
    if (keyList.length > 0) {
      await db
        .delete(loginAttempts)
        .where(inArray(loginAttempts.email, keyList));
    }
  } finally {
    await pool.end();
  }
});

describe("Password management Zod validators", () => {
  it("accepts valid inputs including exact 72-byte UTF-8 ASCII and emoji passwords", () => {
    const exact72Ascii = "a".repeat(MAX_PASSWORD_UTF8_BYTES);
    const exact72Emoji = "😀".repeat(18);

    expect(
      changePasswordSchema.safeParse({
        currentPassword: DEFAULT_OWNER_PASSWORD,
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      }).success,
    ).toBe(true);
    expect(
      changePasswordSchema.safeParse({
        currentPassword: DEFAULT_OWNER_PASSWORD,
        newPassword: exact72Ascii,
        confirmPassword: exact72Ascii,
      }).success,
    ).toBe(true);
    expect(
      changePasswordSchema.safeParse({
        currentPassword: DEFAULT_OWNER_PASSWORD,
        newPassword: exact72Emoji,
        confirmPassword: exact72Emoji,
      }).success,
    ).toBe(true);

    expect(
      resetUserPasswordSchema.safeParse({
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      }).success,
    ).toBe(true);
    expect(
      resetUserPasswordSchema.safeParse({
        newPassword: exact72Emoji,
        confirmPassword: exact72Emoji,
      }).success,
    ).toBe(true);
  });

  it("rejects short passwords, >72 UTF-8 bytes, mismatches, and same-as-current passwords", () => {
    const over72Ascii = "a".repeat(MAX_PASSWORD_UTF8_BYTES + 1);
    const over72Emoji = "😀".repeat(19);
    const over72Accented = "é".repeat(37);

    for (const badPassword of [
      "short7!",
      over72Ascii,
      over72Emoji,
      over72Accented,
    ]) {
      expect(
        changePasswordSchema.safeParse({
          currentPassword: DEFAULT_OWNER_PASSWORD,
          newPassword: badPassword,
          confirmPassword: badPassword,
        }).success,
      ).toBe(false);
      expect(
        resetUserPasswordSchema.safeParse({
          newPassword: badPassword,
          confirmPassword: badPassword,
        }).success,
      ).toBe(false);
    }

    expect(
      changePasswordSchema.safeParse({
        currentPassword: DEFAULT_OWNER_PASSWORD,
        newPassword: NEW_PASSWORD,
        confirmPassword: `${NEW_PASSWORD}!`,
      }).success,
    ).toBe(false);
    expect(
      resetUserPasswordSchema.safeParse({
        newPassword: NEW_PASSWORD,
        confirmPassword: `${NEW_PASSWORD}!`,
      }).success,
    ).toBe(false);

    expect(
      changePasswordSchema.safeParse({
        currentPassword: DEFAULT_OWNER_PASSWORD,
        newPassword: DEFAULT_OWNER_PASSWORD,
        confirmPassword: DEFAULT_OWNER_PASSWORD,
      }).success,
    ).toBe(false);
    expect(
      changePasswordSchema.safeParse({
        currentPassword: "",
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      }).success,
    ).toBe(false);
    expect(
      changePasswordSchema.safeParse({
        currentPassword: over72Emoji,
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      }).success,
    ).toBe(false);
  });
});

describe("Password management services & MySQL integration", () => {
  it("rejects wrong currentPassword without changing hash or revoking sessions", async () => {
    const { ctx, password } = await registerTrackedTenant("wrong-current");
    const currentSession = await createSession(ctx);
    const otherSession = await createSession(ctx);
    const originalHash = await getUserPasswordHash(ctx.tenantId, ctx.userId);

    let caughtError: unknown;
    try {
      await changeOwnPassword(
        ctx,
        currentSession.jti,
        {
          currentPassword: WRONG_PASSWORD,
          newPassword: NEW_PASSWORD,
          confirmPassword: NEW_PASSWORD,
        },
        TEST_CLIENT_IP,
      );
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(ValidationError);
    expect((caughtError as ValidationError).statusCode).toBe(400);

    const hashAfter = await getUserPasswordHash(ctx.tenantId, ctx.userId);
    expect(hashAfter).toBe(originalHash);
    await expect(verifyPassword(password, hashAfter)).resolves.toBe(true);

    const revokedMap = await getSessionRevokedMap([
      currentSession.jti,
      otherSession.jti,
    ]);
    expect(revokedMap.get(currentSession.jti)).toBeNull();
    expect(revokedMap.get(otherSession.jti)).toBeNull();
  });

  it("rate-limits changeOwnPassword in a separate bucket from login", async () => {
    const { ctx, email, password } = await registerTrackedTenant("rate-limit");
    const currentSession = await createSession(ctx);
    const rateLimitKey = makeChangePasswordKey(ctx.userId);

    for (let attempt = 0; attempt < MAX_LOGIN_ATTEMPTS; attempt++) {
      await expect(
        changeOwnPassword(
          ctx,
          currentSession.jti,
          {
            currentPassword: WRONG_PASSWORD,
            newPassword: NEW_PASSWORD,
            confirmPassword: NEW_PASSWORD,
          },
          TEST_CLIENT_IP,
        ),
      ).rejects.toThrowError(ValidationError);
    }

    let rateLimitError: unknown;
    try {
      await changeOwnPassword(
        ctx,
        currentSession.jti,
        {
          currentPassword: password,
          newPassword: NEW_PASSWORD,
          confirmPassword: NEW_PASSWORD,
        },
        TEST_CLIENT_IP,
      );
    } catch (error) {
      rateLimitError = error;
    }

    expect(rateLimitError).toBeInstanceOf(RateLimitError);
    expect((rateLimitError as RateLimitError).statusCode).toBe(429);
    expect((rateLimitError as RateLimitError).retryAfterSeconds).toBeGreaterThan(
      0,
    );

    const bucketRows = await db
      .select({
        ipAddress: loginAttempts.ipAddress,
        attempts: loginAttempts.attempts,
        lockedUntil: loginAttempts.lockedUntil,
      })
      .from(loginAttempts)
      .where(eq(loginAttempts.email, rateLimitKey));
    const ipRow = bucketRows.find((row) => row.ipAddress === TEST_CLIENT_IP);
    const globalRow = bucketRows.find(
      (row) => row.ipAddress === GLOBAL_IP_SCOPE,
    );
    expect(ipRow?.attempts).toBe(MAX_LOGIN_ATTEMPTS);
    expect(ipRow?.lockedUntil).not.toBeNull();
    expect(globalRow?.attempts).toBe(MAX_LOGIN_ATTEMPTS);

    // Ember rate limit login normal tidak boleh ikut terkunci oleh form ganti kata sandi.
    const loginLimitCheck = await checkLoginRateLimit(email, TEST_CLIENT_IP);
    expect(loginLimitCheck).toEqual({ allowed: true });

    const loginResult = await authenticateUser({ email, password }, TEST_CLIENT_IP);
    expect(loginResult.user.id).toBe(ctx.userId);
  });

  it("changes own password, revokes other sessions, keeps current session, resets rate limit, and logs safe audit", async () => {
    const { ctx, password } = await registerTrackedTenant("change-happy");
    const currentSession = await createSession(ctx);
    const otherSessionOne = await createSession(ctx);
    const otherSessionTwo = await createSession(ctx);
    const oldHash = await getUserPasswordHash(ctx.tenantId, ctx.userId);
    const rateLimitKey = makeChangePasswordKey(ctx.userId);

    // Isi penghitung gagal terlebih dahulu agar reset bucket saat sukses benar-benar teruji.
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(
        changeOwnPassword(
          ctx,
          currentSession.jti,
          {
            currentPassword: WRONG_PASSWORD,
            newPassword: NEW_PASSWORD,
            confirmPassword: NEW_PASSWORD,
          },
          TEST_CLIENT_IP,
        ),
      ).rejects.toThrowError(ValidationError);
    }

    const result = await changeOwnPassword(
      {
        ...ctx,
        auditMeta: {
          ipAddress: TEST_CLIENT_IP,
          userAgent: TEST_USER_AGENT,
        },
      },
      currentSession.jti,
      {
        currentPassword: password,
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      },
      TEST_CLIENT_IP,
    );

    expect(result).toEqual({ revokedOtherSessions: 2 });

    const newHash = await getUserPasswordHash(ctx.tenantId, ctx.userId);
    expect(newHash).not.toBe(oldHash);
    await expect(verifyPassword(NEW_PASSWORD, newHash)).resolves.toBe(true);
    await expect(verifyPassword(password, newHash)).resolves.toBe(false);

    const revokedMap = await getSessionRevokedMap([
      currentSession.jti,
      otherSessionOne.jti,
      otherSessionTwo.jti,
    ]);
    expect(revokedMap.get(currentSession.jti)).toBeNull();
    expect(revokedMap.get(otherSessionOne.jti)).not.toBeNull();
    expect(revokedMap.get(otherSessionTwo.jti)).not.toBeNull();

    const remainingAttempts = await db
      .select({ id: loginAttempts.id })
      .from(loginAttempts)
      .where(eq(loginAttempts.email, rateLimitKey));
    expect(remainingAttempts).toHaveLength(0);

    const [auditRow] = await db
      .select({
        action: auditLogs.action,
        entityType: auditLogs.entityType,
        entityId: auditLogs.entityId,
        actorId: auditLogs.actorId,
        ipAddress: auditLogs.ipAddress,
        userAgent: auditLogs.userAgent,
        beforeValue: auditLogs.beforeValue,
        afterValue: auditLogs.afterValue,
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, ctx.tenantId),
          eq(auditLogs.action, "user_password_changed"),
        ),
      )
      .orderBy(desc(auditLogs.id))
      .limit(1);

    expect(auditRow).toBeDefined();
    expect(auditRow).toMatchObject({
      action: "user_password_changed",
      entityType: "user",
      entityId: ctx.userId,
      actorId: ctx.userId,
      ipAddress: TEST_CLIENT_IP,
      userAgent: TEST_USER_AGENT,
      beforeValue: null,
      afterValue: { revokedOtherSessions: 2 },
    });
    expectNoSensitiveAuditData(auditRow, [
      password,
      NEW_PASSWORD,
      oldHash,
      newHash,
    ]);
  });

  it("enforces RBAC, tenant isolation, and self-reset block on resetCashierPassword", async () => {
    const ownerA = await registerTrackedTenant("reset-guard-a");
    const ownerB = await registerTrackedTenant("reset-guard-b");
    const cashierA = await createTrackedCashier(ownerA.ctx, "guard-a");
    const originalCashierHash = await getUserPasswordHash(
      ownerA.ctx.tenantId,
      cashierA.staff.id,
    );

    let cashierError: unknown;
    try {
      await resetCashierPassword(cashierA.ctx, cashierA.staff.id, {
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      });
    } catch (error) {
      cashierError = error;
    }
    expect(cashierError).toBeInstanceOf(ForbiddenError);
    expect((cashierError as ForbiddenError).statusCode).toBe(403);

    let crossTenantError: unknown;
    try {
      await resetCashierPassword(ownerB.ctx, cashierA.staff.id, {
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      });
    } catch (error) {
      crossTenantError = error;
    }
    expect(crossTenantError).toBeInstanceOf(NotFoundError);
    expect((crossTenantError as NotFoundError).statusCode).toBe(404);

    let selfResetError: unknown;
    try {
      await resetCashierPassword(ownerA.ctx, ownerA.ctx.userId, {
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      });
    } catch (error) {
      selfResetError = error;
    }
    expect(selfResetError).toBeInstanceOf(ValidationError);
    expect((selfResetError as ValidationError).statusCode).toBe(400);

    const hashAfterDenied = await getUserPasswordHash(
      ownerA.ctx.tenantId,
      cashierA.staff.id,
    );
    expect(hashAfterDenied).toBe(originalCashierHash);
  });

  it("resets cashier password, revokes all cashier sessions, and logs safe audit", async () => {
    const owner = await registerTrackedTenant("reset-happy");
    const cashier = await createTrackedCashier(owner.ctx, "happy");
    const cashierSessionOne = await createSession(cashier.ctx);
    const cashierSessionTwo = await createSession(cashier.ctx);
    const oldCashierHash = await getUserPasswordHash(
      owner.ctx.tenantId,
      cashier.staff.id,
    );

    const result = await resetCashierPassword(
      {
        ...owner.ctx,
        auditMeta: {
          ipAddress: TEST_CLIENT_IP,
          userAgent: TEST_USER_AGENT,
        },
      },
      cashier.staff.id,
      {
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      },
    );

    expect(result).toEqual({
      revokedSessions: 2,
      targetName: cashier.staff.name,
    });

    const newCashierHash = await getUserPasswordHash(
      owner.ctx.tenantId,
      cashier.staff.id,
    );
    expect(newCashierHash).not.toBe(oldCashierHash);
    await expect(verifyPassword(NEW_PASSWORD, newCashierHash)).resolves.toBe(
      true,
    );
    await expect(
      verifyPassword(cashier.password, newCashierHash),
    ).resolves.toBe(false);

    const revokedMap = await getSessionRevokedMap([
      cashierSessionOne.jti,
      cashierSessionTwo.jti,
    ]);
    expect(revokedMap.get(cashierSessionOne.jti)).not.toBeNull();
    expect(revokedMap.get(cashierSessionTwo.jti)).not.toBeNull();

    const [auditRow] = await db
      .select({
        action: auditLogs.action,
        entityType: auditLogs.entityType,
        entityId: auditLogs.entityId,
        actorId: auditLogs.actorId,
        ipAddress: auditLogs.ipAddress,
        userAgent: auditLogs.userAgent,
        beforeValue: auditLogs.beforeValue,
        afterValue: auditLogs.afterValue,
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, owner.ctx.tenantId),
          eq(auditLogs.action, "user_password_reset"),
        ),
      )
      .orderBy(desc(auditLogs.id))
      .limit(1);

    expect(auditRow).toBeDefined();
    expect(auditRow).toMatchObject({
      action: "user_password_reset",
      entityType: "user",
      entityId: cashier.staff.id,
      actorId: owner.ctx.userId,
      ipAddress: TEST_CLIENT_IP,
      userAgent: TEST_USER_AGENT,
      beforeValue: null,
      afterValue: {
        targetName: cashier.staff.name,
        targetEmail: cashier.email,
        revokedSessions: 2,
      },
    });
    expectNoSensitiveAuditData(auditRow, [
      cashier.password,
      NEW_PASSWORD,
      oldCashierHash,
      newCashierHash,
    ]);
  });

  it("keeps revokeUserSessions idempotent", async () => {
    const { ctx } = await registerTrackedTenant("revoke-idempotent");
    const firstSession = await createSession(ctx);
    const secondSession = await createSession(ctx);

    const firstRevokeCount = await revokeUserSessions(
      db,
      ctx.tenantId,
      ctx.userId,
    );
    const secondRevokeCount = await revokeUserSessions(
      db,
      ctx.tenantId,
      ctx.userId,
    );

    expect(firstRevokeCount).toBe(2);
    expect(secondRevokeCount).toBe(0);

    const revokedMap = await getSessionRevokedMap([
      firstSession.jti,
      secondSession.jti,
    ]);
    expect(revokedMap.get(firstSession.jti)).not.toBeNull();
    expect(revokedMap.get(secondSession.jti)).not.toBeNull();
  });
});

describe("Password management API route handlers", () => {
  it("blocks cross-origin CSRF requests with HTTP 403", async () => {
    const owner = await registerTrackedTenant("route-csrf");
    const cashier = await createTrackedCashier(owner.ctx, "route-csrf");
    const ownerSession = await createSession(owner.ctx);
    cookieState.sessionToken = ownerSession.token;

    const changeRes = await postChangePasswordRoute(
      makeJsonRequest(
        `${TEST_ORIGIN}/api/auth/change-password`,
        {
          currentPassword: owner.password,
          newPassword: NEW_PASSWORD,
          confirmPassword: NEW_PASSWORD,
        },
        {
          sessionToken: ownerSession.token,
          origin: CROSS_ORIGIN,
          secFetchSite: "cross-site",
        },
      ),
    );
    expect(changeRes.status).toBe(403);

    const resetRes = await postResetPasswordRoute(
      makeJsonRequest(
        `${TEST_ORIGIN}/api/users/${cashier.staff.id}/reset-password`,
        {
          newPassword: NEW_PASSWORD,
          confirmPassword: NEW_PASSWORD,
        },
        {
          sessionToken: ownerSession.token,
          origin: CROSS_ORIGIN,
          secFetchSite: "cross-site",
        },
      ),
      { params: Promise.resolve({ id: cashier.staff.id }) },
    );
    expect(resetRes.status).toBe(403);
  });

  it("blocks unauthenticated requests with HTTP 401", async () => {
    const targetId = uuidv7();
    cookieState.sessionToken = undefined;

    const changeRes = await postChangePasswordRoute(
      makeJsonRequest(`${TEST_ORIGIN}/api/auth/change-password`, {
        currentPassword: DEFAULT_OWNER_PASSWORD,
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      }),
    );
    expect(changeRes.status).toBe(401);

    const resetRes = await postResetPasswordRoute(
      makeJsonRequest(
        `${TEST_ORIGIN}/api/users/${targetId}/reset-password`,
        {
          newPassword: NEW_PASSWORD,
          confirmPassword: NEW_PASSWORD,
        },
      ),
      { params: Promise.resolve({ id: targetId }) },
    );
    expect(resetRes.status).toBe(401);
  });

  it("blocks cashier role with HTTP 403 and invalid UUID with HTTP 400 on reset-password", async () => {
    const owner = await registerTrackedTenant("route-guards");
    const cashier = await createTrackedCashier(owner.ctx, "route-guards");
    const ownerSession = await createSession(owner.ctx);
    const cashierSession = await createSession(cashier.ctx);

    cookieState.sessionToken = cashierSession.token;
    const forbiddenRes = await postResetPasswordRoute(
      makeJsonRequest(
        `${TEST_ORIGIN}/api/users/${cashier.staff.id}/reset-password`,
        {
          newPassword: NEW_PASSWORD,
          confirmPassword: NEW_PASSWORD,
        },
        { sessionToken: cashierSession.token },
      ),
      { params: Promise.resolve({ id: cashier.staff.id }) },
    );
    expect(forbiddenRes.status).toBe(403);

    cookieState.sessionToken = ownerSession.token;
    const invalidUuidRes = await postResetPasswordRoute(
      makeJsonRequest(
        `${TEST_ORIGIN}/api/users/not-a-uuid/reset-password`,
        {
          newPassword: NEW_PASSWORD,
          confirmPassword: NEW_PASSWORD,
        },
        { sessionToken: ownerSession.token },
      ),
      { params: Promise.resolve({ id: "not-a-uuid" }) },
    );
    expect(invalidUuidRes.status).toBe(400);
  });

  it("returns HTTP 200 with message and revoked counts on authenticated happy paths", async () => {
    const owner = await registerTrackedTenant("route-happy");
    const cashier = await createTrackedCashier(owner.ctx, "route-happy");
    const ownerCurrentSession = await createSession(owner.ctx);
    const ownerOtherSession = await createSession(owner.ctx);
    const cashierSession = await createSession(cashier.ctx);

    cookieState.sessionToken = ownerCurrentSession.token;
    const changeRes = await postChangePasswordRoute(
      makeJsonRequest(
        `${TEST_ORIGIN}/api/auth/change-password`,
        {
          currentPassword: owner.password,
          newPassword: NEW_PASSWORD,
          confirmPassword: NEW_PASSWORD,
        },
        { sessionToken: ownerCurrentSession.token },
      ),
    );
    expect(changeRes.status).toBe(200);
    expect(await changeRes.json()).toEqual({
      message: "Kata sandi berhasil diperbarui.",
      revokedOtherSessions: 1,
    });

    const ownerSessionsMap = await getSessionRevokedMap([
      ownerCurrentSession.jti,
      ownerOtherSession.jti,
    ]);
    expect(ownerSessionsMap.get(ownerCurrentSession.jti)).toBeNull();
    expect(ownerSessionsMap.get(ownerOtherSession.jti)).not.toBeNull();

    const resetRes = await postResetPasswordRoute(
      makeJsonRequest(
        `${TEST_ORIGIN}/api/users/${cashier.staff.id}/reset-password`,
        {
          newPassword: NEW_PASSWORD,
          confirmPassword: NEW_PASSWORD,
        },
        { sessionToken: ownerCurrentSession.token },
      ),
      { params: Promise.resolve({ id: cashier.staff.id }) },
    );
    expect(resetRes.status).toBe(200);
    expect(await resetRes.json()).toEqual({
      message: `Kata sandi ${cashier.staff.name} berhasil direset.`,
      revokedSessions: 1,
    });

    const cashierSessionsMap = await getSessionRevokedMap([cashierSession.jti]);
    expect(cashierSessionsMap.get(cashierSession.jti)).not.toBeNull();
  });
});