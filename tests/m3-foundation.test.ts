import { and, eq, inArray } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { afterAll, describe, expect, it } from "vitest";
import { db, pool } from "@/db";
import {
  analyticsEvents,
  auditLogs,
  categories,
  items,
  loginAttempts,
  outlets,
  paymentMethods,
  payments,
  priceHistory,
  saleItems,
  sales,
  shifts,
  stockLedger,
  stockLevels,
  tenants,
  units,
  userOutlets,
  userSessions,
  users,
} from "@/db/schema.mysql";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import {
  MAX_MONEY_AMOUNT,
  addMoney,
  calculateSaleTotals,
  formatRupiah,
  multiplyMoney,
  subtractMoney,
  toQuantityDecimal,
} from "@/lib/money";
import { closeShiftSchema, openShiftSchema } from "@/lib/validators/shift";
import { createSaleSchema } from "@/lib/validators/sale";
import {
  findPaymentMethodById,
  listActivePaymentMethods,
} from "@/repositories/payment-method.repository";
import {
  insertPayment,
  sumCompletedCashPaymentsForShift,
} from "@/repositories/payment.repository";
import {
  findSaleById,
  findSaleByIdempotencyKey,
  insertSale,
  insertSaleItems,
  listSaleItems,
  markSaleVoided,
} from "@/repositories/sale.repository";
import {
  closeShift,
  findOpenShiftByOutlet,
  findShiftById,
  insertShift,
} from "@/repositories/shift.repository";
import {
  decrementStockIfAvailable,
  getStockLevel,
  incrementStock,
  insertStockLedger,
  listStockLedgerByReference,
} from "@/repositories/stock.repository";
import { registerOwnerAndTenant, type AuthResult } from "@/services/auth.service";
import { resolveOutlet } from "@/services/outlet-context";
import type { TenantContext } from "@/services/tenant-context";

const runId = uuidv7();
const trackedEmails = new Set<string>();
const trackedTenantIds = new Set<string>();

function makeTestEmail(label: string): string {
  const email = `m3-test-${runId}-${label}@example.test`.toLowerCase();
  trackedEmails.add(email);
  return email;
}

function toTenantContext(auth: AuthResult): TenantContext {
  return {
    tenantId: auth.user.tenantId,
    userId: auth.user.id,
    role: auth.user.role,
  };
}

async function registerTrackedTenant(label: string): Promise<AuthResult> {
  const auth = await registerOwnerAndTenant({
    businessName: `Usaha M3 ${label}`,
    businessType: "retail",
    timezone: "Asia/Jakarta",
    ownerName: `Pemilik ${label}`,
    email: makeTestEmail(label),
    password: "Password123!",
  });
  trackedTenantIds.add(auth.tenant.id);
  return auth;
}

async function getPrimaryOutletId(tenantId: string): Promise<string> {
  const [outlet] = await db
    .select({ id: outlets.id })
    .from(outlets)
    .where(eq(outlets.tenantId, tenantId))
    .limit(1);

  if (!outlet) throw new Error("Outlet utama tidak ditemukan");
  return outlet.id;
}

