/**
 * @file void.service.ts
 * Layanan pembatalan transaksi penjualan (`void`) beserta pengembalian stok secara atomik.
 *
 * Arsitektur berlapis:
 * Route/Action -> Validator Zod (`@/lib/validators/sale`) -> `void.service.ts`
 *   -> Repository (`sale`, `stock`) -> MySQL, disertai pencatatan `audit_logs`.
 *
 * Jaminan keamanan dan integritas akuntansi/stok:
 * 1. RBAC: khusus pemegang izin `sales:void` (`owner`).
 * 2. Idempotency dan anti double-void: baris transaksi dikunci (`FOR UPDATE`) lalu diubah
 *    dengan conditional update `WHERE status = 'completed'` agar dua request paralel
 *    tidak bisa mengembalikan stok dua kali.
 * 3. Pengembalian stok atomik (`void_return`): seluruh potongan stok bertipe `sale`
 *    yang tercatat saat checkout dikembalikan sebagai baris ledger kompensasi baru
 *    (`referenceType: "void"`, `referenceId: saleId`) tanpa menghapus histori lama.
 * 4. Anti-deadlock: daftar ledger diurutkan berdasarkan `itemId` menaik sebelum
 *    mengunci `stock_levels` (`FOR UPDATE`), mengikuti urutan penguncian di checkout.
 * 5. Snapshot shift tetap utuh: total shift yang sudah ditutup tidak diubah secara retroaktif;
 *    laporan shift/penjualan memfilter `sales.status = 'completed'`.
 */
import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import {
  absQuantityDecimal,
  addQuantityDecimal,
  quantityToMillis,
} from "@/lib/money";
import type { VoidSaleParsedInput } from "@/lib/validators/sale";
import {
  findSaleByIdForUpdate,
  markSaleVoided,
} from "@/repositories/sale.repository";
import {
  getStockLevelForUpdate,
  incrementStock,
  insertStockLedger,
  listStockLedgerByReference,
} from "@/repositories/stock.repository";
import { getActorName } from "./actor";
import { recordAuditLog } from "./audit.service";
import type { TenantContext } from "./tenant-context";

/**
 * Hasil pembatalan transaksi penjualan yang dikembalikan ke API route atau UI.
 */
export interface VoidSaleResultDto {
  /** ID transaksi yang dibatalkan (UUIDv7). */
  id: string;
  /** Nomor struk transaksi yang dibatalkan. */
  receiptNumber: string;
  /** Status baru transaksi (selalu `"voided"`). */
  status: "voided";
  /** Alasan pembatalan yang diisi pemilik usaha. */
  voidReason: string;
  /** ID pengguna (`owner`) yang melakukan void. */
  voidedBy: string;
  /** Waktu resmi pembatalan tercatat di server. */
  voidedAt: Date;
  /** Jumlah entri potongan stok item yang berhasil dikembalikan lewat ledger `void_return`. */
  restoredItemsCount: number;
}

/**
 * Membatalkan transaksi penjualan oleh owner secara atomik.
 * Mengembalikan stok item yang sebelumnya terpotong melalui ledger kompensasi `void_return`
 * tanpa menghapus histori ledger lama atau mengubah snapshot total shift yang sudah ditutup.
 *
 * @param ctx Konteks tenant dan peran pengguna (`owner`).
 * @param saleId ID transaksi yang ingin dibatalkan.
 * @param input Input pembatalan berisi alasan (`reason`) yang sudah tervalidasi.
 * @returns Ringkasan transaksi berstatus `voided` beserta jumlah item yang stoknya dipulihkan.
 * @throws {ForbiddenError} Jika peran tidak memiliki izin `sales:void`.
 * @throws {NotFoundError} Jika transaksi tidak ditemukan pada tenant ini.
 * @throws {ConflictError} Jika transaksi sudah dibatalkan, data stok outlet hilang, atau update stok gagal.
 */
