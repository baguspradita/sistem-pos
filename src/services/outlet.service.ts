/**
 * @file outlet.service.ts
 * Layanan manajemen cabang/outlet usaha dan penegakan kuota paket (*entitlement*).
 *
 * Arsitektur berlapis:
 * Route/Action -> Validator Zod (`@/lib/validators/outlet`) -> `outlet.service.ts`
 *   -> Repository (`@/repositories/outlet.repository`) -> MySQL + `audit_logs`.
 *
 * Jaminan keamanan dan concurrency:
 * 1. Hanya role `owner` yang boleh membuat outlet baru (`createOutlet`).
 * 2. Pembuatan outlet mengunci baris `tenants` dengan `FOR UPDATE` di dalam transaksi
 *    (`lockTenantEntitlementForUpdate`) sebelum menghitung jumlah outlet aktif.
 *    Ini mencegah dua request paralel sama-sama lolos cek kuota `maxOutlets`.
 * 3. Pemilik otomatis ditautkan ke outlet baru lewat tabel `user_outlets` agar
 *    dapat langsung mengelola cabang tersebut lewat `resolveOutlet()`.
 */
import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import { AppError, ForbiddenError, NotFoundError } from "@/lib/auth/errors";
import type { TenantPlan } from "@/lib/config/app-mode";
import type { CreateOutletInput } from "@/lib/validators/outlet";
import {
  countActiveOutletsByTenant,
  findTenantEntitlement,
  insertOutlet,
  insertUserOutletLink,
  listActiveOutletDetailsByTenant,
  lockTenantEntitlementForUpdate,
  type OutletDetailRow,
} from "@/repositories/outlet.repository";
import { getActorName } from "./actor";
import { recordAuditLog } from "./audit.service";
import { listUserOutlets } from "./outlet-context";
import type { TenantContext } from "./tenant-context";

/**
 * Hasil pembacaan daftar outlet beserta ringkasan kuota paket langganan tenant.
 */
export interface OutletsWithEntitlementResult {
  /** Daftar outlet aktif yang dapat dilihat pengguna (`owner`: semua; `cashier`: sesuai penugasan). */
  outlets: OutletDetailRow[];
  /** Paket tenant saat ini (`single` atau `multi_outlet`). */
  plan: TenantPlan;
  /** Batas maksimum outlet aktif yang diizinkan paket. */
  maxOutlets: number;
  /** Jumlah outlet aktif milik tenant saat ini di database. */
  activeOutletCount: number;
  /** Penanda apakah pengguna saat ini berhak menambah outlet baru. */
  canCreateOutlet: boolean;
}

/**
 * Hasil pembuatan outlet baru beserta pembaruan status kuota setelah insert.
 */
export interface CreateOutletResult {
  /** Data outlet baru yang berhasil dibuat. */
  outlet: OutletDetailRow;
  /** Paket tenant saat ini. */
  plan: TenantPlan;
  /** Batas maksimum outlet aktif sesuai paket. */
  maxOutlets: number;
  /** Jumlah outlet aktif terbaru setelah outlet baru ditambahkan. */
  activeOutletCount: number;
  /** Penanda apakah tenant masih memiliki sisa kuota untuk membuat outlet berikutnya. */
  canCreateOutlet: boolean;
}

/**
 * Mengambil daftar outlet yang relevan dengan peran pengguna beserta informasi
 * paket dan sisa kuota outlet secara paralel.
 *
 * @param ctx Konteks tenant dan pengguna dari sesi aktif.
 * @returns Daftar outlet dan metadata *entitlement* paket tenant.
 * @throws {NotFoundError} Bila baris data tenant tidak ditemukan.
 */