afterAll(async () => {
  try {
    const emailList = Array.from(trackedEmails);
    if (emailList.length > 0) {
      const orphanedUsers = await db
        .select({ tenantId: users.tenantId })
        .from(users)
        .where(inArray(users.email, emailList));
      for (const row of orphanedUsers) {
        trackedTenantIds.add(row.tenantId);
      }
    }

    const tenantIdList = Array.from(trackedTenantIds);
    if (tenantIdList.length > 0) {
      await db
        .delete(payments)
        .where(inArray(payments.tenantId, tenantIdList));
      await db
        .delete(saleItems)
        .where(inArray(saleItems.tenantId, tenantIdList));
      await db.delete(sales).where(inArray(sales.tenantId, tenantIdList));
      await db
        .delete(stockLedger)
        .where(inArray(stockLedger.tenantId, tenantIdList));
      await db
        .delete(stockLevels)
        .where(inArray(stockLevels.tenantId, tenantIdList));
      await db.delete(shifts).where(inArray(shifts.tenantId, tenantIdList));
      await db
        .delete(priceHistory)
        .where(inArray(priceHistory.tenantId, tenantIdList));
      await db.delete(items).where(inArray(items.tenantId, tenantIdList));
      await db
        .delete(categories)
        .where(inArray(categories.tenantId, tenantIdList));
      await db.delete(units).where(inArray(units.tenantId, tenantIdList));
      await db
        .delete(auditLogs)
        .where(inArray(auditLogs.tenantId, tenantIdList));
      await db
        .delete(analyticsEvents)
        .where(inArray(analyticsEvents.tenantId, tenantIdList));
      await db
        .delete(userSessions)
        .where(inArray(userSessions.tenantId, tenantIdList));
      await db
        .delete(userOutlets)
        .where(inArray(userOutlets.tenantId, tenantIdList));
      await db
        .delete(paymentMethods)
        .where(inArray(paymentMethods.tenantId, tenantIdList));
      await db.delete(users).where(inArray(users.tenantId, tenantIdList));
      await db.delete(outlets).where(inArray(outlets.tenantId, tenantIdList));
      await db.delete(tenants).where(inArray(tenants.id, tenantIdList));
    }

    if (emailList.length > 0) {
      await db
        .delete(loginAttempts)
        .where(inArray(loginAttempts.email, emailList));
    }
  } finally {
    await pool.end();
  }
});

describe("M3.1 aritmetika uang", () => {
  it("membulatkan perkalian kuantitas desimal ke Rupiah terdekat", () => {
    expect(multiplyMoney(1333, "0.250")).toBe(333);
    expect(multiplyMoney(18000, "2")).toBe(36000);
    expect(multiplyMoney(1, "0.500")).toBe(1);
    expect(multiplyMoney(1, "0.499")).toBe(0);
    expect(multiplyMoney(999, "0.001")).toBe(1);
  });

  it("menormalkan kuantitas ke tiga angka desimal", () => {
    expect(toQuantityDecimal(2)).toBe("2.000");
    expect(toQuantityDecimal("0.25")).toBe("0.250");
    expect(toQuantityDecimal("12.5")).toBe("12.500");
    expect(() => toQuantityDecimal("1.2345")).toThrow(RangeError);
    expect(() => toQuantityDecimal("02")).toThrow(RangeError);
    expect(() => toQuantityDecimal("1e3")).toThrow(RangeError);
  });

  it("menolak kuantitas nol di perkalian", () => {
    expect(() => multiplyMoney(10000, "0.000")).toThrow(RangeError);
  });

  it("menjumlahkan baris tanpa galat floating point", () => {
    const totals = calculateSaleTotals([
      { unitPrice: 18000, quantity: "2" },
      { unitPrice: 15000, quantity: "1" },
      { unitPrice: 5000, quantity: "0.500" },
    ]);

    expect(totals).toEqual({ subtotal: 53500, total: 53500 });
    expect(addMoney(36000, 15000, 2500)).toBe(53500);
    expect(subtractMoney(50000, 70000)).toBe(-20000);
  });

  it("menolak nominal di luar batas aman", () => {
    expect(() => multiplyMoney(MAX_MONEY_AMOUNT, "2")).toThrow(RangeError);
    expect(() => addMoney(MAX_MONEY_AMOUNT, 1)).toThrow(RangeError);
    expect(() => multiplyMoney(-1, "1")).toThrow(RangeError);
  });

  it("memformat Rupiah tanpa desimal dan dengan tanda negatif", () => {
    expect(formatRupiah(56000)).toBe("Rp 56.000");
    expect(formatRupiah(0)).toBe("Rp 0");
    expect(formatRupiah(-50000)).toBe("-Rp 50.000");
  });
});

