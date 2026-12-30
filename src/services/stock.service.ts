/**
 * @file stock.service.ts
 * Layanan manajemen stok barang per outlet dan pencatatan buku besar stok (`stock_ledger`).
 *
 * Arsitektur berlapis:
 * Route/Action -> Validator Zod (`@/lib/validators/stock`) -> `stock.service.ts`
 *   -> Repository (`item`, `stock`) -> MySQL, disertai pencatatan `audit_logs`.
 *
 * Jaminan keamanan, presisi, dan integritas stok:
 * 1. RBAC: baca ringkasan stok memakai `items:view` atau `stock:manage` (`owner` dan `cashier`),
 *    sedangkan mutasi stok manual (`purchase_in` / `adjustment`) khusus `stock:manage` (`owner`).
 * 2. Presisi kuantitas desimal: seluruh validasi dan penjumlahan memakai satuan millis
 *    (bilangan bulat skala 1000 via `@/lib/money`) untuk menghindari galat floating-point.
 * 3. Penguncian konsisten: `adjustStock` mengunci baris `items` terlebih dahulu lalu
 *    `stock_levels` (`items -> stock_levels`), selaras dengan urutan lock checkout.
 * 4. Anti stok negatif dan histori append-only: pengurangan memakai conditional update
 *    `quantity >= abs(delta)` dan setiap mutasi selalu menulis baris baru ke `stock_ledger`
 *    bertipe `purchase_in` atau `adjustment` dengan `referenceType: "manual"`.
 */
import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import type { StockLedgerType, StockReferenceType } from "@/db/schema.mysql";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import {
  absQuantityDecimal,
  computeStockAfterDelta,
  isSignedWholeQuantity,
  signedQuantityToMillis,
} from "@/lib/money";
import type { AdjustStockParsedInput } from "@/lib/validators/stock";
import { findCheckoutItemsForUpdate } from "@/repositories/item.repository";
import {
  decrementStockIfAvailable,
  getStockLevelForUpdate,
  incrementStock,
  insertStockLedger,
  insertStockLevel,
  listRecentStockLedgerForOutlet,
  listStockLevelItemsForOutlet,
} from "@/repositories/stock.repository";
import { getActorName } from "./actor";
import { recordAuditLog } from "./audit.service";
import { resolveOutlet } from "./outlet-context";
import type { TenantContext } from "./tenant-context";

/**
 * Saldo stok terkini satu item barang pada outlet tertentu.
 */
export interface StockItemLevelDto {
  /** ID item master (UUIDv7). */
  itemId: string;
  /** Nama item katalog. */
  name: string;
  /** Kode SKU item, atau `null`. */
  sku: string | null;
  /** Kode barcode item, atau `null`. */
  barcode: string | null;
  /** Nama kategori item hasil left join, atau `null` jika tidak berkategori. */
  categoryName: string | null;
  /** ID satuan item. */
  unitId: string;
  /** Nama lengkap satuan item. */
  unitName: string;
  /** Simbol satuan (mis. pcs, kg). */
  unitSymbol: string;
  /** Apakah satuan mengizinkan input kuantitas desimal. */
  unitAllowDecimal: boolean;
  /** Saldo stok dalam format string desimal 3 angka di belakang koma (default `"0.000"`). */
  quantity: string;
  /** Waktu pembaruan saldo stok terakhir, atau `null` jika belum pernah ada baris `stock_levels`. */
  updatedAt: Date | null;
}

/**
 * Satu entri mutasi pada buku besar stok (`stock_ledger`).
 */
export interface StockLedgerEntryDto {
  /** ID unik entri ledger (UUIDv7). */
  id: string;
  /** ID item yang mengalami mutasi. */
  itemId: string;
  /** Nama item hasil join dengan katalog. */
  itemName: string;
  /** Simbol satuan item. */
  unitSymbol: string;
  /** Penanda apakah item mendukung kuantitas desimal. */
  unitAllowDecimal: boolean;
  /** Jenis mutasi stok (mis. `purchase_in`, `adjustment`, `sale`, `void_return`). */
  type: StockLedgerType;
  /** Perubahan kuantitas bertanda (positif menambah, negatif mengurangi). */
  quantityDelta: string;
  /** Saldo stok tepat setelah mutasi ini diterapkan. */
  quantityAfter: string;
  /** Alasan mutasi yang diisi pengguna, atau `null`. */
  reason: string | null;
  /** Sumber referensi mutasi (`manual`, `sale`, atau `void`). */
  referenceType: StockReferenceType;
  /** ID dokumen sumber bila berasal dari transaksi atau void, atau `null` untuk manual. */
  referenceId: string | null;
  /** ID pengguna pencatat mutasi, atau `null`. */
  createdBy: string | null;
  /** Nama pengguna pencatat hasil left join, atau `null`. */
  actorName: string | null;
  /** Waktu mutasi dicatat. */
  createdAt: Date;
}

