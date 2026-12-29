import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import type { RowDataPacket } from "mysql2/promise";
import { v7 as uuidv7 } from "uuid";
import { db, pool, schema } from "@/db";
import {
  analyticsEvents,
  outlets,
  paymentMethods,
  tenants,
  units,
  userOutlets,
  users,
  type BusinessType,
  type TenantTimezone,
  type UserRole,
} from "@/db/schema.mysql";
import {
  AppError,
  AuthError,
  ConflictError,
  ForbiddenError,
  RateLimitError,
} from "@/lib/auth/errors";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import {
  consumeLoginAttemptSlot,
  resetLoginRateLimit,
} from "@/lib/auth/rate-limit";
import { isSingleTenantMode } from "@/lib/config/app-mode";
import { isMysqlDuplicateEntryError } from "@/lib/db/errors";
import type { LoginInput, RegisterInput } from "@/lib/validators/auth";
import { hasAnyTenant } from "@/repositories/outlet.repository";
import type { DbExecutor } from "@/repositories/types";
import { recordAuditLog, type AuditLogInput } from "./audit.service";

const SINGLE_TENANT_REGISTER_LOCK = "pos_single_tenant_register";
const SINGLE_TENANT_REGISTER_LOCK_SQL =
  "CONCAT(COALESCE(DATABASE(), 'default'), ':', ?)";
const SINGLE_TENANT_LOCK_TIMEOUT_SECONDS = 5;
const REGISTRATION_CLOSED_MESSAGE =
  "Pendaftaran usaha baru ditutup karena sistem berjalan pada mode 1 toko.";

// Precomputed valid bcrypt hash used to keep response timing consistent
// when an email address is not found during login.
const DUMMY_PASSWORD_HASH =
  "$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy";

const DEFAULT_UNITS = [
  { name: "pcs", symbol: "pcs", allowDecimal: false },
  { name: "porsi", symbol: "porsi", allowDecimal: false },
  { name: "kg", symbol: "kg", allowDecimal: true },
  { name: "liter", symbol: "liter", allowDecimal: true },
] as const;

const DEFAULT_PAYMENT_METHODS = [
  {
    name: "Tunai",
    type: "cash" as const,
    requiresReference: false,
    sortOrder: 1,
  },
  {
    name: "QRIS",
    type: "non_cash" as const,
    requiresReference: true,
    sortOrder: 2,
  },
] as const;

export interface AuthUserSummary {
  id: string;
  tenantId: string;
  name: string;
  email: string;
  role: UserRole;
}

export interface AuthTenantSummary {
  id: string;
  name: string;
  businessType: BusinessType;
  timezone: TenantTimezone;
}

export interface AuthResult {
  user: AuthUserSummary;
  tenant: AuthTenantSummary;
}

export interface AuthAuditMeta {
  ipAddress?: string | null;
  userAgent?: string | null;
}

interface InitialTenantInsertParams {
  tenantId: string;
  outletId: string;
  ownerId: string;
  normalizedEmail: string;
  passwordHash: string;
  input: RegisterInput;
  auditMeta?: AuthAuditMeta;
}

async function recordAuthAuditLogSafe(input: AuditLogInput): Promise<void> {
  try {
    await recordAuditLog(db, input);
  } catch (error) {
    console.error("Failed to record auth audit log:", error);
  }
}

export async function isRegistrationOpen(): Promise<boolean> {
  if (!isSingleTenantMode()) {
    return true;
  }
  return !(await hasAnyTenant(db));
}

