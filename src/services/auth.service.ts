import { eq } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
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
import { isMysqlDuplicateEntryError } from "@/lib/db/errors";
import type { LoginInput, RegisterInput } from "@/lib/validators/auth";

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
  {
    name: "Transfer Bank",
    type: "non_cash" as const,
    requiresReference: true,
    sortOrder: 3,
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

export async function registerOwnerAndTenant(
  input: RegisterInput,
): Promise<AuthResult> {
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

  try {
    await db.transaction(async (tx) => {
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
    });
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
): Promise<AuthResult> {
  const normalizedEmail = input.email.trim().toLowerCase();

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
    throw new AuthError("Email atau kata sandi salah");
  }

  if (!account.isActive) {
    throw new ForbiddenError(
      "Akun Anda dinonaktifkan. Hubungi pemilik usaha.",
    );
  }

  await resetLoginRateLimit(normalizedEmail, ipAddress);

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