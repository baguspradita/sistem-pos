/**
 * @file checkout.service.ts
 * Layanan orkestrasi transaksi checkout POS (tunai maupun non-tunai) end-to-end.
 *
 * Arsitektur berlapis:
 * Route/Action -> Validator Zod (`@/lib/validators/sale`) -> `checkout.service.ts`
 *   -> Repository (`@/repositories/*`) + Strategy (`./payment-strategy`)
 *   -> Layanan pendukung (`audit`, `analytics`, `outlet-context`, `actor`).
 *
 * Jaminan konsistensi dan keandalan yang ditegakkan di file ini:
 * 1. RBAC (`pos:operate`) dan resolusi/isolasi tenant serta outlet.
 * 2. Idempotency berbasis `input.idempotencyKey` (cek cepat di luar transaksi,
 *    re-check di dalam transaksi, dan fallback `ER_DUP_ENTRY` saat request paralel).
 * 3. Atomisitas penuh: nomor struk, header penjualan, stok, `stock_ledger`,
 *    pembayaran, audit log, dan event analytics dieksekusi dalam satu `db.transaction`.
 * 4. Penguncian baris (`FOR UPDATE`) dengan urutan deterministik untuk mencegah
 *    race condition dan deadlock: baris `shifts` -> `items` terurut `id` ->
 *    `sale_counters` (atomik `ON DUPLICATE KEY UPDATE`) -> `stock_levels` terurut `id`.
 * 5. Integritas finansial: harga, status aktif, dan total akhir selalu dihitung ulang
 *    dari data server (bukan mempercayai nominal dari klien), dengan penanda
 *    `hasPriceDiscrepancy` bila total klien berbeda dari total server.
 * 6. Penanganan error DB: `isMysqlDuplicateEntryError` (`ER_DUP_ENTRY` / errno `1062`)
 *    ditangani untuk balapan idempotency. Deadlock (`ER_LOCK_DEADLOCK` / `1213`)
 *    dicegah secara struktural lewat pengurutan lock konsisten, tidak di-retry di sini.
 */
import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import { analyticsEvents } from "@/db/schema.mysql";
import type { PaymentMethodType, SaleStatus } from "@/db/schema.mysql";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import { businessDateKey, formatReceiptNumber } from "@/lib/datetime";
import { isMysqlDuplicateEntryError } from "@/lib/db/errors";
import {
  calculateSaleTotals,
  isWholeQuantity,
  multiplyMoney,
  negateQuantityDecimal,
  quantityToMillis,
  subtractQuantityDecimal,
} from "@/lib/money";
import type { CreateSaleParsedInput } from "@/lib/validators/sale";
import {
  findCheckoutItemsForUpdate,
  type CheckoutItemRow,
} from "@/repositories/item.repository";
import {
  insertPayment,
  listPaymentsBySale,
} from "@/repositories/payment.repository";
import { findPaymentMethodById } from "@/repositories/payment-method.repository";
import { nextSaleNumber } from "@/repositories/sale-counter.repository";
import {
  countCompletedSalesByCashier,
  findSaleById,
  findSaleByIdempotencyKey,
  insertSale,
  insertSaleItems,
  listSaleItems,
} from "@/repositories/sale.repository";
import {
  findOpenShiftByOutlet,
  findOpenShiftByOutletForUpdate,
} from "@/repositories/shift.repository";
import {
  decrementStockIfAvailable,
  getStockLevelForUpdate,
  insertStockLedger,
} from "@/repositories/stock.repository";
import { findTenantBusinessSettings } from "@/repositories/tenant.repository";
import type { DbExecutor } from "@/repositories/types";
import { getActorName } from "./actor";
import { recordAnalyticsEvent } from "./analytics.service";
import { recordAuditLog } from "./audit.service";
import { resolveOutlet } from "./outlet-context";
import { settlePayment } from "./payment-strategy";
import type { TenantContext } from "./tenant-context";

/**
 * Representasi satu baris item yang sudah dibekukan (snapshot) dalam hasil checkout.
 */
