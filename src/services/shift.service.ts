/**
 * @file shift.service.ts
 * Layanan siklus hidup shift kasir: cek shift aktif, buka shift, dan tutup shift.
 *
 * Arsitektur berlapis:
 * Route/Action -> Validator Zod (`@/lib/validators/shift`) -> `shift.service.ts`
 *   -> Repository (`outlet`, `shift`, `payment`) -> MySQL, disertai `audit_logs`
 *   dan event analytics `shift_closed`.
 *
 * Jaminan konsistensi dan concurrency:
 * 1. RBAC: seluruh operasi memakai izin `shift:manage` (`owner` dan `cashier`),
 *    lalu memvalidasi akses outlet melalui `resolveOutlet`.
 * 2. Satu shift terbuka per outlet: `openShift` mengunci baris `outlets` (`FOR UPDATE`)
 *    sebelum mengecek shift terbuka agar dua request paralel tidak membuat dua shift aktif.
 * 3. Penutupan shift atomik dan anti balapan: `closeShift` mengunci baris shift terbuka
 *    (`FOR UPDATE`) dan melakukan conditional `UPDATE ... WHERE status = 'open'`.
 * 4. Perhitungan selisih kas (variance):
 *    `expectedCash = openingCash + cashSales` (hanya pembayaran `cash` dari transaksi `completed`).
 *    `cashDifference = actualCash - expectedCash` (0 = pas/`exact`, > 0 = lebih/`over`, < 0 = kurang/`short`).
 *    Bila ada selisih (`cashDifference !== 0`), kasir wajib mengisi catatan penutupan.
 */
import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import type { ShiftStatus } from "@/db/schema.mysql";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import { addMoney, subtractMoney } from "@/lib/money";
import type {
  CloseShiftParsedInput,
  OpenShiftParsedInput,
} from "@/lib/validators/shift";
import { lockOutletForUpdate } from "@/repositories/outlet.repository";
import { sumCompletedCashPaymentsForShift } from "@/repositories/payment.repository";
import {
  closeShift as closeShiftRecord,
  findOpenShiftByOutlet,
  findOpenShiftByOutletForUpdate,
  insertShift,
} from "@/repositories/shift.repository";
import { getActorName } from "./actor";
import { recordAnalyticsEvent } from "./analytics.service";
import { recordAuditLog } from "./audit.service";
import { resolveOutlet } from "./outlet-context";
import type { TenantContext } from "./tenant-context";

/**
 * Data transfer object untuk status dan ringkasan kas satu shift kasir.
 */
export interface ShiftDto {
  /** ID unik shift (UUIDv7). */
  id: string;
  /** ID outlet tempat shift dibuka. */
  outletId: string;
  /** ID pengguna yang membuka shift. */
  cashierId: string;
  /** Status shift (`open` atau `closed`). */
  status: ShiftStatus;
  /** Modal awal uang tunai di laci saat shift dibuka. */
  openingCash: number;
  /** Akumulasi penjualan tunai selesai selama shift; `null` pada respons awal `openShift`. */
  cashSales: number | null;
  /** Kas seharusnya (`openingCash + cashSales`); dihitung live saat open dan dibekukan saat close. */
  expectedCash: number | null;
  /** Kas fisik yang dihitung kasir saat tutup shift; `null` selama shift masih buka. */
  actualCash: number | null;
  /** Selisih kas (`actualCash - expectedCash`); positif = lebih, negatif = kurang. */
  cashDifference: number | null;
  /** Catatan kasir saat penutupan (wajib bila `cashDifference !== 0`). */
  closingNote: string | null;
  /** Waktu shift dibuka. */
  openedAt: Date;
  /** Waktu shift ditutup, atau `null` bila masih terbuka. */
  closedAt: Date | null;
}

/**
 * Guard RBAC bersama untuk memastikan pengguna berhak mengelola shift kasir.
 *
 * @param ctx Konteks tenant dan peran pengguna.
 * @throws {ForbiddenError} Jika peran tidak memiliki izin `shift:manage`.
 */
function assertShiftPermission(ctx: TenantContext): void {
  if (!canAccess(ctx.role, "shift:manage")) {
    throw new ForbiddenError("Anda tidak memiliki izin mengelola shift kasir.");
  }
}

