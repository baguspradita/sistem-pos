/**
 * @file payment-method.service.ts
 * Layanan manajemen metode pembayaran tenant (mis. Tunai, QRIS, Transfer Bank).
 *
 * Arsitektur berlapis:
 * Route/Action -> Validator Zod (`@/lib/validators/payment-method`)
 *   -> `payment-method.service.ts` -> Repository (`@/repositories/payment-method.repository`)
 *   -> MySQL, disertai pencatatan `audit_logs` untuk setiap mutasi.
 *
 * Jaminan keamanan dan integritas data:
 * 1. RBAC: baca daftar memakai `pos:operate` atau `payment_methods:manage`
 *    (kasir perlu melihat opsi aktif saat checkout), sedangkan tambah/ubah
 *    khusus pemegang izin `payment_methods:manage` (`owner`).
 * 2. Isolasi multi-tenant: seluruh query difilter `tenantId`.
 * 3. Nama unik case-insensitive per tenant: dicek sebelum insert/update, ditambah
 *    penanganan fallback `isMysqlDuplicateEntryError` (`ER_DUP_ENTRY` / errno `1062`)
 *    untuk menutup celah race condition dua request paralel.
 * 4. Invarian operasional: minimal satu metode pembayaran aktif wajib tersisa.
 *    `updatePaymentMethod` mengunci seluruh baris metode tenant (`FOR UPDATE`,
 *    terurut `id` menaik) agar dua request paralel tidak menonaktifkan opsi terakhir.
 */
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

/**
 * Data transfer object untuk satu metode pembayaran milik tenant.
 */
export interface PaymentMethodDto {
  /** ID unik metode pembayaran (UUIDv7). */
  id: string;
  /** ID tenant pemilik metode pembayaran. */
  tenantId: string;
  /** Nama tampilan metode pembayaran (unik per tenant, case-insensitive). */
  name: string;
  /** Kategori tipe metode (mis. tunai `cash` atau non-tunai). */
  type: PaymentMethodType;
  /** Status aktif; hanya metode aktif yang muncul di layar checkout default. */
  isActive: boolean;
  /** Jika `true`, kasir wajib mengisi nomor referensi saat checkout. */
  requiresReference: boolean;
  /** Urutan tampilan di UI kasir (angka lebih kecil tampil lebih awal). */
  sortOrder: number;
  /** Waktu metode pembayaran dibuat. */
  createdAt: Date;
}

/**
 * Mengambil daftar metode pembayaran milik tenant.
 *
 * @param ctx Konteks tenant dan peran pengguna yang sedang login.
 * @param options Opsi tambahan; set `includeInactive: true` untuk halaman kelola metode.
 * @returns Daftar metode pembayaran terurut berdasarkan `sortOrder` lalu `name`.
 * @throws {ForbiddenError} Jika peran tidak memiliki izin `pos:operate` maupun `payment_methods:manage`.
 */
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

/**
 * Menambahkan metode pembayaran baru dalam status aktif secara atomik beserta audit log.
 *
 * @param ctx Konteks tenant dan peran pengguna (`owner`).
 * @param input Data metode pembayaran baru yang sudah tervalidasi Zod.
 * @returns DTO metode pembayaran yang baru disimpan.
 * @throws {ForbiddenError} Jika peran tidak memiliki izin `payment_methods:manage`.
 * @throws {ConflictError} Jika nama metode (case-insensitive) sudah terdaftar di tenant.
 * @throws {NotFoundError} Jika record gagal dimuat ulang setelah commit.
 */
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
      // Cegah duplikasi nama tanpa membedakan huruf besar/kecil di tenant yang sama.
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
        actorRole: ctx.role,
        ipAddress: ctx.auditMeta?.ipAddress,
        userAgent: ctx.auditMeta?.userAgent,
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
      // Fallback bila dua request paralel lolos pengecekan duplikat di atas lalu bentrok di unique index DB.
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

/**
 * Memperbarui atribut metode pembayaran (nama, wajib referensi, status aktif, urutan).
 * Tipe metode (`type`) sengaja tidak dapat diubah agar histori transaksi tetap konsisten.
 *
 * @param ctx Konteks tenant dan peran pengguna (`owner`).
 * @param paymentMethodId ID metode pembayaran yang akan diubah.
 * @param input Field parsial yang ingin diperbarui (field `undefined` mempertahankan nilai lama).
 * @returns DTO metode pembayaran terbaru setelah commit.
 * @throws {ForbiddenError} Jika peran tidak memiliki izin `payment_methods:manage`.
 * @throws {NotFoundError} Jika metode pembayaran tidak ditemukan pada tenant ini.
 * @throws {ValidationError} Jika pembaruan akan menonaktifkan metode aktif terakhir.
 * @throws {ConflictError} Jika nama baru bentrok dengan metode lain milik tenant.
 */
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
      // Kunci seluruh baris metode tenant berurutan (ORDER BY id ASC FOR UPDATE)
      // agar dua request paralel tidak bisa sama-sama menonaktifkan metode pembayaran aktif terakhir.
      const allMethods = await listPaymentMethodsForUpdate(tx, ctx.tenantId);
      const existing = allMethods.find(
        (method) => method.id === paymentMethodId,
      );

      if (!existing) {
        throw new NotFoundError("Metode pembayaran tidak ditemukan.");
      }

      if (input.isActive === false && existing.isActive) {
        // Pastikan toko selalu punya minimal satu opsi pembayaran aktif untuk checkout.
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

      // Pengecekan duplikat hanya perlu dijalankan saat nama benar-benar berubah (case-insensitive).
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
        actorRole: ctx.role,
        ipAddress: ctx.auditMeta?.ipAddress,
        userAgent: ctx.auditMeta?.userAgent,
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
      // Fallback bila dua request paralel lolos pengecekan duplikat di atas lalu bentrok di unique index DB.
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