export interface CheckoutSaleItemDto {
  /** ID item master pada katalog; dapat bernilai `null` bila item sudah dihapus. */
  itemId: string | null;
  /** Snapshot nama item saat transaksi dibuat. */
  name: string;
  /** Snapshot nama satuan item saat transaksi dibuat. */
  unitName: string;
  /** Snapshot aturan apakah satuan mendukung kuantitas desimal. */
  unitAllowDecimal: boolean;
  /** Snapshot harga satuan (dalam satuan rupiah bulat) dari database server. */
  unitPrice: number;
  /** Kuantitas terjual dalam format string desimal agar presisi tetap terjaga. */
  quantity: string;
  /** Subtotal baris hasil perkalian `unitPrice * quantity` di server. */
  subtotal: number;
}

/**
 * Kontrak data hasil transaksi checkout yang dikembalikan ke API route atau UI.
 */
export interface CheckoutSaleDto {
  /** ID unik transaksi (UUIDv7). */
  id: string;
  /** Nomor struk harian unik per outlet, dibentuk dari tanggal bisnis dan counter. */
  receiptNumber: string;
  /** Status siklus hidup transaksi (saat checkout baru selalu completed). */
  status: SaleStatus;
  /** ID outlet tempat transaksi berlangsung. */
  outletId: string;
  /** ID shift kasir yang sedang terbuka, atau `null` jika modul shift nonaktif. */
  shiftId: string | null;
  /** Total harga seluruh baris sebelum penyesuaian (saat ini sama dengan `total`). */
  subtotal: number;
  /** Total akhir transaksi yang sah menurut perhitungan server. */
  total: number;
  /** Total versi klien yang dikirim saat checkout untuk keperluan rekonsiliasi. */
  clientTotal: number;
  /** Bernilai `true` bila `clientTotal !== total` (mis. harga katalog baru berubah). */
  hasPriceDiscrepancy: boolean;
  /** Nominal uang tunai diterima; `null` untuk metode pembayaran non-tunai. */
  cashReceived: number | null;
  /** Nominal kembalian tunai; `null` untuk metode pembayaran non-tunai. */
  changeAmount: number | null;
  /** Nomor referensi pembayaran (mis. QRIS/transfer) bila diisi atau diwajibkan. */
  referenceNumber: string | null;
  /** Snapshot metode pembayaran yang dipakai transaksi ini, jika record tersedia. */
  paymentMethod: {
    name: string;
    type: PaymentMethodType;
  } | null;
  /** Waktu resmi transaksi dicatat oleh server. */
  soldAt: Date;
  /** Daftar snapshot seluruh item dalam transaksi. */
  items: CheckoutSaleItemDto[];
}

/**
 * Struktur kerja internal per baris keranjang setelah validasi item dan harga server.
 */
interface CheckoutLine {
  /** Data item master yang telah dikunci (`FOR UPDATE`) dari database. */
  item: CheckoutItemRow;
  /** Kuantitas baris tervalidasi (string desimal). */
  quantity: string;
  /** Subtotal baris yang sudah dihitung di server. */
  subtotal: number;
}

/**
 * Memuat ulang data lengkap transaksi beserta item dan pembayaran untuk membentuk DTO respons.
 * Dipakai baik di dalam transaksi (membaca state belum commit lewat `tx`) maupun di luar
 * transaksi (saat mengembalikan hasil idempotent dari transaksi sebelumnya lewat `db`).
 *
 * @param exec Executor Drizzle (`db` atau `tx`) sesuai konteks pemanggilan.
 * @param tenantId ID tenant pemilik transaksi untuk isolasi data.
 * @param saleId ID transaksi yang akan dimuat.
 * @returns DTO lengkap transaksi checkout.
 * @throws {NotFoundError} Jika record transaksi tidak ditemukan untuk tenant tersebut.
 */
