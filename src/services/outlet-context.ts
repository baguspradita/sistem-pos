import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { outlets, userOutlets } from "@/db/schema.mysql";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import type { TenantContext } from "./tenant-context";

export interface UserOutletDto {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
}

/**
 * Mengambil daftar outlet aktif yang ditugaskan kepada pengguna saat ini.
 * Selaras dengan resolveOutlet() untuk seluruh role (owner, manager, cashier).
 */
export async function listUserOutlets(
  ctx: TenantContext,
): Promise<UserOutletDto[]> {
  return db
    .select({
      id: outlets.id,
      name: outlets.name,
      address: outlets.address,
      phone: outlets.phone,
    })
    .from(userOutlets)
    .innerJoin(
      outlets,
      and(
        eq(outlets.id, userOutlets.outletId),
        eq(outlets.tenantId, userOutlets.tenantId),
      ),
    )
    .where(
      and(
        eq(userOutlets.tenantId, ctx.tenantId),
        eq(userOutlets.userId, ctx.userId),
        eq(outlets.isActive, true),
      ),
    )
    .orderBy(asc(outlets.createdAt), asc(outlets.name));
}

/**
 * Menentukan outlet aktif untuk satu request. Outlet tidak disimpan di JWT:
 * klien mengirim outletId, server memvalidasi keanggotaan di user_outlets.
 * Bila pengguna hanya punya satu outlet, outletId boleh kosong.
 */
export async function resolveOutlet(
  ctx: TenantContext,
  requestedOutletId?: string | null,
): Promise<string> {
  const memberships = await db
    .select({ outletId: userOutlets.outletId })
    .from(userOutlets)
    .where(
      and(
        eq(userOutlets.tenantId, ctx.tenantId),
        eq(userOutlets.userId, ctx.userId),
      ),
    );

  const allowedOutletIds = memberships.map((row) => row.outletId);

  if (allowedOutletIds.length === 0) {
    throw new ForbiddenError("Anda belum terdaftar di outlet mana pun.");
  }

  if (requestedOutletId && !allowedOutletIds.includes(requestedOutletId)) {
    throw new ForbiddenError("Akses ditolak: outlet bukan milik Anda.");
  }

  if (!requestedOutletId && allowedOutletIds.length > 1) {
    throw new ValidationError("Pilih outlet terlebih dahulu.");
  }

  const targetOutletId = requestedOutletId ?? allowedOutletIds[0];

  const [outlet] = await db
    .select({ id: outlets.id })
    .from(outlets)
    .where(
      and(
        eq(outlets.id, targetOutletId),
        eq(outlets.tenantId, ctx.tenantId),
        eq(outlets.isActive, true),
      ),
    )
    .limit(1);

  if (!outlet) {
    throw new NotFoundError("Outlet tidak ditemukan atau sudah tidak aktif.");
  }

  return outlet.id;
}
