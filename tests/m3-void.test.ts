import { and, eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { v7 as uuidv7 } from "uuid";
import { afterAll, describe, expect, it, vi } from "vitest";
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
  saleCounters,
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
import { POST as postVoidSaleRoute } from "@/app/api/sales/[id]/void/route";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import { signSessionToken } from "@/lib/auth/session";
import { absQuantityDecimal, addQuantityDecimal } from "@/lib/money";
import { createSaleSchema, voidSaleSchema } from "@/lib/validators/sale";
import { listActivePaymentMethods } from "@/repositories/payment-method.repository";
import { sumCompletedCashPaymentsForShift } from "@/repositories/payment.repository";
import { findSaleById } from "@/repositories/sale.repository";
import { findShiftById } from "@/repositories/shift.repository";
import {
  getStockLevel,
  listStockLedgerByReference,
} from "@/repositories/stock.repository";
import { registerOwnerAndTenant, type AuthResult } from "@/services/auth.service";
import { createSale } from "@/services/checkout.service";
import { closeShift, openShift } from "@/services/shift.service";
import type { TenantContext } from "@/services/tenant-context";
import { createUser } from "@/services/user.service";
import { voidSale } from "@/services/void.service";

const cookieState = vi.hoisted(() => ({
  sessionToken: undefined as string | undefined,
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "pos_session" && cookieState.sessionToken
        ? { name, value: cookieState.sessionToken }
        : undefined,
    set: () => undefined,
  }),
}));

const runId = uuidv7();
const trackedEmails = new Set<string>();
const trackedTenantIds = new Set<string>();