async function loadSaleResult(
  exec: DbExecutor,
  tenantId: string,
  saleId: string,
): Promise<CheckoutSaleDto> {
  const sale = await findSaleById(exec, tenantId, saleId);
  if (!sale) {
    throw new NotFoundError("Transaksi tidak ditemukan.");
  }

  // Ambil daftar item dan record pembayaran secara paralel agar latensi lebih rendah.
  const [items, payments] = await Promise.all([
    listSaleItems(exec, tenantId, saleId),
    listPaymentsBySale(exec, tenantId, saleId),
  ]);

  // Satu transaksi checkout saat ini menyimpan satu metode pembayaran utama.
  const payment = payments[0];

  return {
    id: sale.id,
    receiptNumber: sale.receiptNumber,
    status: sale.status,
    outletId: sale.outletId,
    shiftId: sale.shiftId,
    subtotal: sale.subtotal,
    total: sale.total,
    clientTotal: sale.clientTotal,
    hasPriceDiscrepancy: sale.hasPriceDiscrepancy,
    cashReceived: payment?.cashReceived ?? null,
    changeAmount: payment?.changeAmount ?? null,
    referenceNumber: payment?.referenceNumber ?? null,
    paymentMethod: payment
      ? { name: payment.methodNameSnapshot, type: payment.methodType }
      : null,
    soldAt: sale.soldAt,
    items: items.map((item) => ({
      itemId: item.itemId,
      name: item.itemNameSnapshot,
      unitName: item.unitNameSnapshot,
      unitAllowDecimal: item.unitAllowDecimalSnapshot,
      unitPrice: item.priceSnapshot,
      quantity: item.quantity,
      subtotal: item.subtotal,
    })),
  };
}

/**
 * Memproses transaksi checkout POS (pembayaran tunai maupun non-tunai) secara atomik.
 * Seluruh penulisan berjalan dalam satu `db.transaction`: counter nomor struk harian,
 * header penjualan, validasi dan pengurangan stok, entri `stock_ledger`, item snapshot,
 * record pembayaran, audit log, serta event analytics.
 *
 * @param ctx Konteks autentikasi dan tenant pelaku transaksi (`tenantId`, `userId`, `role`).
 * @param input Payload checkout tervalidasi dari schema Zod (outlet, item, idempotencyKey, pembayaran).
 * @returns DTO transaksi lengkap, termasuk pengembalian transaksi lama jika `idempotencyKey` duplikat.
 * @throws {ForbiddenError} Jika role pengguna tidak memiliki izin `pos:operate`.
 * @throws {NotFoundError} Jika pengaturan usaha atau salah satu item tidak ditemukan.
 * @throws {ConflictError} Jika modul shift wajib dibuka namun tidak ada shift aktif, atau stok tidak cukup.
 * @throws {ValidationError} Jika metode pembayaran tidak aktif, item nonaktif, kuantitas desimal melanggar aturan satuan, atau detail pembayaran tidak valid.
 */