async function insertInitialTenantData(
  tx: DbExecutor,
  params: InitialTenantInsertParams,
): Promise<void> {
  const {
    tenantId,
    outletId,
    ownerId,
    normalizedEmail,
    passwordHash,
    input,
    auditMeta,
  } = params;

  await tx.insert(tenants).values({
    id: tenantId,
    name: input.businessName,
    businessType: input.businessType,
    timezone: input.timezone,
    currency: "IDR",
    receiptWidth: 58,
    moduleStock: true,
    moduleShift: true,
    moduleCustomer: false,
    moduleTax: false,
    onboardingCompleted: false,
  });

  await tx.insert(outlets).values({
    id: outletId,
    tenantId,
    name: "Outlet Utama",
    isActive: true,
  });

  await tx.insert(users).values({
    id: ownerId,
    tenantId,
    name: input.ownerName,
    email: normalizedEmail,
    passwordHash,
    role: "owner",
    isActive: true,
  });

  await tx.insert(userOutlets).values({
    id: uuidv7(),
    tenantId,
    userId: ownerId,
    outletId,
  });

  await recordAuditLog(tx, {
    tenantId,
    actorId: ownerId,
    actorNameSnapshot: input.ownerName,
    actorRole: "owner",
    ipAddress: auditMeta?.ipAddress,
    userAgent: auditMeta?.userAgent,
    action: "auth.registered",
    entityType: "user",
    entityId: ownerId,
    afterValue: {
      email: normalizedEmail,
      name: input.ownerName,
      role: "owner",
      tenantName: input.businessName,
    },
  });

  await tx.insert(units).values(
    DEFAULT_UNITS.map((unit) => ({
      id: uuidv7(),
      tenantId,
      name: unit.name,
      symbol: unit.symbol,
      allowDecimal: unit.allowDecimal,
    })),
  );

  await tx.insert(paymentMethods).values(
    DEFAULT_PAYMENT_METHODS.map((method) => ({
      id: uuidv7(),
      tenantId,
      name: method.name,
      type: method.type,
      isActive: true,
      requiresReference: method.requiresReference,
      sortOrder: method.sortOrder,
    })),
  );

  await tx.insert(analyticsEvents).values({
    id: uuidv7(),
    tenantId,
    eventName: "signup_completed",
    properties: {
      businessType: input.businessType,
      timezone: input.timezone,
    },
  });
}

async function runSingleTenantRegistrationTransaction(
  params: InitialTenantInsertParams,
): Promise<void> {
  // Hold the MySQL advisory lock on a dedicated connection through COMMIT/ROLLBACK
  // so concurrent registrations cannot pass hasAnyTenant() before commit visibility.
  const connection = await pool.getConnection();
  let advisoryLockAcquired = false;
  let releaseFailed = false;

  try {
    const [lockRows] = await connection.query<RowDataPacket[]>(
      `SELECT GET_LOCK(${SINGLE_TENANT_REGISTER_LOCK_SQL}, ?) AS acquired`,
      [SINGLE_TENANT_REGISTER_LOCK, SINGLE_TENANT_LOCK_TIMEOUT_SECONDS],
    );
    advisoryLockAcquired = Number(lockRows[0]?.acquired) === 1;

    if (!advisoryLockAcquired) {
      throw new AppError(
        "Pendaftaran sedang diproses. Silakan coba beberapa saat lagi.",
        409,
        "REGISTRATION_BUSY",
      );
    }

    const lockedDb = drizzle(connection, { schema, mode: "default" });
    await lockedDb.transaction(async (tx) => {
      if (await hasAnyTenant(tx)) {
        throw new AppError(
          REGISTRATION_CLOSED_MESSAGE,
          403,
          "REGISTRATION_CLOSED",
        );
      }

      await insertInitialTenantData(tx, params);
    });
  } finally {
    if (advisoryLockAcquired) {
      try {
        await connection.query(
          `SELECT RELEASE_LOCK(${SINGLE_TENANT_REGISTER_LOCK_SQL})`,
          [SINGLE_TENANT_REGISTER_LOCK],
        );
      } catch {
        releaseFailed = true;
      }
    }

    if (releaseFailed) {
      connection.destroy();
    } else {
      connection.release();
    }
  }
}