/**
 * Gabungan daftar saldo stok aktif dan riwayat mutasi terbaru satu outlet.
 */
export interface StockOverviewDto {
  /** ID outlet hasil resolusi. */
  outletId: string;
  /** Daftar barang aktif dengan pelacakan stok aktif (`trackStock = true`). */
  items: StockItemLevelDto[];
  /** Riwayat mutasi stok terbaru (dibatasi `DEFAULT_LEDGER_LIMIT`). */
  ledger: StockLedgerEntryDto[];
}

/**
 * Hasil mutasi stok manual (`purchase_in` atau `adjustment`) yang baru disimpan.
 */
export interface StockAdjustmentResultDto {
  /** ID outlet tempat stok berubah. */
  outletId: string;
  /** ID item yang dimutasi. */
  itemId: string;
  /** Nama item yang dimutasi. */
  itemName: string;
  /** Simbol satuan item. */
  unitSymbol: string;
  /** Tipe mutasi yang dilakukan (`purchase_in` atau `adjustment`). */
  type: "purchase_in" | "adjustment";
  /** Saldo stok sebelum mutasi. */
  quantityBefore: string;
  /** Nilai perubahan stok bertanda. */
  quantityDelta: string;
  /** Saldo stok setelah mutasi. */
  quantityAfter: string;
  /** Alasan mutasi yang wajib dicatat ke ledger dan audit log. */
  reason: string;
  /** ID entri `stock_ledger` yang baru dibuat. */
  ledgerId: string;
  /** Timestamp pencatatan mutasi. */
  createdAt: Date;
}

// Batas baris ledger terbaru yang dimuat halaman ringkasan stok.
const DEFAULT_LEDGER_LIMIT = 50;

/**
 * Mengambil saldo stok barang aktif beserta 50 riwayat mutasi ledger terbaru untuk satu outlet.
 *
 * @param ctx Konteks tenant dan peran pengguna (`owner` atau `cashier`).
 * @param options Opsi filter `outletId`, kata kunci `search` (nama, SKU, atau barcode),
 *   dan `includeLedger` (default `true`; set `false` bila pemanggil hanya butuh saldo stok).
 * @returns Ringkasan saldo stok item dan daftar mutasi ledger terbaru.
 * @throws {ForbiddenError} Jika peran tidak memiliki `items:view` maupun `stock:manage`.
 * @throws {ValidationError} Jika pengguna multi-outlet belum memilih outlet.
 * @throws {NotFoundError} Jika outlet tidak ditemukan atau tidak aktif.
 */
export async function listStockOverview(
  ctx: TenantContext,
  options: { outletId?: string; search?: string; includeLedger?: boolean } = {},
): Promise<StockOverviewDto> {
  if (!canAccess(ctx.role, "items:view") && !canAccess(ctx.role, "stock:manage")) {
    throw new ForbiddenError("Anda tidak memiliki izin melihat data stok.");
  }

  const outletId = await resolveOutlet(ctx, options.outletId);
  const shouldIncludeLedger = options.includeLedger !== false;

  // Ambil daftar saldo stok dan (bila diminta) histori ledger secara paralel agar waktu muat lebih singkat.
  const [itemRows, ledgerRows] = await Promise.all([
    listStockLevelItemsForOutlet(db, {
      tenantId: ctx.tenantId,
      outletId,
      search: options.search,
    }),
    shouldIncludeLedger
      ? listRecentStockLedgerForOutlet(
          db,
          ctx.tenantId,
          outletId,
          DEFAULT_LEDGER_LIMIT,
        )
      : Promise.resolve([]),
  ]);

  return {
    outletId,
    items: itemRows.map((row) => ({
      itemId: row.itemId,
      name: row.name,
      sku: row.sku,
      barcode: row.barcode,
      categoryName: row.categoryName ?? null,
      unitId: row.unitId,
      unitName: row.unitName,
      unitSymbol: row.unitSymbol,
      unitAllowDecimal: row.unitAllowDecimal,
      // Barang yang belum pernah memiliki baris stock_levels ditampilkan dengan saldo awal "0.000".
      quantity: row.quantity ?? "0.000",
      updatedAt: row.updatedAt ?? null,
    })),
    ledger: ledgerRows.map((row) => ({
      id: row.id,
      itemId: row.itemId,
      itemName: row.itemName,
      unitSymbol: row.unitSymbol,
      unitAllowDecimal: row.unitAllowDecimal,
      type: row.type,
      quantityDelta: row.quantityDelta,
      quantityAfter: row.quantityAfter,
      reason: row.reason ?? null,
      referenceType: row.referenceType,
      referenceId: row.referenceId ?? null,
      createdBy: row.createdBy ?? null,
      actorName: row.actorName ?? null,
      createdAt: row.createdAt,
    })),
  };
}