function makeTestEmail(label: string): string {
  const email = `m3-void-${runId}-${label}@example.test`.toLowerCase();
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

interface VoidFixture {
  ownerAuth: AuthResult;
  ownerCtx: TenantContext;
  managerCtx: TenantContext;
  cashierCtx: TenantContext;
  outletId: string;
  unitId: string;
  cashMethodId: string;
}

async function createFixture(label: string): Promise<VoidFixture> {
  const ownerAuth = await registerOwnerAndTenant({
    businessName: `Usaha Void ${label}`,
    businessType: "retail",
    timezone: "Asia/Jakarta",
    ownerName: `Pemilik ${label}`,
    email: makeTestEmail(`${label}-owner`),
    password: "Password123!",
  });
  const tenantId = ownerAuth.tenant.id;
  trackedTenantIds.add(tenantId);

  const ownerCtx = toTenantContext(ownerAuth);

  const [outlet] = await db
    .select({ id: outlets.id })
    .from(outlets)
    .where(eq(outlets.tenantId, tenantId))
    .limit(1);
  const [unit] = await db
    .select({ id: units.id })
    .from(units)
    .where(eq(units.tenantId, tenantId))
    .limit(1);
  const methods = await listActivePaymentMethods(db, tenantId);
  const cash = methods.find((method) => method.type === "cash");

  if (!outlet || !unit || !cash) {
    throw new Error("Fixture void tidak lengkap");
  }

  const manager = await createUser(ownerCtx, {
    name: `Manajer ${label}`,
    email: makeTestEmail(`${label}-manager`),
    password: "Password123!",
    role: "manager",
  });
  const cashier = await createUser(ownerCtx, {
    name: `Kasir ${label}`,
    email: makeTestEmail(`${label}-cashier`),
    password: "Password123!",
    role: "cashier",
  });

  await openShift(ownerCtx, { openingCash: 100000 });

  return {
    ownerAuth,
    ownerCtx,
    managerCtx: { tenantId, userId: manager.id, role: "manager" },
    cashierCtx: { tenantId, userId: cashier.id, role: "cashier" },
    outletId: outlet.id,
    unitId: unit.id,
    cashMethodId: cash.id,
  };
}

async function createTestItem(
  fixture: VoidFixture,
  options: {
    name: string;
    price: number;
    type?: "barang" | "jasa";
    trackStock?: boolean;
    stock?: string;
  },
): Promise<string> {
  const tenantId = fixture.ownerAuth.tenant.id;
  const itemId = uuidv7();
  const trackStock = options.trackStock ?? true;

  await db.insert(items).values({
    id: itemId,
    tenantId,
    unitId: fixture.unitId,
    type: options.type ?? "barang",
    name: options.name,
    price: options.price,
    trackStock,
    isActive: true,
  });

  if (trackStock) {
    await db.insert(stockLevels).values({
      id: uuidv7(),
      tenantId,
      outletId: fixture.outletId,
      itemId,
      quantity: options.stock ?? "10.000",
    });
  }

  return itemId;
}

async function createTestSale(
  fixture: VoidFixture,
  options: {
    key: string;
    lines: { itemId: string; quantity: string }[];
    total: number;
    cashReceived?: number;
    ctx?: TenantContext;
  },
) {
  return createSale(
    options.ctx ?? fixture.cashierCtx,
    createSaleSchema.parse({
      idempotencyKey: `void-sale-${runId}-${options.key}`,
      clientTotal: options.total,
      items: options.lines,
      payment: {
        methodId: fixture.cashMethodId,
        cashReceived: options.cashReceived ?? options.total,
      },
    }),
  );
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
        .delete(saleCounters)
        .where(inArray(saleCounters.tenantId, tenantIdList));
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

describe("M3.5 helper kuantitas, validator, dan izin void", () => {
  it("menghitung penjumlahan dan nilai absolut kuantitas desimal tanpa float", () => {
    expect(addQuantityDecimal("7.500", "2.500")).toBe("10.000");
    expect(addQuantityDecimal("0.000", "0.250")).toBe("0.250");
    expect(absQuantityDecimal("-2.000")).toBe("2.000");
    expect(absQuantityDecimal("-0.125")).toBe("0.125");
    expect(absQuantityDecimal("3.5")).toBe("3.500");
    expect(() => addQuantityDecimal("999999999.000", "1.000")).toThrow(
      RangeError,
    );
    expect(() => absQuantityDecimal("--1.000")).toThrow(RangeError);
  });

  it("memvalidasi alasan void minimal 3 karakter dan maksimal 500 karakter", () => {
    const valid = voidSaleSchema.safeParse({ reason: "  Salah input  " });
    expect(valid.success).toBe(true);
    if (valid.success) {
      expect(valid.data.reason).toBe("Salah input");
    }

    expect(voidSaleSchema.safeParse({ reason: "ab" }).success).toBe(false);
    expect(voidSaleSchema.safeParse({ reason: "  a  " }).success).toBe(false);
    expect(
      voidSaleSchema.safeParse({ reason: "x".repeat(501) }).success,
    ).toBe(false);
  });

  it("memberikan izin sales:void hanya untuk owner dan manager", () => {
    expect(canAccess("owner", "sales:void")).toBe(true);
    expect(canAccess("manager", "sales:void")).toBe(true);
    expect(canAccess("cashier", "sales:void")).toBe(false);
  });
});

describe("M3.5 layanan voidSale", () => {
  it("menolak kasir yang memanggil voidSale dengan ForbiddenError", async () => {
    const fixture = await createFixture("kasir-ditolak");
    const itemId = await createTestItem(fixture, {
      name: "Kopi Hitam",
      price: 12000,
      stock: "5.000",
    });
    const sale = await createTestSale(fixture, {
      key: "kasir-1",
      lines: [{ itemId, quantity: "1" }],
      total: 12000,
    });

    await expect(
      voidSale(fixture.cashierCtx, sale.id, { reason: "Salah pencet" }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    const unchangedSale = await findSaleById(
      db,
      fixture.ownerCtx.tenantId,
      sale.id,
    );
    expect(unchangedSale?.status).toBe("completed");

    const stock = await getStockLevel(db, {
      tenantId: fixture.ownerCtx.tenantId,
      outletId: fixture.outletId,
      itemId,
    });
    expect(stock?.quantity).toBe("4.000");
  });

  it("memungkinkan manager membatalkan transaksi, mengembalikan stok lewat void_return, dan mencatat audit log", async () => {
    const fixture = await createFixture("manager-void");
    const itemA = await createTestItem(fixture, {
      name: "Beras 1kg",
      price: 16000,
      stock: "10.000",
    });
    const itemB = await createTestItem(fixture, {
      name: "Gula Pasir",
      price: 15000,
      stock: "5.000",
    });
    const sale = await createTestSale(fixture, {
      key: "mgr-1",
      lines: [
        { itemId: itemA, quantity: "2.250" },
        { itemId: itemB, quantity: "1.000" },
      ],
      total: 51000,
    });

    const voidResult = await voidSale(fixture.managerCtx, sale.id, {
      reason: "Pelanggan membatalkan pesanan",
    });

    expect(voidResult).toMatchObject({
      id: sale.id,
      receiptNumber: sale.receiptNumber,
      status: "voided",
      voidReason: "Pelanggan membatalkan pesanan",
      voidedBy: fixture.managerCtx.userId,
      restoredItemsCount: 2,
    });
    expect(voidResult.voidedAt).toBeInstanceOf(Date);

    const storedSale = await findSaleById(
      db,
      fixture.ownerCtx.tenantId,
      sale.id,
    );
    expect(storedSale).toMatchObject({
      status: "voided",
      voidReason: "Pelanggan membatalkan pesanan",
      voidedBy: fixture.managerCtx.userId,
    });

    const stockA = await getStockLevel(db, {
      tenantId: fixture.ownerCtx.tenantId,
      outletId: fixture.outletId,
      itemId: itemA,
    });
    const stockB = await getStockLevel(db, {
      tenantId: fixture.ownerCtx.tenantId,
      outletId: fixture.outletId,
      itemId: itemB,
    });
    expect(stockA?.quantity).toBe("10.000");
    expect(stockB?.quantity).toBe("5.000");

    const voidLedger = await listStockLedgerByReference(
      db,
      fixture.ownerCtx.tenantId,
      "void",
      sale.id,
    );
    expect(voidLedger).toHaveLength(2);
    expect(voidLedger).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          itemId: itemA,
          type: "void_return",
          quantityDelta: "2.250",
          quantityAfter: "10.000",
          reason: "Pelanggan membatalkan pesanan",
          referenceType: "void",
          referenceId: sale.id,
          createdBy: fixture.managerCtx.userId,
        }),
        expect.objectContaining({
          itemId: itemB,
          type: "void_return",
          quantityDelta: "1.000",
          quantityAfter: "5.000",
          reason: "Pelanggan membatalkan pesanan",
          referenceType: "void",
          referenceId: sale.id,
          createdBy: fixture.managerCtx.userId,
        }),
      ]),
    );

    const [audit] = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, fixture.ownerCtx.tenantId),
          eq(auditLogs.action, "sale.voided"),
          eq(auditLogs.entityId, sale.id),
        ),
      );
    expect(audit).toBeDefined();
    expect(audit).toMatchObject({
      actorId: fixture.managerCtx.userId,
      entityType: "sale",
      beforeValue: {
        status: "completed",
        total: sale.total,
        receiptNumber: sale.receiptNumber,
      },
      afterValue: {
        status: "voided",
        voidReason: "Pelanggan membatalkan pesanan",
      },
    });
  });

  it("memungkinkan owner membatalkan transaksi", async () => {
    const fixture = await createFixture("owner-void");
    const itemId = await createTestItem(fixture, {
      name: "Roti Tawar",
      price: 18000,
      stock: "4.000",
    });
    const sale = await createTestSale(fixture, {
      key: "own-1",
      lines: [{ itemId, quantity: "1" }],
      total: 18000,
    });

    const result = await voidSale(fixture.ownerCtx, sale.id, {
      reason: "Koreksi kasir",
    });

    expect(result.status).toBe("voided");
    expect(result.voidedBy).toBe(fixture.ownerCtx.userId);
    expect(result.restoredItemsCount).toBe(1);

    const stock = await getStockLevel(db, {
      tenantId: fixture.ownerCtx.tenantId,
      outletId: fixture.outletId,
      itemId,
    });
    expect(stock?.quantity).toBe("4.000");
  });

  it("membatalkan item jasa tanpa stok dengan 0 entri stock_ledger", async () => {
    const fixture = await createFixture("jasa-void");
    const jasaId = await createTestItem(fixture, {
      name: "Jasa Bungkus Kado",
      price: 10000,
      type: "jasa",
      trackStock: false,
    });
    const sale = await createTestSale(fixture, {
      key: "jasa-1",
      lines: [{ itemId: jasaId, quantity: "1" }],
      total: 10000,
    });

    const result = await voidSale(fixture.managerCtx, sale.id, {
      reason: "Batal layanan",
    });

    expect(result.status).toBe("voided");
    expect(result.restoredItemsCount).toBe(0);

    const voidLedger = await listStockLedgerByReference(
      db,
      fixture.ownerCtx.tenantId,
      "void",
      sale.id,
    );
    expect(voidLedger).toHaveLength(0);
  });

  it("menolak void berurutan dan hanya mengizinkan satu void pada panggilan paralel", async () => {
    const fixture = await createFixture("double-void");
    const itemSeq = await createTestItem(fixture, {
      name: "Teh Tarik",
      price: 10000,
      stock: "5.000",
    });
    const itemPar = await createTestItem(fixture, {
      name: "Milo Es",
      price: 12000,
      stock: "5.000",
    });

    const seqSale = await createTestSale(fixture, {
      key: "seq-1",
      lines: [{ itemId: itemSeq, quantity: "2" }],
      total: 20000,
    });

    await voidSale(fixture.managerCtx, seqSale.id, { reason: "Void pertama" });
    await expect(
      voidSale(fixture.managerCtx, seqSale.id, { reason: "Void kedua" }),
    ).rejects.toBeInstanceOf(ConflictError);

    const seqStock = await getStockLevel(db, {
      tenantId: fixture.ownerCtx.tenantId,
      outletId: fixture.outletId,
      itemId: itemSeq,
    });
    expect(seqStock?.quantity).toBe("5.000");

    const parSale = await createTestSale(fixture, {
      key: "par-1",
      lines: [{ itemId: itemPar, quantity: "2" }],
      total: 24000,
    });

    const parallelResults = await Promise.allSettled([
      voidSale(fixture.managerCtx, parSale.id, { reason: "Paralel satu" }),
      voidSale(fixture.ownerCtx, parSale.id, { reason: "Paralel dua" }),
    ]);

    const fulfilled = parallelResults.filter(
      (result) => result.status === "fulfilled",
    );
    const rejected = parallelResults.filter(
      (result) => result.status === "rejected",
    );

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    if (rejected[0]?.status === "rejected") {
      expect(rejected[0].reason).toBeInstanceOf(ConflictError);
    }

    const parStock = await getStockLevel(db, {
      tenantId: fixture.ownerCtx.tenantId,
      outletId: fixture.outletId,
      itemId: itemPar,
    });
    expect(parStock?.quantity).toBe("5.000");

    const parLedger = await listStockLedgerByReference(
      db,
      fixture.ownerCtx.tenantId,
      "void",
      parSale.id,
    );
    expect(parLedger).toHaveLength(1);
  });

  it("tidak mengubah expectedCash atau cashDifference shift yang sudah ditutup", async () => {
    const fixture = await createFixture("shift-closed");
    const itemId = await createTestItem(fixture, {
      name: "Nasi Uduk",
      price: 15000,
      stock: "8.000",
    });
    const sale = await createTestSale(fixture, {
      key: "shift-1",
      lines: [{ itemId, quantity: "2" }],
      total: 30000,
    });

    const closedShift = await closeShift(fixture.ownerCtx, {
      actualCash: 125000,
      note: "Kurang 5000",
    });
    expect(closedShift.expectedCash).toBe(130000);
    expect(closedShift.cashDifference).toBe(-5000);

    await voidSale(fixture.managerCtx, sale.id, {
      reason: "Void setelah tutup shift",
    });

    const storedShift = await findShiftById(
      db,
      fixture.ownerCtx.tenantId,
      closedShift.id,
    );
    expect(storedShift).toMatchObject({
      status: "closed",
      expectedCash: 130000,
      actualCash: 125000,
      cashDifference: -5000,
      closingNote: "Kurang 5000",
    });

    await expect(
      sumCompletedCashPaymentsForShift(
        db,
        fixture.ownerCtx.tenantId,
        closedShift.id,
      ),
    ).resolves.toBe(0);
  });

  it("menolak void lintas tenant dengan NotFoundError", async () => {
    const fixtureA = await createFixture("tenant-a");
    const fixtureB = await createFixture("tenant-b");
    const itemA = await createTestItem(fixtureA, {
      name: "Produk A",
      price: 10000,
      stock: "5.000",
    });
    const saleA = await createTestSale(fixtureA, {
      key: "cross-a",
      lines: [{ itemId: itemA, quantity: "1" }],
      total: 10000,
    });

    await expect(
      voidSale(fixtureB.ownerCtx, saleA.id, { reason: "Akses lintas tenant" }),
    ).rejects.toBeInstanceOf(NotFoundError);

    const unchangedSale = await findSaleById(
      db,
      fixtureA.ownerCtx.tenantId,
      saleA.id,
    );
    expect(unchangedSale?.status).toBe("completed");
  });

  it("mengunci shift terbuka saat createSale paralel dengan closeShift", async () => {
    const fixture = await createFixture("shift-lock");
    const itemId = await createTestItem(fixture, {
      name: "Mie Goreng",
      price: 20000,
      stock: "5.000",
    });

    const [saleResult, closeResult] = await Promise.allSettled([
      createTestSale(fixture, {
        key: "race-shift",
        lines: [{ itemId, quantity: "1" }],
        total: 20000,
      }),
      closeShift(fixture.ownerCtx, {
        actualCash: 100000,
        note: "Tutup paralel",
      }),
    ]);

    expect(closeResult.status).toBe("fulfilled");
    if (closeResult.status !== "fulfilled") {
      throw closeResult.reason;
    }

    if (saleResult.status === "fulfilled") {
      // Checkout selesai sebelum tutup shift: kas shift harus menghitung penjualan ini.
      expect(saleResult.value.shiftId).toBe(closeResult.value.id);
      expect(closeResult.value.cashSales).toBe(20000);
      expect(closeResult.value.expectedCash).toBe(120000);
      expect(closeResult.value.cashDifference).toBe(-20000);
    } else {
      // Tutup shift lebih dulu: checkout harus gagal dengan ConflictError.
      expect(saleResult.reason).toBeInstanceOf(ConflictError);
      expect(closeResult.value.cashSales).toBe(0);
      expect(closeResult.value.expectedCash).toBe(100000);
    }
  });
});

