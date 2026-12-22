import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import type { PaymentMethodType } from "@/db/schema.mysql";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import { isMysqlDuplicateEntryError } from "@/lib/db/errors";
import type {
  CreatePaymentMethodParsedInput,
  UpdatePaymentMethodParsedInput,
} from "@/lib/validators/payment-method";
import {
  findPaymentMethodById,
  findPaymentMethodByNameInsensitive,
  insertPaymentMethod,
  listPaymentMethods as listPaymentMethodsRepo,
  listPaymentMethodsForUpdate,
  updatePaymentMethodById,
} from "@/repositories/payment-method.repository";
import { getActorName } from "./actor";
import { recordAuditLog } from "./audit.service";
import type { TenantContext } from "./tenant-context";

export interface PaymentMethodDto {
  id: string;
  tenantId: string;
  name: string;
  type: PaymentMethodType;
  isActive: boolean;
  requiresReference: boolean;
  sortOrder: number;
  createdAt: Date;
}

export async function listPaymentMethods(
  ctx: TenantContext,
  options: { includeInactive?: boolean } = {},
): Promise<PaymentMethodDto[]> {
  if (
    !canAccess(ctx.role, "pos:operate") &&
    !canAccess(ctx.role, "payment_methods:manage")
  ) {
    throw new ForbiddenError(
      "Anda tidak memiliki izin melihat metode pembayaran.",
    );
  }

  return listPaymentMethodsRepo(
    db,
    ctx.tenantId,
    options.includeInactive ?? false,
  );
}

export async function createPaymentMethod(
  ctx: TenantContext,
  input: CreatePaymentMethodParsedInput,
): Promise<PaymentMethodDto> {
  if (!canAccess(ctx.role, "payment_methods:manage")) {
    throw new ForbiddenError(
      "Anda tidak memiliki izin mengelola metode pembayaran.",
    );
  }

  const name = input.name.trim();
  const methodId = uuidv7();
  const actorName = await getActorName(ctx);

  try {
    await db.transaction(async (tx) => {
      const duplicate = await findPaymentMethodByNameInsensitive(
        tx,
        ctx.tenantId,
        name,
      );
      if (duplicate) {
        throw new ConflictError("Nama metode pembayaran sudah terdaftar.");
      }

      await insertPaymentMethod(tx, {
        id: methodId,
        tenantId: ctx.tenantId,
        name,
        type: input.type,
        isActive: true,
        requiresReference: input.requiresReference,
        sortOrder: input.sortOrder,
      });

      await recordAuditLog(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        actorNameSnapshot: actorName,
        action: "payment_method.created",
        entityType: "payment_method",
        entityId: methodId,
        beforeValue: null,
        afterValue: {
          name,
          type: input.type,
          isActive: true,
          requiresReference: input.requiresReference,
          sortOrder: input.sortOrder,
        },
      });
    });
  } catch (error) {
    if (isMysqlDuplicateEntryError(error)) {
      throw new ConflictError("Nama metode pembayaran sudah terdaftar.");
    }
    throw error;
  }

  const created = await findPaymentMethodById(db, ctx.tenantId, methodId);
  if (!created) {
    throw new NotFoundError("Metode pembayaran gagal dimuat setelah dibuat.");
  }

  return created;
}

export async function updatePaymentMethod(
  ctx: TenantContext,
  paymentMethodId: string,
  input: UpdatePaymentMethodParsedInput,
): Promise<PaymentMethodDto> {
  if (!canAccess(ctx.role, "payment_methods:manage")) {
    throw new ForbiddenError(
      "Anda tidak memiliki izin mengelola metode pembayaran.",
    );
  }

  const actorName = await getActorName(ctx);

  try {
    await db.transaction(async (tx) => {
      // Kunci seluruh baris metode tenant berurutan agar dua request paralel
      // tidak bisa sama-sama menonaktifkan metode pembayaran aktif terakhir.
      const allMethods = await listPaymentMethodsForUpdate(tx, ctx.tenantId);
      const existing = allMethods.find(
        (method) => method.id === paymentMethodId,
      );

      if (!existing) {
        throw new NotFoundError("Metode pembayaran tidak ditemukan.");
      }

      if (input.isActive === false && existing.isActive) {
        const activeCount = allMethods.filter((method) => method.isActive).length;
        if (activeCount <= 1) {
          throw new ValidationError(
            "Minimal satu metode pembayaran aktif harus tetap tersedia.",
            {
              isActive: [
                "Tidak dapat menonaktifkan satu-satunya metode pembayaran yang aktif",
              ],
            },
          );
        }
      }

      const nextName =
        input.name !== undefined ? input.name.trim() : existing.name;
      const nextRequiresReference =
        input.requiresReference !== undefined
          ? input.requiresReference
          : existing.requiresReference;
      const nextIsActive =
        input.isActive !== undefined ? input.isActive : existing.isActive;
      const nextSortOrder =
        input.sortOrder !== undefined ? input.sortOrder : existing.sortOrder;

      if (nextName.toLowerCase() !== existing.name.toLowerCase()) {
        const duplicate = await findPaymentMethodByNameInsensitive(
          tx,
          ctx.tenantId,
          nextName,
          existing.id,
        );
        if (duplicate) {
          throw new ConflictError("Nama metode pembayaran sudah terdaftar.");
        }
      }

      await updatePaymentMethodById(tx, ctx.tenantId, existing.id, {
        name: nextName,
        requiresReference: nextRequiresReference,
        isActive: nextIsActive,
        sortOrder: nextSortOrder,
      });

      await recordAuditLog(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        actorNameSnapshot: actorName,
        action: "payment_method.updated",
        entityType: "payment_method",
        entityId: existing.id,
        beforeValue: {
          name: existing.name,
          requiresReference: existing.requiresReference,
          isActive: existing.isActive,
          sortOrder: existing.sortOrder,
        },
        afterValue: {
          name: nextName,
          requiresReference: nextRequiresReference,
          isActive: nextIsActive,
          sortOrder: nextSortOrder,
        },
      });
    });
  } catch (error) {
    if (isMysqlDuplicateEntryError(error)) {
      throw new ConflictError("Nama metode pembayaran sudah terdaftar.");
    }
    throw error;
  }

  const updated = await findPaymentMethodById(db, ctx.tenantId, paymentMethodId);
  if (!updated) {
    throw new NotFoundError("Metode pembayaran tidak ditemukan.");
  }

  return updated;
}