/**
 * Mencatat barang masuk (`purchase_in`) atau penyesuaian manual (`adjustment`)
 * secara atomik dengan mengunci baris `items` lalu `stock_levels` outlet.
 *
 * Aturan bisnis:
 * - `purchase_in` hanya menerima delta positif (> 0).
 * - `adjustment` menerima delta positif maupun negatif, tetapi tidak boleh nol.
 * - Hanya item bertipe `barang` dengan `trackStock = true` yang dapat disesuaikan.
 * - Kuantitas desimal hanya boleh untuk item yang satuannya mengizinkan desimal.
 * - Saldo akhir tidak boleh negatif (`ConflictError`).
 *
 * @param ctx Konteks tenant dan peran pengguna (`owner`).
 * @param input Input mutasi stok tervalidasi (`outletId`, `itemId`, `type`, `quantityDelta`, `reason`).
 * @returns Ringkasan saldo sebelum/sesudah dan ID entri `stock_ledger` yang tercatat.
 * @throws {ForbiddenError} Jika peran tidak memiliki izin `stock:manage`.
 * @throws {ValidationError} Jika format delta, tanda delta, tipe item, atau aturan desimal dilanggar.
 * @throws {NotFoundError} Jika item tidak ditemukan pada tenant ini.
 * @throws {ConflictError} Jika mutasi membuat stok negatif atau gagal memperbarui baris stok secara atomik.
 */