export async function registerOwnerAndTenant(
  input: RegisterInput,
  auditMeta?: AuthAuditMeta,
): Promise<AuthResult> {
  const singleTenantMode = isSingleTenantMode();

  if (singleTenantMode && (await hasAnyTenant(db))) {
    throw new AppError(REGISTRATION_CLOSED_MESSAGE, 403, "REGISTRATION_CLOSED");
  }

  const normalizedEmail = input.email.trim().toLowerCase();

  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (existing.length > 0) {
    throw new ConflictError("Email sudah terdaftar");
  }

  const passwordHash = await hashPassword(input.password);
  const tenantId = uuidv7();
  const outletId = uuidv7();
  const ownerId = uuidv7();
  const params: InitialTenantInsertParams = {
    tenantId,
    outletId,
    ownerId,
    normalizedEmail,
    passwordHash,
    input,
    auditMeta,
  };

  try {
    if (singleTenantMode) {
      await runSingleTenantRegistrationTransaction(params);
    } else {
      await db.transaction(async (tx) => {
        await insertInitialTenantData(tx, params);
      });
    }
  } catch (error) {
    if (isMysqlDuplicateEntryError(error)) {
      throw new ConflictError("Email sudah terdaftar");
    }
    throw error;
  }

  return {
    user: {
      id: ownerId,
      tenantId,
      name: input.ownerName,
      email: normalizedEmail,
      role: "owner",
    },
    tenant: {
      id: tenantId,
      name: input.businessName,
      businessType: input.businessType,
      timezone: input.timezone,
    },
  };
}

export async function authenticateUser(
  input: LoginInput,
  ipAddress: string,
  auditMeta?: AuthAuditMeta,
): Promise<AuthResult> {
  const normalizedEmail = input.email.trim().toLowerCase();
  const auditIpAddress =
    auditMeta?.ipAddress !== undefined ? auditMeta.ipAddress : ipAddress;

  // Atomically reserve an attempt slot before bcrypt to prevent burst/proxy bypasses.
  const rateLimit = await consumeLoginAttemptSlot(normalizedEmail, ipAddress);
  if (!rateLimit.allowed) {
    throw new RateLimitError(rateLimit.retryAfterSeconds ?? 900);
  }

  const rows = await db
    .select({
      userId: users.id,
      tenantId: users.tenantId,
      name: users.name,
      email: users.email,
      passwordHash: users.passwordHash,
      role: users.role,
      isActive: users.isActive,
      tenantName: tenants.name,
      businessType: tenants.businessType,
      timezone: tenants.timezone,
    })
    .from(users)
    .innerJoin(tenants, eq(users.tenantId, tenants.id))
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  const account = rows[0];
  if (!account) {
    await verifyPassword(input.password, DUMMY_PASSWORD_HASH);
    throw new AuthError("Email atau kata sandi salah");
  }

  const passwordMatches = await verifyPassword(
    input.password,
    account.passwordHash,
  );
  if (!passwordMatches) {
    await recordAuthAuditLogSafe({
      tenantId: account.tenantId,
      actorId: account.userId,
      actorNameSnapshot: account.name,
      actorRole: account.role,
      ipAddress: auditIpAddress,
      userAgent: auditMeta?.userAgent,
      action: "auth.login_failed",
      entityType: "user",
      entityId: account.userId,
      afterValue: {
        reason: "invalid_password",
        email: account.email,
      },
    });
    throw new AuthError("Email atau kata sandi salah");
  }

  if (!account.isActive) {
    await recordAuthAuditLogSafe({
      tenantId: account.tenantId,
      actorId: account.userId,
      actorNameSnapshot: account.name,
      actorRole: account.role,
      ipAddress: auditIpAddress,
      userAgent: auditMeta?.userAgent,
      action: "auth.login_blocked",
      entityType: "user",
      entityId: account.userId,
      afterValue: {
        reason: "account_inactive",
        email: account.email,
      },
    });
    throw new ForbiddenError(
      "Akun Anda dinonaktifkan. Hubungi pemilik usaha.",
    );
  }

  await resetLoginRateLimit(normalizedEmail, ipAddress);

  await recordAuthAuditLogSafe({
    tenantId: account.tenantId,
    actorId: account.userId,
    actorNameSnapshot: account.name,
    actorRole: account.role,
    ipAddress: auditIpAddress,
    userAgent: auditMeta?.userAgent,
    action: "auth.login_succeeded",
    entityType: "user",
    entityId: account.userId,
    afterValue: {
      email: account.email,
      role: account.role,
    },
  });

  return {
    user: {
      id: account.userId,
      tenantId: account.tenantId,
      name: account.name,
      email: account.email,
      role: account.role,
    },
    tenant: {
      id: account.tenantId,
      name: account.tenantName,
      businessType: account.businessType,
      timezone: account.timezone,
    },
  };
}