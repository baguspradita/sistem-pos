import { and, asc, eq, inArray } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import {
  outlets,
  userOutlets,
  users,
  type UserRole,
} from "@/db/schema.mysql";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { hashPassword } from "@/lib/auth/password";
import { isMysqlDuplicateEntryError } from "@/lib/db/errors";
import type { CreateUserInput, UpdateUserInput } from "@/lib/validators/auth";
import { recordAuditLog, type DbExecutor } from "./audit.service";
import { assertSameTenant, type TenantContext } from "./tenant-context";

export interface UserOutletSummary {
  id: string;
  name: string;
}

export interface StaffUserDto {
  id: string;
  tenantId: string;
  name: string;
  email: string;
  role: UserRole;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  outlets: UserOutletSummary[];
}

export interface TenantOutletDto {
  id: string;
  name: string;
  isActive: boolean;
}

async function resolveActorName(
  txOrDb: DbExecutor,
  ctx: TenantContext,
): Promise<string> {
  const rows = await txOrDb
    .select({ name: users.name })
    .from(users)
    .where(and(eq(users.id, ctx.userId), eq(users.tenantId, ctx.tenantId)))
    .limit(1);

  return rows[0]?.name ?? "Pemilik";
}

export async function listTenantOutlets(
  ctx: TenantContext,
): Promise<TenantOutletDto[]> {
  if (ctx.role !== "owner") {
    throw new ForbiddenError();
  }

  return db
    .select({
      id: outlets.id,
      name: outlets.name,
      isActive: outlets.isActive,
    })
    .from(outlets)
    .where(and(eq(outlets.tenantId, ctx.tenantId), eq(outlets.isActive, true)))
    .orderBy(asc(outlets.createdAt));
}

export async function listUsers(ctx: TenantContext): Promise<StaffUserDto[]> {
  if (ctx.role !== "owner") {
    throw new ForbiddenError();
  }

  const userRows = await db
    .select({
      id: users.id,
      tenantId: users.tenantId,
      name: users.name,
      email: users.email,
      role: users.role,
      isActive: users.isActive,
      createdAt: users.createdAt,
      updatedAt: users.updatedAt,
    })
    .from(users)
    .where(eq(users.tenantId, ctx.tenantId))
    .orderBy(asc(users.createdAt));

  if (userRows.length === 0) {
    return [];
  }

  // Batch-load all outlet assignments for the tenant in one query to avoid N+1.
  const assignmentRows = await db
    .select({
      userId: userOutlets.userId,
      outletId: outlets.id,
      outletName: outlets.name,
    })
    .from(userOutlets)
    .innerJoin(
      outlets,
      and(
        eq(userOutlets.outletId, outlets.id),
        eq(outlets.tenantId, ctx.tenantId),
      ),
    )
    .where(eq(userOutlets.tenantId, ctx.tenantId));

  const outletsByUser = new Map<string, UserOutletSummary[]>();
  for (const row of assignmentRows) {
    const existing = outletsByUser.get(row.userId) ?? [];
    existing.push({ id: row.outletId, name: row.outletName });
    outletsByUser.set(row.userId, existing);
  }

  return userRows.map((user) => ({
    ...user,
    outlets: outletsByUser.get(user.id) ?? [],
  }));
}