export async function adjustStock(
  ctx: TenantContext,
  input: AdjustStockParsedInput,
): Promise<StockAdjustmentResultDto> {
  if (!canAccess(ctx.role, "stock:manage")) {
    throw new ForbiddenError(
      "Anda tidak memiliki izin untuk mengelola penyesuaian stok.",
    );
  }

  // Parse ke millis bulat di luar transaksi agar format salah gagal cepat tanpa membuka lock DB.
  let requestedDeltaMillis: number;
  try {
    requestedDeltaMillis = signedQuantityToMillis(input.quantityDelta);
  } catch (error) {
    throw new ValidationError(
      error instanceof RangeError
        ? error.message
        : "Jumlah mutasi stok tidak valid.",
      { quantityDelta: ["Format jumlah mutasi stok tidak valid"] },
    );
  }

  // `purchase_in` berarti barang datang menambah stok, sehingga tidak boleh nol atau negatif.
  if (input.type === "purchase_in" && requestedDeltaMillis <= 0) {
    throw new ValidationError("Jumlah barang masuk harus lebih dari 0.", {
      quantityDelta: ["Jumlah barang masuk harus lebih dari 0"],
    });
  }

  // `adjustment` boleh menambah (selisih lebih) atau mengurangi (rusak/hilang), asalkan tidak nol.
  if (input.type === "adjustment" && requestedDeltaMillis === 0) {
    throw new ValidationError("Selisih penyesuaian stok tidak boleh nol.", {
      quantityDelta: ["Selisih penyesuaian stok tidak boleh nol"],
    });
  }

  const outletId = await resolveOutlet(ctx, input.outletId);
  const actorName = await getActorName(ctx);
  const createdAt = new Date();

  return db.transaction(async (tx) => {
    // Kunci baris item dulu sebelum baris stock_levels agar urutan lock konsisten dengan checkout.
    const [item] = await findCheckoutItemsForUpdate(tx, ctx.tenantId, [
      input.itemId,
    ]);
    if (!item) {
      throw new NotFoundError("Item tidak ditemukan.");
    }

    if (item.type !== "barang" || !item.trackStock) {
      throw new ValidationError(
        `Item ${item.name} bukan barang dengan pelacakan stok aktif.`,
        {
          itemId: ["Hanya item bertipe barang dengan lacak stok aktif yang dapat disesuaikan"],
        },
      );
    }

    if (!item.unitAllowDecimal && !isSignedWholeQuantity(input.quantityDelta)) {
      throw new ValidationError(
        `Item ${item.name} tidak boleh menggunakan kuantitas desimal.`,
        {
          quantityDelta: ["Kuantitas harus bilangan bulat untuk item ini"],
        },
      );
    }

    const key = {
      tenantId: ctx.tenantId,
      outletId,
      itemId: item.id,
    };

    const existingStock = await getStockLevelForUpdate(tx, key);
    const quantityBefore = existingStock?.quantity ?? "0.000";

    let computed: ReturnType<typeof computeStockAfterDelta>;
    try {
      computed = computeStockAfterDelta(quantityBefore, input.quantityDelta);
    } catch (error) {
      throw new ValidationError(
        error instanceof RangeError
          ? error.message
          : "Jumlah stok melebihi batas yang didukung.",
        { quantityDelta: ["Jumlah mutasi melebihi batas yang didukung"] },
      );
    }

    if (computed.afterMillis < 0 || computed.quantityAfter === null) {
      throw new ConflictError(
        `Stok ${item.name} tidak boleh menjadi negatif (tersedia ${quantityBefore} ${item.unitSymbol}).`,
      );
    }

    let stockLevelId: string;
    if (!existingStock) {
      // Baris stock_levels pertama dibuat saat item pertama kali menerima stok di outlet ini.
      stockLevelId = uuidv7();
      await insertStockLevel(tx, {
        id: stockLevelId,
        ...key,
        quantity: computed.quantityAfter,
      });
    } else if (computed.deltaMillis > 0) {
      const incremented = await incrementStock(
        tx,
        key,
        absQuantityDecimal(computed.deltaDecimal),
      );
      if (!incremented) {
        throw new ConflictError(`Gagal memperbarui stok ${item.name}.`);
      }
      stockLevelId = existingStock.id;
    } else {
      // Pengurangan memakai syarat SQL `quantity >= abs(delta)` agar stok tidak pernah minus akibat balapan.
      const decremented = await decrementStockIfAvailable(
        tx,
        key,
        absQuantityDecimal(computed.deltaDecimal),
      );
      if (!decremented) {
        throw new ConflictError(`Stok ${item.name} tidak mencukupi.`);
      }
      stockLevelId = existingStock.id;
    }

    // Buku besar stok bersifat append-only: setiap mutasi menambah baris baru dengan referensi `manual`.
    const ledgerId = uuidv7();
    await insertStockLedger(tx, {
      id: ledgerId,
      ...key,
      type: input.type,
      quantityDelta: computed.deltaDecimal,
      quantityAfter: computed.quantityAfter,
      reason: input.reason,
      referenceType: "manual",
      referenceId: null,
      createdBy: ctx.userId,
    });

    await recordAuditLog(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorNameSnapshot: actorName,
      actorRole: ctx.role,
      ipAddress: ctx.auditMeta?.ipAddress,
      userAgent: ctx.auditMeta?.userAgent,
      action: "stock.adjusted",
      entityType: "stock_level",
      entityId: stockLevelId,
      beforeValue: {
        outletId,
        itemId: item.id,
        itemName: item.name,
        quantity: quantityBefore,
      },
      afterValue: {
        outletId,
        itemId: item.id,
        itemName: item.name,
        type: input.type,
        quantityDelta: computed.deltaDecimal,
        quantityAfter: computed.quantityAfter,
        reason: input.reason,
      },
    });

    return {
      outletId,
      itemId: item.id,
      itemName: item.name,
      unitSymbol: item.unitSymbol,
      type: input.type,
      quantityBefore,
      quantityDelta: computed.deltaDecimal,
      quantityAfter: computed.quantityAfter,
      reason: input.reason,
      ledgerId,
      createdAt,
    };
  });
}