export async function createSale(
  ctx: TenantContext,
  input: CreateSaleParsedInput,
): Promise<CheckoutSaleDto> {
  // 1. Pemeriksaan RBAC: pastikan role pengguna boleh mengoperasikan kasir (owner & cashier).
  if (!canAccess(ctx.role, "pos:operate")) {
    throw new ForbiddenError("Anda tidak memiliki izin membuat transaksi.");
  }

  // 2. Resolusi dan isolasi outlet: pastikan outlet memang milik tenant aktif dan dapat diakses.
  const outletId = await resolveOutlet(ctx, input.outletId);

  // 3. Fast-path idempotency di luar transaksi: bila retry jaringan atau double-click mengirim
  //    idempotencyKey yang sudah sukses tersimpan, langsung kembalikan transaksi sebelumnya tanpa lock.
  const existing = await findSaleByIdempotencyKey(
    db,
    ctx.tenantId,
    input.idempotencyKey,
  );
  if (existing) {
    return loadSaleResult(db, ctx.tenantId, existing.id);
  }

  // 4. Prasyarat read-only sebelum membuka transaksi (fail-fast agar durasi lock DB sesingkat mungkin).
  const tenant = await findTenantBusinessSettings(db, ctx.tenantId);
  if (!tenant) {
    throw new NotFoundError("Pengaturan usaha tidak ditemukan.");
  }

  // Jika fitur shift aktif, lakukan pengecekan awal shift terbuka sebelum masuk ke transaksi.
  if (tenant.moduleShift) {
    const openShift = await findOpenShiftByOutlet(db, ctx.tenantId, outletId);
    if (!openShift) {
      throw new ConflictError(
        "Buka kasir terlebih dahulu sebelum membuat transaksi.",
      );
    }
  }

  // Pastikan metode pembayaran milik tenant yang sama dan masih aktif.
  const paymentMethod = await findPaymentMethodById(
    db,
    ctx.tenantId,
    input.payment.methodId,
  );
  if (!paymentMethod || !paymentMethod.isActive) {
    throw new ValidationError(
      "Metode pembayaran tidak ditemukan atau tidak aktif.",
    );
  }

  // Snapshot nama aktor diambil di luar transaksi agar tidak memperpanjang masa tahan row lock.
  const actorName = await getActorName(ctx);

  try {
    // 5. Batas transaksi atomik: semua langkah di bawah berhasil bersama atau di-rollback penuh.
    return await db.transaction(async (tx) => {
      // Re-check idempotency di dalam transaksi untuk menutup celah balapan (race condition)
      // antara pengecekan awal di luar transaksi dan penyisipan baris baru.
      const duplicate = await findSaleByIdempotencyKey(
        tx,
        ctx.tenantId,
        input.idempotencyKey,
      );
      if (duplicate) {
        return loadSaleResult(tx, ctx.tenantId, duplicate.id);
      }

      // Urutan lock #1: kunci baris shift terbuka agar closeShift paralel tidak bisa
      // menutup shift ini sebelum transaksi checkout selesai.
      const shift = await findOpenShiftByOutletForUpdate(
        tx,
        ctx.tenantId,
        outletId,
      );
      // Cek ulang setelah memperoleh lock untuk mencegah kondisi TOCTOU (time-of-check to time-of-use).
      if (tenant.moduleShift && !shift) {
        throw new ConflictError(
          "Buka kasir terlebih dahulu sebelum membuat transaksi.",
        );
      }

      // Urutan lock #2: deduplikasi dan urutkan ID item secara deterministik sebelum `FOR UPDATE`
      // agar dua transaksi paralel yang membeli item sama tidak saling tunggu (anti-deadlock).
      const itemIds = Array.from(
        new Set(input.items.map((line) => line.itemId)),
      ).sort();
      // Harga, status aktif, dan aturan satuan selalu dibaca dari database di bawah lock,
      // bukan mempercayai nilai yang dikirim klien.
      const itemRows = await findCheckoutItemsForUpdate(
        tx,
        ctx.tenantId,
        itemIds,
      );

      if (itemRows.length !== itemIds.length) {
        throw new NotFoundError("Sebagian item tidak ditemukan.");
      }

      // Indeks O(1) berbasis Map untuk menghindari pencarian linear O(n^2) saat memetakan baris.
      const itemById = new Map(itemRows.map((item) => [item.id, item]));

      // 6. Validasi bisnis tiap baris keranjang dan hitung subtotal berdasarkan harga server.
      const lines: CheckoutLine[] = input.items.map((line, index) => {
        const item = itemById.get(line.itemId);
        if (!item) {
          throw new NotFoundError("Sebagian item tidak ditemukan.");
        }
        if (!item.isActive) {
          throw new ValidationError(`Item ${item.name} sudah tidak aktif.`);
        }
        // Cegah kuantitas pecahan pada satuan yang tidak mengizinkan desimal (mis. pcs/porsi).
        if (!item.unitAllowDecimal && !isWholeQuantity(line.quantity)) {
          throw new ValidationError(
            `Item ${item.name} tidak boleh menggunakan kuantitas desimal.`,
            {
              [`items.${index}.quantity`]: [
                "Kuantitas harus bilangan bulat untuk item ini",
              ],
            },
          );
        }

        return {
          item,
          quantity: line.quantity,
          // Perkalian uang memakai helper presisi agar terhindar dari galat floating point JS.
          subtotal: multiplyMoney(item.price, line.quantity),
        };
      });

      // Hitung ulang total transaksi resmi dari harga server.
      const totals = calculateSaleTotals(
        lines.map((line) => ({
          unitPrice: line.item.price,
          quantity: line.quantity,
        })),
      );

      // 7. Strategi pembayaran: validasi aturan tunai (uang diterima & kembalian) atau
      //    non-tunai (tanpa cashReceived, nomor referensi wajib bila diaktifkan metode).
      const settlement = settlePayment(
        totals.total,
        {
          name: paymentMethod.name,
          type: paymentMethod.type,
          requiresReference: paymentMethod.requiresReference,
        },
        input.payment,
      );

      // 8. Penomoran struk harian atomik per (tenant, outlet, dateKey).
      //    `businessDateKey` mengikuti zona waktu usaha agar reset counter tepat pukul 00:00 lokal.
      //    `nextSaleNumber` memakai `INSERT ... ON DUPLICATE KEY UPDATE` pada `sale_counters`
      //    sehingga dua checkout paralel tidak pernah menerima nomor struk kembar.
      const soldAt = new Date();
      const dateKey = businessDateKey(soldAt, tenant.timezone);
      const sequence = await nextSaleNumber(
        tx,
        ctx.tenantId,
        outletId,
        dateKey,
      );
      const receiptNumber = formatReceiptNumber(dateKey, sequence);
      const saleId = uuidv7();
      // Catat bila total dari klien berbeda dengan total server (mis. harga baru diubah pemilik).
      const hasPriceDiscrepancy = input.clientTotal !== totals.total;

      // 9. Simpan header transaksi terlebih dahulu agar ID tersedia untuk referensi FK & stock_ledger.
      await insertSale(tx, {
        id: saleId,
        tenantId: ctx.tenantId,
        outletId,
        shiftId: shift?.id ?? null,
        cashierId: ctx.userId,
        idempotencyKey: input.idempotencyKey,
        receiptNumber,
        subtotal: totals.subtotal,
        total: totals.total,
        clientTotal: input.clientTotal,
        hasPriceDiscrepancy,
        soldAt,
      });

      // Rekam milestone aktivasi kasir baru jika ini adalah transaksi selesai pertamanya.
      if (ctx.role === "cashier") {
        const cashierSaleCount = await countCompletedSalesByCashier(
          tx,
          ctx.tenantId,
          ctx.userId,
        );
        if (cashierSaleCount === 1) {
          await recordAnalyticsEvent(tx, {
            tenantId: ctx.tenantId,
            eventName: "first_transaction_by_new_cashier",
            properties: { outletId },
          });
        }
      }

      // Helper lokal pembentuk kunci komposit stok per (tenant, outlet, item).
      const stockKey = (itemId: string) => ({
        tenantId: ctx.tenantId,
        outletId,
        itemId,
      });

      // Urutan lock #3: urutkan baris berdasarkan `item.id` sebelum mengunci `stock_levels`
      // agar urutan perolehan row lock konsisten lintas transaksi konkuren (anti-deadlock).
      const sortedLines = [...lines].sort((left, right) =>
        left.item.id.localeCompare(right.item.id),
      );

      // 10. Pengurangan stok dan pencatatan buku besar stok (stock_ledger) secara atomik.
      for (const line of sortedLines) {
        // Lewati jika modul stok usaha nonaktif atau item tidak melacak stok (mis. item jasa).
        if (!tenant.moduleStock || !line.item.trackStock) continue;

        const key = stockKey(line.item.id);
        // Kunci baris saldo stok outlet untuk mencegah race condition overselling.
        const stock = await getStockLevelForUpdate(tx, key);
        if (!stock) {
          throw new ConflictError(
            `Stok ${line.item.name} belum tersedia di outlet ini.`,
          );
        }

        // Bandingkan stok dalam satuan integer milis agar akurat untuk kuantitas desimal.
        const beforeMillis = quantityToMillis(stock.quantity);
        const lineMillis = quantityToMillis(line.quantity);
        if (beforeMillis < lineMillis) {
          throw new ConflictError(`Stok ${line.item.name} tidak cukup.`);
        }

        // Lapisan pertahanan kedua: UPDATE bersyarat `quantity >= line.quantity` di level SQL.
        // Bila tidak ada baris terpengaruh, stok tidak cukup sehingga seluruh transaksi di-rollback.
        const decremented = await decrementStockIfAvailable(
          tx,
          key,
          line.quantity,
        );
        if (!decremented) {
          throw new ConflictError(`Stok ${line.item.name} tidak cukup.`);
        }

        // Tulis jejak mutasi immutable di stock_ledger (delta negatif untuk penjualan).
        await insertStockLedger(tx, {
          id: uuidv7(),
          ...key,
          type: "sale",
          quantityDelta: negateQuantityDecimal(line.quantity),
          quantityAfter: subtractQuantityDecimal(stock.quantity, line.quantity),
          referenceType: "sale",
          referenceId: saleId,
          createdBy: ctx.userId,
        });
      }

      // 11. Simpan seluruh baris detail transaksi sebagai snapshot historis (kebal perubahan katalog).
      await insertSaleItems(
        tx,
        ctx.tenantId,
        saleId,
        lines.map((line) => ({
          id: uuidv7(),
          itemId: line.item.id,
          itemNameSnapshot: line.item.name,
          unitNameSnapshot: line.item.unitName,
          unitAllowDecimalSnapshot: line.item.unitAllowDecimal,
          priceSnapshot: line.item.price,
          quantity: line.quantity,
          subtotal: line.subtotal,
        })),
      );

      // 12. Simpan catatan pembayaran lengkap dengan snapshot metode pembayaran dan kembalian.
      await insertPayment(tx, {
        id: uuidv7(),
        tenantId: ctx.tenantId,
        saleId,
        paymentMethodId: paymentMethod.id,
        methodNameSnapshot: paymentMethod.name,
        methodType: paymentMethod.type,
        amount: settlement.amount,
        cashReceived: settlement.cashReceived,
        changeAmount: settlement.changeAmount,
        referenceNumber: settlement.referenceNumber,
      });

      // 13. Catat audit log dalam transaksi yang sama agar tidak ada penjualan tanpa jejak audit.
      await recordAuditLog(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        actorNameSnapshot: actorName,
        actorRole: ctx.role,
        ipAddress: ctx.auditMeta?.ipAddress,
        userAgent: ctx.auditMeta?.userAgent,
        action: "sale.created",
        entityType: "sale",
        entityId: saleId,
        afterValue: {
          receiptNumber,
          total: totals.total,
          itemCount: lines.length,
          paymentMethod: paymentMethod.name,
          cashReceived: settlement.cashReceived,
          changeAmount: settlement.changeAmount,
          referenceNumber: settlement.referenceNumber,
        },
      });

      // 14. Catat event analytics penjualan selesai dalam transaksi yang sama agar konsisten.
      await tx.insert(analyticsEvents).values({
        id: uuidv7(),
        tenantId: ctx.tenantId,
        eventName: "sale_completed",
        properties: {
          total: totals.total,
          itemCount: lines.length,
          paymentMethodType: paymentMethod.type,
        },
      });

      // Kembalikan state final transaksi yang dibaca lewat `tx` sebelum commit selesai.
      return loadSaleResult(tx, ctx.tenantId, saleId);
    });
  } catch (error) {
    // Jika dua request paralel dengan idempotencyKey identik sama-sama melewati cek awal
    // lalu salah satunya terbentur unique index MySQL (ER_DUP_ENTRY / errno 1062),
    // ambil transaksi pemenang dan kembalikan sebagai respons idempotent.
    if (isMysqlDuplicateEntryError(error)) {
      const racedSale = await findSaleByIdempotencyKey(
        db,
        ctx.tenantId,
        input.idempotencyKey,
      );
      if (racedSale) {
        return loadSaleResult(db, ctx.tenantId, racedSale.id);
      }
    }
    // Error lain (termasuk ConflictError, ValidationError, maupun error DB selain duplikat)
    // diteruskan apa adanya ke lapisan pemanggil.
    throw error;
  }
}