/**
 * Mengambil shift yang sedang terbuka pada outlet aktif beserta estimasi kas berjalan.
 *
 * @param ctx Konteks tenant dan peran pengguna (`owner` atau `cashier`).
 * @param requestedOutletId ID outlet opsional; wajib bila pengguna ditugaskan ke lebih dari satu outlet.
 * @returns ID outlet hasil resolusi dan DTO shift aktif (atau `null` jika tidak ada shift terbuka).
 * @throws {ForbiddenError} Jika tidak punya izin `shift:manage` atau outlet bukan miliknya.
 * @throws {ValidationError} Jika outlet belum dipilih pada pengguna multi-outlet.
 * @throws {NotFoundError} Jika outlet tidak ditemukan atau tidak aktif.
 */
export async function getCurrentShift(
  ctx: TenantContext,
  requestedOutletId?: string,
): Promise<{ outletId: string; shift: ShiftDto | null }> {
  assertShiftPermission(ctx);

  const outletId = await resolveOutlet(ctx, requestedOutletId);
  const shift = await findOpenShiftByOutlet(db, ctx.tenantId, outletId);

  if (!shift) {
    return { outletId, shift: null };
  }

  // Hanya jumlahkan pembayaran tunai dari penjualan selesai agar non-tunai dan void tidak mengacaukan laci.
  const cashSales = await sumCompletedCashPaymentsForShift(
    db,
    ctx.tenantId,
    shift.id,
  );
  const expectedCash = addMoney(shift.openingCash, cashSales);

  return {
    outletId,
    shift: {
      id: shift.id,
      outletId: shift.outletId,
      cashierId: shift.cashierId,
      status: shift.status,
      openingCash: shift.openingCash,
      cashSales,
      expectedCash,
      actualCash: shift.actualCash,
      cashDifference: shift.cashDifference,
      closingNote: shift.closingNote,
      openedAt: shift.openedAt,
      closedAt: shift.closedAt,
    },
  };
}

/**
 * Membuka shift kasir baru pada outlet aktif dengan modal awal `openingCash`.
 * Baris outlet dikunci di dalam transaksi untuk mencegah dua shift terbuka sekaligus.
 *
 * @param ctx Konteks tenant dan peran pengguna (`owner` atau `cashier`).
 * @param input Input buka shift yang sudah tervalidasi (`outletId`, `openingCash`).
 * @returns DTO shift baru berstatus `open`.
 * @throws {ForbiddenError} Jika tidak punya izin `shift:manage` atau outlet bukan miliknya.
 * @throws {NotFoundError} Jika outlet tidak ditemukan atau sudah tidak aktif saat dikunci.
 * @throws {ConflictError} Jika outlet tersebut masih memiliki shift terbuka.
 */
export async function openShift(
  ctx: TenantContext,
  input: OpenShiftParsedInput,
): Promise<ShiftDto> {
  assertShiftPermission(ctx);

  const outletId = await resolveOutlet(ctx, input.outletId);
  const actorName = await getActorName(ctx);
  const shiftId = uuidv7();
  const openedAt = new Date();

  await db.transaction(async (tx) => {
    // Kunci baris outlet (FOR UPDATE) agar dua request buka shift paralel dieksekusi bergantian
    // dan tidak keduanya lolos pengecekan shift terbuka di bawah.
    const outletLocked = await lockOutletForUpdate(
      tx,
      ctx.tenantId,
      outletId,
    );
    if (!outletLocked) {
      throw new NotFoundError("Outlet tidak ditemukan atau sudah tidak aktif.");
    }

    const existing = await findOpenShiftByOutlet(tx, ctx.tenantId, outletId);
    if (existing) {
      throw new ConflictError(
        "Masih ada shift terbuka di outlet ini. Tutup shift tersebut terlebih dahulu.",
      );
    }

    await insertShift(tx, {
      id: shiftId,
      tenantId: ctx.tenantId,
      outletId,
      cashierId: ctx.userId,
      openingCash: input.openingCash,
      openedAt,
    });

    await recordAuditLog(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorNameSnapshot: actorName,
      actorRole: ctx.role,
      ipAddress: ctx.auditMeta?.ipAddress,
      userAgent: ctx.auditMeta?.userAgent,
      action: "shift.opened",
      entityType: "shift",
      entityId: shiftId,
      afterValue: {
        outletId,
        openingCash: input.openingCash,
      },
    });
  });

  return {
    id: shiftId,
    outletId,
    cashierId: ctx.userId,
    status: "open",
    openingCash: input.openingCash,
    cashSales: null,
    expectedCash: null,
    actualCash: null,
    cashDifference: null,
    closingNote: null,
    openedAt,
    closedAt: null,
  };
}

