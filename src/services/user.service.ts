/**
 * @file user.service.ts
 * Layanan manajemen akun staf/pengguna dan penugasan cabang (`user_outlets`)
 * di dalam satu usaha (tenant).
 *
 * Jaminan keamanan dan kinerja:
 * 1. RBAC ketat: seluruh fungsi publik di file ini hanya dapat diakses role `owner`.
 * 2. Isolasi multi-tenant: semua query memfilter `ctx.tenantId`, dan daftar outlet
 *    yang ditugaskan divalidasi kepemilikannya (`assertSameTenant` serta pencocokan
 *    jumlah ID unik agar ID outlet dari tenant lain tertolak).
 * 3. Bebas N+1: `listUsers()` memuat seluruh penugasan `user_outlets` satu tenant
 *    dalam satu query batch lalu memetakannya memakai `Map`.
 * 4. Concurrency & keamanan akun: `createUser()` menangani balapan email duplikat
 *    lewat `isMysqlDuplicateEntryError()`, sedangkan `updateUser()` mengunci baris
 *    pengguna (`FOR UPDATE`) serta memblokir penonaktifan atau penurunan peran
 *    terhadap akun `owner` maupun akun sendiri agar usaha tidak kehilangan akses admin.
 */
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
import { revokeUserSessions } from "@/lib/auth/session";
import { isMysqlDuplicateEntryError } from "@/lib/db/errors";
import type {
  CreateUserInput,
  ResetUserPasswordInput,
  UpdateUserInput,
} from "@/lib/validators/auth";
import { recordAuditLog, type DbExecutor } from "./audit.service";
import { assertSameTenant, type TenantContext } from "./tenant-context";

/**
 * Ringkasan outlet yang ditugaskan kepada seorang staf.
 */
export interface UserOutletSummary {
  /** ID unik outlet (UUIDv7). */
  id: string;
  /** Nama outlet/cabang. */
  name: string;
}

/**
 * Data transfer object akun pengguna/staf yang aman dikirim ke UI
 * (tanpa kolom `passwordHash`).
 */
export interface StaffUserDto {
  /** ID unik pengguna (UUIDv7). */
  id: string;
  /** ID tenant pemilik akun. */
  tenantId: string;
  /** Nama lengkap pengguna. */
  name: string;
  /** Email login pengguna (sudah dinormalisasi huruf kecil). */
  email: string;
  /** Peran pengguna (`owner` atau `cashier`). */
  role: UserRole;
  /** Status aktif akun; `false` mencegah pengguna login. */
  isActive: boolean;
  /** Waktu akun dibuat (UTC). */
  createdAt: Date;
  /** Waktu akun terakhir diperbarui (UTC). */
  updatedAt: Date;
  /** Daftar outlet yang ditugaskan kepada pengguna ini. */
  outlets: UserOutletSummary[];
}

/**
 * Ringkasan outlet tenant untuk pilihan penugasan pada form tambah staf.
 */
export interface TenantOutletDto {
  /** ID unik outlet (UUIDv7). */
  id: string;
  /** Nama outlet/cabang. */
  name: string;
  /** Status aktif outlet. */
  isActive: boolean;
}

/**
 * Mengambil nama pelaku aksi di dalam transaksi atau koneksi utama untuk
 * mengisi `actorNameSnapshot` pada audit log, dengan fallback `"Pemilik"`.
 *
 * @param txOrDb Executor transaksi atau koneksi database utama.
 * @param ctx Konteks tenant dan pengguna pelaku aksi.
 * @returns Nama tampilan pelaku saat ini.
 */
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

/**
 * Mengambil daftar outlet aktif milik tenant untuk kebutuhan pemilihan cabang staf.
 *
 * @param ctx Konteks tenant dan pengguna (wajib role `owner`).
 * @returns Daftar outlet aktif terurut berdasarkan waktu pembuatan.
 * @throws {ForbiddenError} Bila pengguna bukan `owner`.
 */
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