export async function createUser(
  ctx: TenantContext,
  input: CreateUserInput,
): Promise<StaffUserDto> {
  if (ctx.role !== "owner") {
    throw new ForbiddenError();
  }

  const normalizedEmail = input.email.trim().toLowerCase();

  const existingEmail = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (existingEmail.length > 0) {
    throw new ConflictError("Email sudah terdaftar");
  }

  let resolvedOutlets: { id: string; name: string }[] = [];

  if (input.outletIds !== undefined) {
    const uniqueOutletIds = Array.from(new Set(input.outletIds));
    if (uniqueOutletIds.length > 0) {
      const matchedOutlets = await db
        .select({
          id: outlets.id,
          name: outlets.name,
          tenantId: outlets.tenantId,
        })
        .from(outlets)
        .where(
          and(
            eq(outlets.tenantId, ctx.tenantId),
            inArray(outlets.id, uniqueOutletIds),
          ),
        );

      for (const outlet of matchedOutlets) {
        assertSameTenant(outlet.tenantId, ctx);
      }

      if (matchedOutlets.length !== uniqueOutletIds.length) {
        throw new ValidationError(
          "Outlet tidak ditemukan atau bukan milik usaha Anda.",
        );
      }

      resolvedOutlets = matchedOutlets.map(({ id, name }) => ({ id, name }));
    }
  } else {
    // Default newly created staff to active outlets in the tenant so they can operate immediately.
    const defaultOutlets = await db
      .select({ id: outlets.id, name: outlets.name })
      .from(outlets)
      .where(and(eq(outlets.tenantId, ctx.tenantId), eq(outlets.isActive, true)))
      .orderBy(asc(outlets.createdAt))
      .limit(1);
    resolvedOutlets = defaultOutlets;
  }

  const passwordHash = await hashPassword(input.password);
  const newUserId = uuidv7();

  try {
    await db.transaction(async (tx) => {
      const actorName = await resolveActorName(tx, ctx);

      await tx.insert(users).values({
        id: newUserId,
        tenantId: ctx.tenantId,
        name: input.name,
        email: normalizedEmail,
        passwordHash,
        role: input.role,
        isActive: true,
      });

      if (resolvedOutlets.length > 0) {
        await tx.insert(userOutlets).values(
          resolvedOutlets.map((outlet) => ({
            id: uuidv7(),
            tenantId: ctx.tenantId,
            userId: newUserId,
            outletId: outlet.id,
          })),
        );
      }

      await recordAuditLog(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        actorNameSnapshot: actorName,
        action: "user_created",
        entityType: "user",
        entityId: newUserId,
        beforeValue: null,
        afterValue: {
          name: input.name,
          email: normalizedEmail,
          role: input.role,
          isActive: true,
          outletIds: resolvedOutlets.map((outlet) => outlet.id),
        },
      });
    });
  } catch (error) {
    if (isMysqlDuplicateEntryError(error)) {
      throw new ConflictError("Email sudah terdaftar");
    }
    throw error;
  }

  const createdRows = await db
    .select({
      id: users.id,
      tenantId: users.tenantId,
      name: users.name,
      email: users.email,
      role: users.role,
      isActive: users.isActive,
      createdAt: users.createdAt,
      updatedAt: users.updatedAt,
    })
    .from(users)
    .where(and(eq(users.id, newUserId), eq(users.tenantId, ctx.tenantId)))
    .limit(1);

  const created = createdRows[0];
  if (!created) {
    throw new NotFoundError("Pengguna gagal dimuat setelah dibuat.");
  }

  return {
    ...created,
    outlets: resolvedOutlets,
  };
}

export async function updateUser(
  ctx: TenantContext,
  targetUserId: string,
  input: UpdateUserInput,
): Promise<StaffUserDto> {
  if (ctx.role !== "owner") {
    throw new ForbiddenError();
  }

  await db.transaction(async (tx) => {
    const targetRows = await tx
      .select({
        id: users.id,
        tenantId: users.tenantId,
        name: users.name,
        email: users.email,
        role: users.role,
        isActive: users.isActive,
      })
      .from(users)
      .where(and(eq(users.id, targetUserId), eq(users.tenantId, ctx.tenantId)))
      .for("update")
      .limit(1);

    const target = targetRows[0];
    if (!target) {
      throw new NotFoundError("Pengguna tidak ditemukan.");
    }

    assertSameTenant(target.tenantId, ctx);

    const isAttemptingSelfLockOrDemote =
      target.id === ctx.userId &&
      ctx.role === "owner" &&
      (input.isActive === false || input.role !== undefined);

    const isAttemptingOwnerLockOrDemote =
      target.role === "owner" &&
      (input.isActive === false || input.role !== undefined);

    if (isAttemptingSelfLockOrDemote || isAttemptingOwnerLockOrDemote) {
      throw new ValidationError(
        "Pemilik usaha tidak dapat menonaktifkan atau mengubah peran akun pemilik.",
      );
    }

    const nextName = input.name !== undefined ? input.name : target.name;
    const nextRole = input.role !== undefined ? input.role : target.role;
    const nextIsActive =
      input.isActive !== undefined ? input.isActive : target.isActive;

    await tx
      .update(users)
      .set({
        name: nextName,
        role: nextRole,
        isActive: nextIsActive,
      })
      .where(and(eq(users.id, target.id), eq(users.tenantId, ctx.tenantId)));

    const actorName = await resolveActorName(tx, ctx);

    await recordAuditLog(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorNameSnapshot: actorName,
      action: "user_updated",
      entityType: "user",
      entityId: target.id,
      beforeValue: {
        name: target.name,
        role: target.role,
        isActive: target.isActive,
      },
      afterValue: {
        name: nextName,
        role: nextRole,
        isActive: nextIsActive,
      },
    });
  });

  const allUsers = await listUsers(ctx);
  const updated = allUsers.find((user) => user.id === targetUserId);
  if (!updated) {
    throw new NotFoundError("Pengguna tidak ditemukan.");
  }

  return updated;
}