export async function voidSale(
  ctx: TenantContext,
  saleId: string,
  input: VoidSaleParsedInput,
): Promise<VoidSaleResultDto> {
  if (!canAccess(ctx.role, "sales:void")) {
    throw new ForbiddenError(
      "Anda tidak memiliki izin untuk membatalkan transaksi.",
    );
  }

  const actorName = await getActorName(ctx);
  const voidedAt = new Date();

  return db.transaction(async (tx) => {
    // Kunci baris transaksi (FOR UPDATE) agar pembatalan paralel tidak saling mendahului.
    const sale = await findSaleByIdForUpdate(tx, ctx.tenantId, saleId);
    if (!sale) {
      throw new NotFoundError("Transaksi tidak ditemukan.");
    }

    if (sale.status === "voided") {
      throw new ConflictError("Transaksi sudah dibatalkan sebelumnya.");
    }

    // Guard kondisional (`WHERE status = 'completed'`) menjadi pengaman ganda terhadap double-void.
    const updated = await markSaleVoided(tx, {
      tenantId: ctx.tenantId,
      saleId,
      voidedBy: ctx.userId,
      voidReason: input.reason,
      voidedAt,
    });
    if (!updated) {
      throw new ConflictError("Transaksi sudah dibatalkan sebelumnya.");
    }

    // Ambil jejak pengurangan stok asli dari transaksi ini (referensi `sale`).
    const ledgerEntries = await listStockLedgerByReference(
      tx,
      ctx.tenantId,
      "sale",
      saleId,
    );
    // Hanya kembalikan entri pengurangan (`type === "sale"` dan delta negatif).
    // Urutkan per itemId menaik agar urutan row lock `stock_levels` konsisten dengan checkout
    // dan mencegah deadlock bila void serta checkout berjalan bersamaan.
    const deductedEntries = ledgerEntries
      .filter(
        (entry) =>
          entry.type === "sale" && entry.quantityDelta.trim().startsWith("-"),
      )
      .sort((left, right) => left.itemId.localeCompare(right.itemId));

    let restoredItemsCount = 0;

    for (const entry of deductedEntries) {
      const restoredQty = absQuantityDecimal(entry.quantityDelta);
      // Lewati entri bernilai nol agar tidak membuat baris ledger kompensasi yang tidak bermakna.
      if (quantityToMillis(restoredQty) === 0) {
        continue;
      }

      const key = {
        tenantId: ctx.tenantId,
        outletId: sale.outletId,
        itemId: entry.itemId,
      };

      const stock = await getStockLevelForUpdate(tx, key);
      if (!stock) {
        throw new ConflictError(
          "Data stok item tidak ditemukan di outlet ini.",
        );
      }

      const incremented = await incrementStock(tx, key, restoredQty);
      if (!incremented) {
        throw new ConflictError("Gagal mengembalikan stok item.");
      }

      const quantityAfter = addQuantityDecimal(stock.quantity, restoredQty);

      // Catat baris ledger baru bertipe `void_return` (append-only) sebagai kompensasi dari potongan `sale`.
      await insertStockLedger(tx, {
        id: uuidv7(),
        tenantId: ctx.tenantId,
        outletId: sale.outletId,
        itemId: entry.itemId,
        type: "void_return",
        quantityDelta: restoredQty,
        quantityAfter,
        reason: input.reason,
        referenceType: "void",
        referenceId: saleId,
        createdBy: ctx.userId,
      });

      restoredItemsCount += 1;
    }

    await recordAuditLog(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorNameSnapshot: actorName,
      actorRole: ctx.role,
      ipAddress: ctx.auditMeta?.ipAddress,
      userAgent: ctx.auditMeta?.userAgent,
      action: "sale.voided",
      entityType: "sale",
      entityId: saleId,
      beforeValue: {
        status: "completed",
        total: sale.total,
        receiptNumber: sale.receiptNumber,
      },
      afterValue: {
        status: "voided",
        voidReason: input.reason,
      },
    });

    return {
      id: sale.id,
      receiptNumber: sale.receiptNumber,
      status: "voided",
      voidReason: input.reason,
      voidedBy: ctx.userId,
      voidedAt,
      restoredItemsCount,
    };
  });
}
