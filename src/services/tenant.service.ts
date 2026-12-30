/**
 * @file tenant.service.ts
 * Layanan pengaturan profil usaha (tenant), konfigurasi struk dan gambar QRIS/logo,
 * toggle modul aktif (`stock`, `shift`, `customer`, `tax`), serta pelacakan status
 * checklist *onboarding* usaha baru.
 *
 * Jaminan integritas dan keamanan:
 * 1. Pembacaan pengaturan dan status onboarding terbuka untuk anggota tenant
 *    (selalu dibatasi `ctx.tenantId` dan diverifikasi `assertSameTenant`).
 * 2. Pembaruan pengaturan (`updateTenantSettings`) khusus role `owner`, memakai
 *    penguncian baris `FOR UPDATE` di dalam transaksi, serta menerapkan semantik
 *    *partial update* agar field opsional yang tidak dikirim tidak menimpa data lama.
 * 3. Audit trail lengkap mencatat snapshot `beforeValue` dan `afterValue`.
 * 4. Event analitik `onboarding_completed` hanya dikirim tepat sekali pada transisi
 *    status `false -> true` beserta durasi sejak pendaftaran dan jumlah item aktif.
 */
import { and, count, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  items,
  outlets,
  paymentMethods,
  sales,
  tenants,
  users,
  type BusinessType,
  type ReceiptWidth,
  type TenantTimezone,
} from "@/db/schema.mysql";
import { ForbiddenError, NotFoundError } from "@/lib/auth/errors";
import type { TenantPlan } from "@/lib/config/app-mode";
import type { UpdateTenantSettingsInput } from "@/lib/validators/auth";
import { recordAnalyticsEvent } from "./analytics.service";
import { recordAuditLog } from "./audit.service";
import { assertSameTenant, type TenantContext } from "./tenant-context";

/**
 * Data transfer object pengaturan usaha beserta metadata kuota outlet aktif.
 */
export interface TenantSettingsDto {
  /** ID unik tenant (UUIDv7). */
  id: string;
  /** Nama usaha yang tampil di dashboard dan header struk. */
  name: string;
  /** Jenis usaha (mis. F&B, retail, jasa). */
  businessType: BusinessType;
  /** Zona waktu bisnis usaha untuk perhitungan laporan harian. */
  timezone: TenantTimezone;
  /** Kode mata uang usaha (bawaan `"IDR"`). */
  currency: string;
  /** Paket langganan tenant (`single` atau `multi_outlet`). */
  plan: TenantPlan;
  /** Batas maksimum outlet aktif sesuai paket. */
  maxOutlets: number;
  /** Jumlah outlet aktif yang dimiliki tenant saat ini. */
  activeOutletCount: number;
  /** Penanda praktis apakah usaha berada pada batas 1 toko (`plan === "single"` atau `maxOutlets <= 1`). */
  isSingleStorePlan: boolean;
  /** Nomor telepon kontak usaha, atau `null` bila belum diisi. */
  phone: string | null;
  /** Alamat fisik usaha, atau `null` bila belum diisi. */
  address: string | null;
  /** URL logo usaha yang tersimpan di object storage, atau `null`. */
  logoUrl: string | null;
  /** URL gambar kode QRIS usaha untuk pembayaran non-tunai, atau `null`. */
  qrisImageUrl: string | null;
  /** Payload string QRIS EMVCo statis hasil decode gambar QR untuk QRIS dinamis, atau `null`. */
  qrisPayload: string | null;
  /** Lebar kertas printer thermal struk (`58` atau `80` mm). */
  receiptWidth: ReceiptWidth;
  /** Teks header kustom di bagian atas struk. */
  receiptHeader: string | null;
  /** Teks footer/ucapan terima kasih di bagian bawah struk. */
  receiptFooter: string | null;
  /** Status aktif modul manajemen stok. */
  moduleStock: boolean;
  /** Status aktif modul shift kasir. */
  moduleShift: boolean;
  /** Status aktif modul pelanggan. */
  moduleCustomer: boolean;
  /** Status aktif modul pajak. */
  moduleTax: boolean;
  /** Penanda apakah langkah onboarding awal telah diselesaikan. */
  onboardingCompleted: boolean;
  /** Waktu pembuatan tenant (UTC). */
  createdAt: Date;
  /** Waktu pembaruan terakhir pengaturan tenant (UTC). */
  updatedAt: Date;
}