export async function listOutletsWithEntitlement(
  ctx: TenantContext,
): Promise<OutletsWithEntitlementResult> {
  // Jalankan tiga query pembacaan secara paralel untuk mengurangi latensi.
  // Owner melihat seluruh outlet aktif tenant, sedangkan kasir hanya outlet tugasnya.
  const [outletsList, tenant, activeOutletCount] = await Promise.all([
    ctx.role === "owner"
      ? listActiveOutletDetailsByTenant(db, ctx.tenantId)
      : listUserOutlets(ctx),
    findTenantEntitlement(db, ctx.tenantId),
    countActiveOutletsByTenant(db, ctx.tenantId),
  ]);

  if (!tenant) {
    throw new NotFoundError("Data usaha tidak ditemukan.");
  }

  // Hak tambah cabang hanya terbuka jika user adalah owner, paket multi_outlet,
  // dan jumlah outlet aktif masih di bawah batas maxOutlets.
  const canCreateOutlet =
    ctx.role === "owner" &&
    tenant.plan === "multi_outlet" &&
    activeOutletCount < tenant.maxOutlets;

  return {
    outlets: outletsList,
    plan: tenant.plan,
    maxOutlets: tenant.maxOutlets,
    activeOutletCount,
    canCreateOutlet,
  };
}

/**
 * Membuat outlet (cabang) baru secara atomik dengan penguncian kuota paket.
 *
 * @param ctx Konteks tenant dan pengguna (wajib role `owner`).
 * @param input Data outlet baru yang sudah divalidasi oleh validator Zod.
 * @returns Data outlet baru beserta status kuota paket terkini.
 * @throws {ForbiddenError} Bila pengguna bukan `owner`.
 * @throws {NotFoundError} Bila data usaha tidak ditemukan saat mengunci tenant.
 * @throws {AppError} Dengan status `403` dan kode `OUTLET_LIMIT_REACHED` bila paket bukan `multi_outlet` atau kuota penuh.
 */
export async function createOutlet(
  ctx: TenantContext,
  input: CreateOutletInput,
): Promise<CreateOutletResult> {
  if (ctx.role !== "owner") {
    throw new ForbiddenError("Hanya pemilik usaha yang dapat menambah cabang.");
  }

  const actorName = await getActorName(ctx);
  const outletId = uuidv7();
  const address = input.address ?? null;
  const phone = input.phone ?? null;

  return db.transaction(async (tx) => {
    // Kunci baris tenant (SELECT ... FOR UPDATE) agar pembuatan outlet paralel
    // diserialisasi dan tidak menembus batas kuota maxOutlets (race condition).
    const tenant = await lockTenantEntitlementForUpdate(tx, ctx.tenantId);
    if (!tenant) {
      throw new NotFoundError("Data usaha tidak ditemukan.");
    }

    const activeOutletCount = await countActiveOutletsByTenant(
      tx,
      ctx.tenantId,
    );

    if (
      tenant.plan !== "multi_outlet" ||
      activeOutletCount >= tenant.maxOutlets
    ) {
      throw new AppError(
        `Paket saat ini dibatasi maksimal ${tenant.maxOutlets} toko. Aktifkan paket Multi-Cabang untuk menambah outlet.`,
        403,
        "OUTLET_LIMIT_REACHED",
      );
    }

    await insertOutlet(tx, {
      id: outletId,
      tenantId: ctx.tenantId,
      name: input.name,
      address,
      phone,
      isActive: true,
    });

    // Tautkan pembuat (owner) ke outlet baru agar langsung muncul di daftar outlet aktifnya.
    await insertUserOutletLink(tx, {
      id: uuidv7(),
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      outletId,
    });

    await recordAuditLog(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorNameSnapshot: actorName,
      actorRole: ctx.role,
      ipAddress: ctx.auditMeta?.ipAddress,
      userAgent: ctx.auditMeta?.userAgent,
      action: "outlet.created",
      entityType: "outlet",
      entityId: outletId,
      beforeValue: null,
      afterValue: {
        name: input.name,
        address,
        phone,
      },
    });

    const nextActiveOutletCount = activeOutletCount + 1;

    return {
      outlet: {
        id: outletId,
        name: input.name,
        address,
        phone,
      },
      plan: tenant.plan,
      maxOutlets: tenant.maxOutlets,
      activeOutletCount: nextActiveOutletCount,
      canCreateOutlet: nextActiveOutletCount < tenant.maxOutlets,
    };
  });
}