/**
 * Mengambil seluruh daftar pengguna/staf dalam tenant beserta daftar outlet
 * yang ditugaskan kepada masing-masing pengguna (bebas query N+1).
 *
 * @param ctx Konteks tenant dan pengguna (wajib role `owner`).
 * @returns Daftar `StaffUserDto` terurut dari yang paling lama dibuat.
 * @throws {ForbiddenError} Bila pengguna bukan `owner`.
 */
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

  // Muat seluruh penugasan outlet tenant dalam satu query batch guna menghindari N+1.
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

  // Kelompokkan daftar outlet per userId dengan kompleksitas O(N).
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

/**
 * Membuat akun staf baru, menugaskannya ke outlet yang dipilih (atau outlet aktif
 * pertama bila tidak ditentukan), dan mencatat jejak audit `user_created`.
 *
 * @param ctx Konteks tenant dan pengguna (wajib role `owner`).
 * @param input Payload pembuatan staf yang sudah divalidasi Zod.
 * @returns Data akun staf baru beserta outlet yang ditugaskan.
 * @throws {ForbiddenError} Bila pengguna bukan `owner` atau outlet bukan milik tenant.
 * @throws {ConflictError} Bila email sudah terdaftar (pre-check maupun error duplikat DB).
 * @throws {ValidationError} Bila ada ID outlet yang tidak ditemukan atau lintas tenant.
 * @throws {NotFoundError} Bila baris pengguna gagal dimuat kembali setelah transaksi.
 */