/**
 * Ringkasan progres *onboarding* usaha baru untuk memandu pemilik menyiapkan toko.
 */
export interface OnboardingChecklistStatus {
  /** Selalu `true` karena tenant sudah terbentuk saat registrasi. */
  accountCreated: boolean;
  /** `true` jika minimal salah satu info profil/struk diisi atau onboarding sudah ditandai selesai. */
  profileConfigured: boolean;
  /** `true` jika terdapat minimal satu akun staf selain pemilik. */
  staffAdded: boolean;
  /** Jumlah akun staf di luar pemilik usaha (`totalUsers - 1`, minimal `0`). */
  staffCount: number;
  /** Jumlah item katalog yang berstatus aktif. */
  itemCount: number;
  /** Jumlah metode pembayaran yang berstatus aktif. */
  paymentMethodCount: number;
  /** Jumlah outlet yang berstatus aktif. */
  outletCount: number;
  /** Jumlah transaksi penjualan berstatus `completed`. */
  saleCount: number;
  /** Waktu pembuatan akun usaha (UTC). */
  createdAt: Date;
  /** Status penanda selesai onboarding pada tabel `tenants`. */
  onboardingCompleted: boolean;
}

/**
 * Mengambil pengaturan lengkap tenant saat ini beserta hitungan outlet aktif secara paralel.
 *
 * @param ctx Konteks tenant dan pengguna dari sesi aktif.
 * @returns Objek `TenantSettingsDto` milik tenant pengguna.
 * @throws {NotFoundError} Bila baris tenant tidak ditemukan.
 * @throws {ForbiddenError} Bila `assertSameTenant` mendeteksi ketidaksesuaian tenant.
 */
export async function getTenantSettings(
  ctx: TenantContext,
): Promise<TenantSettingsDto> {
  const [rows, outletCountRows] = await Promise.all([
    db
      .select({
        id: tenants.id,
        name: tenants.name,
        businessType: tenants.businessType,
        timezone: tenants.timezone,
        currency: tenants.currency,
        plan: tenants.plan,
        maxOutlets: tenants.maxOutlets,
        phone: tenants.phone,
        address: tenants.address,
        logoUrl: tenants.logoUrl,
        qrisImageUrl: tenants.qrisImageUrl,
        qrisPayload: tenants.qrisPayload,
        receiptWidth: tenants.receiptWidth,
        receiptHeader: tenants.receiptHeader,
        receiptFooter: tenants.receiptFooter,
        moduleStock: tenants.moduleStock,
        moduleShift: tenants.moduleShift,
        moduleCustomer: tenants.moduleCustomer,
        moduleTax: tenants.moduleTax,
        onboardingCompleted: tenants.onboardingCompleted,
        createdAt: tenants.createdAt,
        updatedAt: tenants.updatedAt,
      })
      .from(tenants)
      .where(eq(tenants.id, ctx.tenantId))
      .limit(1),
    db
      .select({ total: count() })
      .from(outlets)
      .where(
        and(eq(outlets.tenantId, ctx.tenantId), eq(outlets.isActive, true)),
      ),
  ]);

  const tenant = rows[0];
  if (!tenant) {
    throw new NotFoundError("Data usaha tidak ditemukan.");
  }

  assertSameTenant(tenant.id, ctx);

  const activeOutletCount = Number(outletCountRows[0]?.total ?? 0);

  return {
    ...tenant,
    activeOutletCount,
    isSingleStorePlan: tenant.plan === "single" || tenant.maxOutlets <= 1,
  };
}

/**
 * Memperbarui pengaturan usaha secara atomik khusus pemilik (`owner`).
 * Field yang bernilai `undefined` akan mempertahankan nilai lama di database
 * (*partial update*).
 *
 * @param ctx Konteks tenant dan pengguna (wajib role `owner`).
 * @param input Perubahan pengaturan yang sudah divalidasi Zod.
 * @returns Pengaturan tenant terbaru setelah transaksi selesai di-commit.
 * @throws {ForbiddenError} Bila pengguna bukan `owner` atau tenant tidak cocok.
 * @throws {NotFoundError} Bila baris tenant tidak ditemukan.
 */