/**
 * Menutup shift terbuka secara atomik dan menghitung selisih (variance) kas fisik.
 *
 * Rumus kas:
 * - `expectedCash = openingCash + cashSales` (pembayaran tunai dari transaksi `completed` saja;
 *   transaksi non-tunai dan yang sudah di-void tidak ikut dihitung).
 * - `cashDifference = actualCash - expectedCash`.
 *
 * @param ctx Konteks tenant dan peran pengguna (`owner` atau `cashier`).
 * @param input Input tutup shift (`outletId`, `actualCash`, dan `note`).
 * @returns DTO shift berstatus `closed` lengkap dengan ringkasan selisih kas.
 * @throws {ForbiddenError} Jika tidak punya izin `shift:manage` atau outlet bukan miliknya.
 * @throws {ConflictError} Jika tidak ada shift terbuka atau shift sudah keburu ditutup request lain.
 * @throws {ValidationError} Jika `cashDifference !== 0` namun catatan (`note`) kosong.
 */
export async function closeShift(
  ctx: TenantContext,
  input: CloseShiftParsedInput,
): Promise<ShiftDto> {
  assertShiftPermission(ctx);

  const outletId = await resolveOutlet(ctx, input.outletId);
  const actorName = await getActorName(ctx);
  const closedAt = new Date();

  return db.transaction(async (tx) => {
    // Kunci baris shift terbuka (FOR UPDATE) supaya transaksi tutup ganda ter-serialisasi.
    const shift = await findOpenShiftByOutletForUpdate(
      tx,
      ctx.tenantId,
      outletId,
    );
    if (!shift) {
      throw new ConflictError("Tidak ada shift terbuka untuk ditutup.");
    }

    // Hanya jumlahkan pembayaran tunai dari penjualan selesai agar non-tunai dan void tidak mengacaukan laci.
    const cashSales = await sumCompletedCashPaymentsForShift(
      tx,
      ctx.tenantId,
      shift.id,
    );
    // Selisih positif berarti kas fisik berlebih (over), negatif berarti kurang (short).
    const expectedCash = addMoney(shift.openingCash, cashSales);
    const cashDifference = subtractMoney(input.actualCash, expectedCash);
    const note = input.note?.trim() ?? "";

    // Selisih selain nol wajib disertai alasan tertulis demi akuntabilitas kasir.
    if (cashDifference !== 0 && note.length === 0) {
      throw new ValidationError(
        "Catatan wajib diisi bila kas fisik berbeda dari seharusnya.",
        {
          note: ["Catatan wajib diisi bila ada selisih kas"],
        },
      );
    }

    // Guard ekstra di level SQL (`WHERE status = 'open'`) memastikan hanya satu penutupan yang berhasil.
    const closed = await closeShiftRecord(tx, {
      tenantId: ctx.tenantId,
      shiftId: shift.id,
      expectedCash,
      actualCash: input.actualCash,
      cashDifference,
      closingNote: note.length > 0 ? note : null,
      closedAt,
    });

    if (!closed) {
      throw new ConflictError("Shift sudah ditutup.");
    }

    await recordAuditLog(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorNameSnapshot: actorName,
      actorRole: ctx.role,
      ipAddress: ctx.auditMeta?.ipAddress,
      userAgent: ctx.auditMeta?.userAgent,
      action: "shift.closed",
      entityType: "shift",
      entityId: shift.id,
      beforeValue: {
        openingCash: shift.openingCash,
      },
      afterValue: {
        cashSales,
        expectedCash,
        actualCash: input.actualCash,
        cashDifference,
        closingNote: note.length > 0 ? note : null,
      },
    });

    // Kelompokkan selisih menjadi bucket kategorikal agar event analytics tidak membawa nominal sensitif.
    const differenceBucket =
      cashDifference === 0 ? "exact" : cashDifference > 0 ? "over" : "short";
    await recordAnalyticsEvent(tx, {
      tenantId: ctx.tenantId,
      eventName: "shift_closed",
      properties: {
        outletId,
        differenceBucket,
      },
    });

    return {
      id: shift.id,
      outletId,
      cashierId: shift.cashierId,
      status: "closed" as const,
      openingCash: shift.openingCash,
      cashSales,
      expectedCash,
      actualCash: input.actualCash,
      cashDifference,
      closingNote: note.length > 0 ? note : null,
      openedAt: shift.openedAt,
      closedAt,
    };
  });
}