describe("M3.5 route API POST /api/sales/[id]/void", () => {
  async function createSessionToken(ctx: TenantContext): Promise<string> {
    const jti = uuidv7();
    await db.insert(userSessions).values({
      id: jti,
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      expiresAt: new Date(Date.now() + 3600 * 1000),
      revokedAt: null,
    });
    return signSessionToken({
      userId: ctx.userId,
      tenantId: ctx.tenantId,
      role: ctx.role,
      jti,
    });
  }

  function makeVoidRequest(
    saleId: string,
    body: unknown,
    sessionToken: string,
  ): NextRequest {
    return new NextRequest(
      `http://localhost:3000/api/sales/${saleId}/void`,
      {
        method: "POST",
        headers: {
          host: "localhost:3000",
          origin: "http://localhost:3000",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          cookie: `pos_session=${sessionToken}`,
        },
        body: JSON.stringify(body),
      },
    );
  }

  it("mengembalikan 200 untuk manager, 403 untuk kasir, 409 pada void ganda, dan 400 untuk payload/ID invalid", async () => {
    const fixture = await createFixture("route");
    const otherFixture = await createFixture("route-other");
    const itemId = await createTestItem(fixture, {
      name: "Es Jeruk",
      price: 9000,
      stock: "5.000",
    });
    const sale = await createTestSale(fixture, {
      key: "route-1",
      lines: [{ itemId, quantity: "2" }],
      total: 18000,
    });

    const cashierToken = await createSessionToken(fixture.cashierCtx);
    const managerToken = await createSessionToken(fixture.managerCtx);
    const otherOwnerToken = await createSessionToken(otherFixture.ownerCtx);

    cookieState.sessionToken = cashierToken;
    const cashierResp = await postVoidSaleRoute(
      makeVoidRequest(sale.id, { reason: "Kasir coba void" }, cashierToken),
      { params: Promise.resolve({ id: sale.id }) },
    );
    expect(cashierResp.status).toBe(403);

    cookieState.sessionToken = managerToken;
    const invalidIdResp = await postVoidSaleRoute(
      makeVoidRequest("bukan-uuid", { reason: "Alasan valid" }, managerToken),
      { params: Promise.resolve({ id: "bukan-uuid" }) },
    );
    expect(invalidIdResp.status).toBe(400);

    const invalidReasonResp = await postVoidSaleRoute(
      makeVoidRequest(sale.id, { reason: "ab" }, managerToken),
      { params: Promise.resolve({ id: sale.id }) },
    );
    expect(invalidReasonResp.status).toBe(400);

    cookieState.sessionToken = otherOwnerToken;
    const crossTenantResp = await postVoidSaleRoute(
      makeVoidRequest(sale.id, { reason: "Lintas tenant" }, otherOwnerToken),
      { params: Promise.resolve({ id: sale.id }) },
    );
    expect(crossTenantResp.status).toBe(404);

    cookieState.sessionToken = managerToken;
    const okResp = await postVoidSaleRoute(
      makeVoidRequest(sale.id, { reason: "Salah jumlah item" }, managerToken),
      { params: Promise.resolve({ id: sale.id }) },
    );
    expect(okResp.status).toBe(200);
    const okBody = await okResp.json();
    expect(okBody.sale).toMatchObject({
      id: sale.id,
      status: "voided",
      voidReason: "Salah jumlah item",
      restoredItemsCount: 1,
    });

    const dupResp = await postVoidSaleRoute(
      makeVoidRequest(sale.id, { reason: "Coba lagi" }, managerToken),
      { params: Promise.resolve({ id: sale.id }) },
    );
    expect(dupResp.status).toBe(409);
  });
});