export async function updateTenantSettings(
  ctx: TenantContext,
  input: UpdateTenantSettingsInput,
): Promise<TenantSettingsDto> {
  if (ctx.role !== "owner") {
    throw new ForbiddenError();
  }

  await db.transaction(async (tx) => {
    // Kunci baris tenant (FOR UPDATE) agar dua update pengaturan paralel tidak saling menimpa
    // dan agar event onboarding_completed tidak tercatat ganda.
    const existingRows = await tx
      .select()
      .from(tenants)
      .where(eq(tenants.id, ctx.tenantId))
      .for("update")
      .limit(1);

    const existing = existingRows[0];
    if (!existing) {
      throw new NotFoundError("Data usaha tidak ditemukan.");
    }

    assertSameTenant(existing.id, ctx);

    // Pertahankan nilai lama untuk setiap field opsional yang tidak dikirim (undefined).
    // Nilai null tetap dipakai jika dikirim eksplisit untuk mengosongkan kolom nullable.
    const nextValues = {
      name: input.name !== undefined ? input.name : existing.name,
      phone: input.phone !== undefined ? input.phone : existing.phone,
      address: input.address !== undefined ? input.address : existing.address,
      logoUrl: input.logoUrl !== undefined ? input.logoUrl : existing.logoUrl,
      qrisImageUrl:
        input.qrisImageUrl !== undefined
          ? input.qrisImageUrl
          : existing.qrisImageUrl,
      qrisPayload:
        input.qrisPayload !== undefined
          ? input.qrisPayload
          : existing.qrisPayload,
      receiptWidth:
        input.receiptWidth !== undefined
          ? input.receiptWidth
          : existing.receiptWidth,
      receiptHeader:
        input.receiptHeader !== undefined
          ? input.receiptHeader
          : existing.receiptHeader,
      receiptFooter:
        input.receiptFooter !== undefined
          ? input.receiptFooter
          : existing.receiptFooter,
      moduleStock:
        input.moduleStock !== undefined
          ? input.moduleStock
          : existing.moduleStock,
      moduleShift:
        input.moduleShift !== undefined
          ? input.moduleShift
          : existing.moduleShift,
      moduleCustomer:
        input.moduleCustomer !== undefined
          ? input.moduleCustomer
          : existing.moduleCustomer,
      moduleTax:
        input.moduleTax !== undefined ? input.moduleTax : existing.moduleTax,
      onboardingCompleted:
        input.onboardingCompleted !== undefined
          ? input.onboardingCompleted
          : existing.onboardingCompleted,
    };

    await tx
      .update(tenants)
      .set(nextValues)
      .where(eq(tenants.id, ctx.tenantId));

    const actorRows = await tx
      .select({ name: users.name })
      .from(users)
      .where(and(eq(users.id, ctx.userId), eq(users.tenantId, ctx.tenantId)))
      .limit(1);

    const actorName = actorRows[0]?.name ?? "Pemilik";

    // Catat snapshot sebelum dan sesudah untuk memudahkan pelacakan perubahan konfigurasi.
    await recordAuditLog(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorNameSnapshot: actorName,
      actorRole: ctx.role,
      ipAddress: ctx.auditMeta?.ipAddress,
      userAgent: ctx.auditMeta?.userAgent,
      action: "settings_updated",
      entityType: "tenant",
      entityId: ctx.tenantId,
      beforeValue: {
        name: existing.name,
        phone: existing.phone,
        address: existing.address,
        logoUrl: existing.logoUrl,
        qrisImageUrl: existing.qrisImageUrl,
        qrisPayload: existing.qrisPayload,
        receiptWidth: existing.receiptWidth,
        receiptHeader: existing.receiptHeader,
        receiptFooter: existing.receiptFooter,
        moduleStock: existing.moduleStock,
        moduleShift: existing.moduleShift,
        moduleCustomer: existing.moduleCustomer,
        moduleTax: existing.moduleTax,
        onboardingCompleted: existing.onboardingCompleted,
      },
      afterValue: nextValues,
    });

    // Catat event analitik tepat sekali saat status onboarding berubah dari false ke true.
    if (input.onboardingCompleted === true && !existing.onboardingCompleted) {
      const [itemCountRow] = await tx
        .select({ total: count() })
        .from(items)
        .where(
          and(eq(items.tenantId, ctx.tenantId), eq(items.isActive, true)),
        );
      const initialItemCount = Number(itemCountRow?.total ?? 0);
      const durationSeconds = Math.max(
        0,
        Math.round((Date.now() - existing.createdAt.getTime()) / 1000),
      );

      await recordAnalyticsEvent(tx, {
        tenantId: ctx.tenantId,
        eventName: "onboarding_completed",
        properties: {
          durationSeconds,
          initialItemCount,
        },
      });
    }
  });

  // Baca ulang di luar transaksi agar caller menerima data terbaru (termasuk updatedAt).
  return getTenantSettings(ctx);
}