export async function createUser(
  ctx: TenantContext,
  input: CreateUserInput,
): Promise<StaffUserDto> {
  if (ctx.role !== "owner") {
    throw new ForbiddenError();
  }

  const normalizedEmail = input.email.trim().toLowerCase();

  // Pre-check keunikan email sebelum hashing bcrypt yang memakan CPU.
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
    // Hilangkan ID duplikat agar pencocokan jumlah baris DB tetap akurat.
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

      // Bila jumlah hasil tidak sama, berarti ada ID outlet tidak valid atau milik tenant lain.
      if (matchedOutlets.length !== uniqueOutletIds.length) {
        throw new ValidationError(
          "Outlet tidak ditemukan atau bukan milik usaha Anda.",
        );
      }

      resolvedOutlets = matchedOutlets.map(({ id, name }) => ({ id, name }));
    }
  } else {
    // Secara default tugaskan staf baru ke outlet aktif pertama agar langsung siap beroperasi.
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

      // Password/hash sengaja tidak disertakan dalam snapshot audit log.
      await recordAuditLog(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        actorNameSnapshot: actorName,
        actorRole: ctx.role,
        ipAddress: ctx.auditMeta?.ipAddress,
        userAgent: ctx.auditMeta?.userAgent,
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
    // Tangani balapan dua request paralel yang sama-sama mendaftarkan email identik.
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

/**
 * Memperbarui nama, peran, atau status aktif akun pengguna secara atomik.
 * Melindungi akun `owner` dan akun yang sedang login agar tidak dapat
 * dinonaktifkan atau diturunkan perannya (mencegah penguncian akses usaha).
 *
 * @param ctx Konteks tenant dan pengguna (wajib role `owner`).
 * @param targetUserId ID pengguna yang akan diperbarui.
 * @param input Perubahan field opsional (field `undefined` mempertahankan nilai DB).
 * @returns Data akun pengguna terbaru lengkap dengan penugasan outletnya.
 * @throws {ForbiddenError} Bila pengguna bukan `owner` atau target berbeda tenant.
 * @throws {NotFoundError} Bila akun target tidak ditemukan di dalam tenant.
 * @throws {ValidationError} Bila mencoba menonaktifkan atau mengubah peran akun pemilik.
 */
export async function updateUser(
  ctx: TenantContext,
  targetUserId: string,
  input: UpdateUserInput,
): Promise<StaffUserDto> {
  if (ctx.role !== "owner") {
    throw new ForbiddenError();
  }

  await db.transaction(async (tx) => {
    // Kunci baris pengguna target (FOR UPDATE) agar perubahan status/peran paralel konsisten.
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

    // Tolak penguncian diri sendiri maupun penurunan/penonaktifan akun owner mana pun
    // supaya usaha selalu memiliki minimal satu pemilik aktif.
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
      actorRole: ctx.role,
      ipAddress: ctx.auditMeta?.ipAddress,
      userAgent: ctx.auditMeta?.userAgent,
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

  // Muat ulang lewat listUsers agar daftar outlet ikut terisi dengan konsisten.
  const allUsers = await listUsers(ctx);
  const updated = allUsers.find((user) => user.id === targetUserId);
  if (!updated) {
    throw new NotFoundError("Pengguna tidak ditemukan.");
  }

  return updated;
}

/**
 * Mereset kata sandi akun kasir oleh pemilik usaha (`owner`) secara atomik,
 * mencabut seluruh sesi aktif kasir tersebut, dan mencatat audit log
 * `user_password_reset` tanpa menyertakan nilai kata sandi atau hash.
 *
 * Akun `owner` (termasuk akun sendiri) ditolak di sini dan diarahkan ke fitur
 * Ganti Kata Sandi yang mewajibkan verifikasi kata sandi saat ini.
 *
 * @param ctx Konteks tenant dan pengguna pelaku aksi (wajib role `owner`).
 * @param targetUserId ID pengguna kasir yang kata sandinya akan direset.
 * @param input Kata sandi baru beserta konfirmasi yang sudah lolos validasi Zod.
 * @returns Jumlah sesi kasir yang dicabut dan nama pengguna target.
 * @throws {ForbiddenError} Bila pemanggil bukan `owner` atau target lintas tenant.
 * @throws {NotFoundError} Bila akun target tidak ditemukan di dalam tenant.
 * @throws {ValidationError} Bila target adalah akun `owner` atau akun sendiri.
 */
export async function resetCashierPassword(
  ctx: TenantContext,
  targetUserId: string,
  input: ResetUserPasswordInput,
): Promise<{ revokedSessions: number; targetName: string }> {
  if (ctx.role !== "owner") {
    throw new ForbiddenError();
  }

  // Hitung hash bcrypt di luar transaksi agar tidak menahan row lock FOR UPDATE.
  const nextHash = await hashPassword(input.newPassword);

  return db.transaction(async (tx) => {
    const targetRows = await tx
      .select({
        id: users.id,
        tenantId: users.tenantId,
        name: users.name,
        email: users.email,
        role: users.role,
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

    // Lindungi akun pemilik agar perubahan kata sandi owner selalu lewat verifikasi sandi lama.
    if (target.id === ctx.userId || target.role === "owner") {
      throw new ValidationError(
        "Gunakan menu Ganti Kata Sandi untuk mengubah kata sandi akun pemilik.",
      );
    }

    await tx
      .update(users)
      .set({ passwordHash: nextHash })
      .where(and(eq(users.id, target.id), eq(users.tenantId, ctx.tenantId)));

    const revokedSessions = await revokeUserSessions(
      tx,
      ctx.tenantId,
      target.id,
    );
    const actorName = await resolveActorName(tx, ctx);

    // Password maupun hash tidak pernah ditulis ke snapshot audit log.
    await recordAuditLog(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorNameSnapshot: actorName,
      actorRole: ctx.role,
      ipAddress: ctx.auditMeta?.ipAddress,
      userAgent: ctx.auditMeta?.userAgent,
      action: "user_password_reset",
      entityType: "user",
      entityId: target.id,
      afterValue: {
        targetName: target.name,
        targetEmail: target.email,
        revokedSessions,
      },
    });

    return { revokedSessions, targetName: target.name };
  });
}