describe("M3.1 validator penjualan dan shift", () => {
  const itemId = uuidv7();
  const methodId = uuidv7();

  it("menerima payload penjualan yang valid dan menormalkan kuantitas", () => {
    const parsed = createSaleSchema.safeParse({
      idempotencyKey: `sale-${runId}`,
      clientTotal: 36000,
      items: [{ itemId, quantity: "2" }],
      payment: { methodId, cashReceived: 50000 },
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.items[0].quantity).toBe("2.000");
    }
  });

  it("menolak kuantitas tidak valid, nol, dan duplikat item", () => {
    const base = {
      idempotencyKey: `sale-${runId}`,
      clientTotal: 10000,
      payment: { methodId },
    };

    expect(
      createSaleSchema.safeParse({
        ...base,
        items: [{ itemId, quantity: "1.2345" }],
      }).success,
    ).toBe(false);

    expect(
      createSaleSchema.safeParse({
        ...base,
        items: [{ itemId, quantity: "0" }],
      }).success,
    ).toBe(false);

    expect(
      createSaleSchema.safeParse({
        ...base,
        items: [
          { itemId, quantity: "1" },
          { itemId, quantity: "2" },
        ],
      }).success,
    ).toBe(false);

    expect(
      createSaleSchema.safeParse({ ...base, items: [] }).success,
    ).toBe(false);
  });

  it("menolak total dan kunci idempotensi yang tidak valid", () => {
    const items = [{ itemId, quantity: "1" }];

    expect(
      createSaleSchema.safeParse({
        idempotencyKey: `sale-${runId}`,
        clientTotal: 10000.5,
        items,
        payment: { methodId },
      }).success,
    ).toBe(false);

    expect(
      createSaleSchema.safeParse({
        idempotencyKey: "pendek",
        clientTotal: 10000,
        items,
        payment: { methodId },
      }).success,
    ).toBe(false);

    expect(
      createSaleSchema.safeParse({
        idempotencyKey: `sale-${runId}`,
        clientTotal: 10000,
        items,
        payment: { methodId: "bukan-uuid" },
      }).success,
    ).toBe(false);
  });

  it("memvalidasi nominal shift sebagai integer Rupiah", () => {
    expect(openShiftSchema.safeParse({ openingCash: 200000 }).success).toBe(
      true,
    );
    expect(openShiftSchema.safeParse({ openingCash: -1 }).success).toBe(false);
    expect(openShiftSchema.safeParse({ openingCash: 1000.5 }).success).toBe(
      false,
    );
    expect(closeShiftSchema.safeParse({ actualCash: 2000000 }).success).toBe(
      true,
    );
    expect(
      closeShiftSchema.safeParse({
        actualCash: 2000000,
        note: "x".repeat(501),
      }).success,
    ).toBe(false);
  });
});