/**
 * Menghitung status checklist *onboarding* usaha dengan menjalankan seluruh query
 * penghitungan (`COUNT`) secara paralel.
 *
 * @param ctx Konteks tenant dan pengguna dari sesi aktif.
 * @returns Status langkah onboarding beserta jumlah staf, item, metode bayar, outlet, dan penjualan.
 * @throws {NotFoundError} Bila data tenant tidak ditemukan.
 */
export async function getOnboardingStatus(
  ctx: TenantContext,
): Promise<OnboardingChecklistStatus> {
  const [
    tenant,
    staffCountRows,
    itemCountRows,
    paymentCountRows,
    outletCountRows,
    saleCountRows,
  ] = await Promise.all([
    getTenantSettings(ctx),
    db
      .select({ total: count() })
      .from(users)
      .where(eq(users.tenantId, ctx.tenantId)),
    db
      .select({ total: count() })
      .from(items)
      .where(and(eq(items.tenantId, ctx.tenantId), eq(items.isActive, true))),
    db
      .select({ total: count() })
      .from(paymentMethods)
      .where(
        and(
          eq(paymentMethods.tenantId, ctx.tenantId),
          eq(paymentMethods.isActive, true),
        ),
      ),
    db
      .select({ total: count() })
      .from(outlets)
      .where(
        and(eq(outlets.tenantId, ctx.tenantId), eq(outlets.isActive, true)),
      ),
    db
      .select({ total: count() })
      .from(sales)
      .where(
        and(eq(sales.tenantId, ctx.tenantId), eq(sales.status, "completed")),
      ),
  ]);

  const totalUsers = Number(staffCountRows[0]?.total ?? 0);
  // Kurangi 1 agar akun pemilik (owner) utama tidak dihitung sebagai tambahan staf kasir.
  const staffCount = Math.max(0, totalUsers - 1);
  const itemCount = Number(itemCountRows[0]?.total ?? 0);
  const paymentMethodCount = Number(paymentCountRows[0]?.total ?? 0);
  const outletCount = Number(outletCountRows[0]?.total ?? 0);
  const saleCount = Number(saleCountRows[0]?.total ?? 0);

  const profileConfigured = Boolean(
    tenant.phone ||
      tenant.address ||
      tenant.receiptHeader ||
      tenant.receiptFooter ||
      tenant.onboardingCompleted,
  );

  return {
    accountCreated: true,
    profileConfigured,
    staffAdded: staffCount > 0,
    staffCount,
    itemCount,
    paymentMethodCount,
    outletCount,
    saleCount,
    createdAt: tenant.createdAt,
    onboardingCompleted: tenant.onboardingCompleted,
  };
}

/**
 * Menghitung jumlah item katalog aktif dan metode pembayaran aktif untuk ringkasan dashboard.
 * Hanya menjalankan 2 query `COUNT(*)` secara paralel yang dibatasi ke `ctx.tenantId`
 * agar halaman dashboard tidak memuat query onboarding yang tidak dipakai.
 *
 * @param ctx Konteks tenant dan pengguna dari sesi aktif.
 * @returns Objek berisi `itemCount` (item aktif) dan `paymentMethodCount` (metode bayar aktif).
 */
export async function getDashboardSetupCounts(
  ctx: TenantContext,
): Promise<{ itemCount: number; paymentMethodCount: number }> {
  const [itemCountRows, paymentCountRows] = await Promise.all([
    db
      .select({ total: count() })
      .from(items)
      .where(and(eq(items.tenantId, ctx.tenantId), eq(items.isActive, true))),
    db
      .select({ total: count() })
      .from(paymentMethods)
      .where(
        and(
          eq(paymentMethods.tenantId, ctx.tenantId),
          eq(paymentMethods.isActive, true),
        ),
      ),
  ]);

  return {
    itemCount: Number(itemCountRows[0]?.total ?? 0),
    paymentMethodCount: Number(paymentCountRows[0]?.total ?? 0),
  };
}