describe("M3.1 resolusi outlet", () => {
  it("memakai outlet satu-satunya bila outletId tidak dikirim", async () => {
    const auth = await registerTrackedTenant("outlet-tunggal");
    const ctx = toTenantContext(auth);
    const outletId = await getPrimaryOutletId(auth.tenant.id);

    await expect(resolveOutlet(ctx)).resolves.toBe(outletId);
    await expect(resolveOutlet(ctx, outletId)).resolves.toBe(outletId);
  });

  it("menolak outlet milik tenant lain", async () => {
    const authA = await registerTrackedTenant("outlet-a");
    const authB = await registerTrackedTenant("outlet-b");
    const outletB = await getPrimaryOutletId(authB.tenant.id);

    await expect(
      resolveOutlet(toTenantContext(authA), outletB),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("mewajibkan pilihan outlet saat pengguna punya lebih dari satu", async () => {
    const auth = await registerTrackedTenant("outlet-ganda");
    const ctx = toTenantContext(auth);
    const secondOutletId = uuidv7();

    await db.insert(outlets).values({
      id: secondOutletId,
      tenantId: auth.tenant.id,
      name: "Outlet Kedua",
      isActive: true,
    });
    await db.insert(userOutlets).values({
      id: uuidv7(),
      tenantId: auth.tenant.id,
      userId: auth.user.id,
      outletId: secondOutletId,
    });

    await expect(resolveOutlet(ctx)).rejects.toBeInstanceOf(ValidationError);
    await expect(resolveOutlet(ctx, secondOutletId)).resolves.toBe(
      secondOutletId,
    );

    await db
      .update(outlets)
      .set({ isActive: false })
      .where(eq(outlets.id, secondOutletId));

    await expect(resolveOutlet(ctx, secondOutletId)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("M3.1 repository penjualan, stok, pembayaran, dan shift", () => {
  it("mengurutkan metode pembayaran aktif milik tenant", async () => {
    const auth = await registerTrackedTenant("metode");
    const methods = await listActivePaymentMethods(db, auth.tenant.id);

    expect(methods.map((method) => method.name)).toEqual([
      "Tunai",
      "QRIS",
      "Transfer Bank",
    ]);

    const cash = methods[0];
    await expect(
      findPaymentMethodById(db, auth.tenant.id, cash.id),
    ).resolves.toMatchObject({ id: cash.id, type: "cash" });
    await expect(
      findPaymentMethodById(db, auth.tenant.id, uuidv7()),
    ).resolves.toBeNull();
  });

  it("mencegah stok negatif dan mencatat ledger", async () => {
    const auth = await registerTrackedTenant("stok");
    const tenantId = auth.tenant.id;
    const outletId = await getPrimaryOutletId(tenantId);

    const [unit] = await db
      .select({ id: units.id })
      .from(units)
      .where(eq(units.tenantId, tenantId))
      .limit(1);

    const itemId = uuidv7();
    await db.insert(items).values({
      id: itemId,
      tenantId,
      unitId: unit.id,
      type: "barang",
      name: "Kopi Susu",
      price: 18000,
      trackStock: true,
      isActive: true,
    });
    await db.insert(stockLevels).values({
      id: uuidv7(),
      tenantId,
      outletId,
      itemId,
      quantity: "5.000",
    });

    const key = { tenantId, outletId, itemId };

    await expect(decrementStockIfAvailable(db, key, "2.000")).resolves.toBe(
      true,
    );
    const afterDecrement = await getStockLevel(db, key);
    expect(afterDecrement?.quantity).toBe("3.000");

    await expect(decrementStockIfAvailable(db, key, "10.000")).resolves.toBe(
      false,
    );
    const unchanged = await getStockLevel(db, key);
    expect(unchanged?.quantity).toBe("3.000");

    await expect(incrementStock(db, key, "0.500")).resolves.toBe(true);
    const afterIncrement = await getStockLevel(db, key);
    expect(afterIncrement?.quantity).toBe("3.500");

    const referenceId = uuidv7();
    await insertStockLedger(db, {
      id: uuidv7(),
      ...key,
      type: "adjustment",
      quantityDelta: "0.500",
      quantityAfter: "3.500",
      reason: "Koreksi stok opname",
      referenceType: "manual",
      referenceId,
      createdBy: auth.user.id,
    });

    const ledgerRows = await listStockLedgerByReference(
      db,
      tenantId,
      "manual",
      referenceId,
    );
    expect(ledgerRows).toHaveLength(1);
    expect(ledgerRows[0]).toMatchObject({
      quantityAfter: "3.500",
      quantityDelta: "0.500",
    });
  });

  it("menyimpan penjualan, pembayaran, dan void hanya sekali", async () => {
    const auth = await registerTrackedTenant("penjualan");
    const tenantId = auth.tenant.id;
    const outletId = await getPrimaryOutletId(tenantId);
    const [cashMethod] = await listActivePaymentMethods(db, tenantId);
    const shiftId = uuidv7();
    const saleId = uuidv7();
    const idempotencyKey = `sale-${runId}-penjualan`;
    const soldAt = new Date();

    await insertShift(db, {
      id: shiftId,
      tenantId,
      outletId,
      cashierId: auth.user.id,
      openingCash: 200000,
    });

    await insertSale(db, {
      id: saleId,
      tenantId,
      outletId,
      shiftId,
      cashierId: auth.user.id,
      idempotencyKey,
      receiptNumber: "INV-20261211-0001",
      subtotal: 56000,
      total: 56000,
      clientTotal: 56000,
      hasPriceDiscrepancy: false,
      soldAt,
    });

    await insertSaleItems(db, tenantId, saleId, [
      {
        id: uuidv7(),
        itemId: null,
        itemNameSnapshot: "Kopi Susu",
        unitNameSnapshot: "pcs",
        unitAllowDecimalSnapshot: false,
        priceSnapshot: 18000,
        quantity: "2.000",
        subtotal: 36000,
      },
      {
        id: uuidv7(),
        itemId: null,
        itemNameSnapshot: "Roti Bakar",
        unitNameSnapshot: "pcs",
        unitAllowDecimalSnapshot: false,
        priceSnapshot: 20000,
        quantity: "1.000",
        subtotal: 20000,
      },
    ]);

    await insertPayment(db, {
      id: uuidv7(),
      tenantId,
      saleId,
      paymentMethodId: cashMethod.id,
      methodNameSnapshot: cashMethod.name,
      methodType: cashMethod.type,
      amount: 56000,
      cashReceived: 100000,
      changeAmount: 44000,
    });

    const byKey = await findSaleByIdempotencyKey(db, tenantId, idempotencyKey);
    expect(byKey?.id).toBe(saleId);

    const items = await listSaleItems(db, tenantId, saleId);
    expect(items).toHaveLength(2);

    await expect(
      sumCompletedCashPaymentsForShift(db, tenantId, shiftId),
    ).resolves.toBe(56000);

    const voided = await markSaleVoided(db, {
      tenantId,
      saleId,
      voidedBy: auth.user.id,
      voidReason: "Salah input item",
      voidedAt: new Date(),
    });
    expect(voided).toBe(true);

    const secondVoid = await markSaleVoided(db, {
      tenantId,
      saleId,
      voidedBy: auth.user.id,
      voidReason: "Percobaan kedua",
      voidedAt: new Date(),
    });
    expect(secondVoid).toBe(false);

    const sale = await findSaleById(db, tenantId, saleId);
    expect(sale?.status).toBe("voided");

    await expect(
      sumCompletedCashPaymentsForShift(db, tenantId, shiftId),
    ).resolves.toBe(0);
  });

  it("menutup shift sekali dan menyimpan selisih kas", async () => {
    const auth = await registerTrackedTenant("shift");
    const tenantId = auth.tenant.id;
    const outletId = await getPrimaryOutletId(tenantId);
    const shiftId = uuidv7();

    await insertShift(db, {
      id: shiftId,
      tenantId,
      outletId,
      cashierId: auth.user.id,
      openingCash: 200000,
    });

    const open = await findOpenShiftByOutlet(db, tenantId, outletId);
    expect(open?.id).toBe(shiftId);

    const closed = await closeShift(db, {
      tenantId,
      shiftId,
      expectedCash: 2050000,
      actualCash: 2000000,
      cashDifference: -50000,
      closedAt: new Date(),
    });
    expect(closed).toBe(true);

    const shift = await findShiftById(db, tenantId, shiftId);
    expect(shift).toMatchObject({
      status: "closed",
      expectedCash: 2050000,
      actualCash: 2000000,
      cashDifference: -50000,
    });

    await expect(
      findOpenShiftByOutlet(db, tenantId, outletId),
    ).resolves.toBeNull();

    const secondClose = await closeShift(db, {
      tenantId,
      shiftId,
      expectedCash: 2050000,
      actualCash: 2000000,
      cashDifference: -50000,
      closedAt: new Date(),
    });
    expect(secondClose).toBe(false);

    const otherTenantSale = await db
      .select({ id: sales.id })
      .from(sales)
      .where(and(eq(sales.tenantId, tenantId), eq(sales.shiftId, shiftId)));
    expect(otherTenantSale).toHaveLength(0);
  });
});
