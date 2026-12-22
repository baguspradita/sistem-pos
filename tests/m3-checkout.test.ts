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
import {
  ConflictError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { signSessionToken } from "@/lib/auth/session";
import { createSaleSchema } from "@/lib/validators/sale";
import { POST as postSaleRoute } from "@/app/api/sales/route";
import { listActivePaymentMethods } from "@/repositories/payment-method.repository";
import { insertShift } from "@/repositories/shift.repository";
import { registerOwnerAndTenant, type AuthResult } from "@/services/auth.service";
import { createSale } from "@/services/checkout.service";
import { settlePayment } from "@/services/payment-strategy";
import type { TenantContext } from "@/services/tenant-context";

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
  const email = `m3-checkout-${runId}-${label}@example.test`.toLowerCase();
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
    businessName: `Usaha Checkout ${label}`,
    businessType: "retail",
    timezone: "Asia/Jakarta",
    ownerName: `Pemilik ${label}`,
    email: makeTestEmail(label),
    password: "Password123!",
  });
  trackedTenantIds.add(auth.tenant.id);
  return auth;
}

interface CheckoutFixture {
  auth: AuthResult;
  ctx: TenantContext;
  outletId: string;
  shiftId: string;
  cashMethodId: string;
  nonCashMethodId: string;
}

async function createFixture(label: string): Promise<CheckoutFixture> {
  const auth = await registerTrackedTenant(label);
  const tenantId = auth.tenant.id;

  const [outlet] = await db
    .select({ id: outlets.id })
    .from(outlets)
    .where(eq(outlets.tenantId, tenantId))
    .limit(1);

  const methods = await listActivePaymentMethods(db, tenantId);
  const cash = methods.find((method) => method.type === "cash");
  const nonCash = methods.find((method) => method.type === "non_cash");

  if (!outlet || !cash || !nonCash) {
    throw new Error("Fixture checkout tidak lengkap");
  }

  const shiftId = uuidv7();
  await insertShift(db, {
    id: shiftId,
    tenantId,
    outletId: outlet.id,
    cashierId: auth.user.id,
    openingCash: 200000,
  });

  return {
    auth,
    ctx: toTenantContext(auth),
    outletId: outlet.id,
    shiftId,
    cashMethodId: cash.id,
    nonCashMethodId: nonCash.id,
  };
}

async function createStockItem(
  fixture: CheckoutFixture,
  options: {
    name: string;
    price: number;
    stock: string;
    trackStock?: boolean;
  },
): Promise<string> {
  const tenantId = fixture.auth.tenant.id;

  const [unit] = await db
    .select({ id: units.id })
    .from(units)
    .where(eq(units.tenantId, tenantId))
    .limit(1);

  if (!unit) throw new Error("Satuan default tidak ditemukan");

  const itemId = uuidv7();
  await db.insert(items).values({
    id: itemId,
    tenantId,
    unitId: unit.id,
    type: "barang",
    name: options.name,
    price: options.price,
    trackStock: options.trackStock ?? true,
    isActive: true,
  });

  if (options.trackStock !== false) {
    await db.insert(stockLevels).values({
      id: uuidv7(),
      tenantId,
      outletId: fixture.outletId,
      itemId,
      quantity: options.stock,
    });
  }

  return itemId;
}

function makePayload(input: {
  fixture: CheckoutFixture;
  key: string;
  itemId: string;
  quantity?: string;
  total: number;
  cashReceived?: number;
  methodId?: string;
  referenceNumber?: string;
}) {
  return createSaleSchema.parse({
    idempotencyKey: `sale-${runId}-${input.key}`,
    clientTotal: input.total,
    items: [{ itemId: input.itemId, quantity: input.quantity ?? "1" }],
    payment: {
      methodId: input.methodId ?? input.fixture.cashMethodId,
      ...(input.cashReceived !== undefined
        ? { cashReceived: input.cashReceived }
        : {}),
      ...(input.referenceNumber !== undefined
        ? { referenceNumber: input.referenceNumber }
        : {}),
    },
  });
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

describe("M3.2 checkout tunai", () => {
  it("membuat penjualan, memotong stok, dan menomori struk berurutan", async () => {
    const fixture = await createFixture("sukses");
    const itemId = await createStockItem(fixture, {
      name: "Kopi Susu",
      price: 18000,
      stock: "10.000",
    });

    const first = await createSale(
      fixture.ctx,
      makePayload({
        fixture,
        key: "sukses-1",
        itemId,
        quantity: "2",
        total: 36000,
        cashReceived: 50000,
      }),
    );

    expect(first.receiptNumber).toMatch(/^INV-\d{8}-0001$/);
    expect(first.total).toBe(36000);
    expect(first.changeAmount).toBe(14000);
    expect(first.status).toBe("completed");
    expect(first.hasPriceDiscrepancy).toBe(false);
    expect(first.items[0]).toMatchObject({
      name: "Kopi Susu",
      unitPrice: 18000,
      quantity: "2.000",
      subtotal: 36000,
    });

    const [stock] = await db
      .select({ quantity: stockLevels.quantity })
      .from(stockLevels)
      .where(
        and(
          eq(stockLevels.tenantId, fixture.auth.tenant.id),
          eq(stockLevels.itemId, itemId),
        ),
      );
    expect(stock?.quantity).toBe("8.000");

    const ledger = await db
      .select()
      .from(stockLedger)
      .where(eq(stockLedger.tenantId, fixture.auth.tenant.id));
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      type: "sale",
      quantityDelta: "-2.000",
      quantityAfter: "8.000",
      referenceId: first.id,
    });

    const second = await createSale(
      fixture.ctx,
      makePayload({
        fixture,
        key: "sukses-2",
        itemId,
        quantity: "1",
        total: 18000,
        cashReceived: 20000,
      }),
    );
    expect(second.receiptNumber).toMatch(/^INV-\d{8}-0002$/);

    const saleRows = await db
      .select({ id: sales.id })
      .from(sales)
      .where(eq(sales.tenantId, fixture.auth.tenant.id));
    expect(saleRows).toHaveLength(2);
  });

  it("menolak uang kurang dan uang diterima yang tidak diisi", async () => {
    const fixture = await createFixture("kurang");
    const itemId = await createStockItem(fixture, {
      name: "Roti Bakar",
      price: 15000,
      stock: "5.000",
    });

    await expect(
      createSale(
        fixture.ctx,
        makePayload({
          fixture,
          key: "kurang-1",
          itemId,
          total: 15000,
          cashReceived: 10000,
        }),
      ),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      createSale(
        fixture.ctx,
        makePayload({
          fixture,
          key: "kurang-2",
          itemId,
          total: 15000,
        }),
      ),
    ).rejects.toBeInstanceOf(ValidationError);

    const saleRows = await db
      .select({ id: sales.id })
      .from(sales)
      .where(eq(sales.tenantId, fixture.auth.tenant.id));
    expect(saleRows).toHaveLength(0);

    const [stock] = await db
      .select({ quantity: stockLevels.quantity })
      .from(stockLevels)
      .where(eq(stockLevels.itemId, itemId));
    expect(stock?.quantity).toBe("5.000");
  });

  it("menolak non-tunai tanpa nomor referensi", async () => {
    const fixture = await createFixture("nontunai");
    const itemId = await createStockItem(fixture, {
      name: "Teh Botol",
      price: 7000,
      stock: "20.000",
    });

    await expect(
      createSale(
        fixture.ctx,
        makePayload({
          fixture,
          key: "nontunai-1",
          itemId,
          total: 7000,
          methodId: fixture.nonCashMethodId,
        }),
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("menolak checkout bila shift belum dibuka", async () => {
    const auth = await registerTrackedTenant("tanpa-shift");
    const tenantId = auth.tenant.id;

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

    if (!outlet || !unit || !cash) throw new Error("Fixture tidak lengkap");

    const itemId = uuidv7();
    await db.insert(items).values({
      id: itemId,
      tenantId,
      unitId: unit.id,
      type: "barang",
      name: "Air Mineral",
      price: 5000,
      trackStock: false,
      isActive: true,
    });

    await expect(
      createSale(
        toTenantContext(auth),
        makePayload({
          fixture: {
            auth,
            ctx: toTenantContext(auth),
            outletId: outlet.id,
            shiftId: "",
            cashMethodId: cash.id,
            nonCashMethodId: cash.id,
          },
          key: "tanpa-shift-1",
          itemId,
          total: 5000,
          cashReceived: 5000,
        }),
      ),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("mengembalikan penjualan yang sama untuk idempotency key yang sama", async () => {
    const fixture = await createFixture("idempoten");
    const itemId = await createStockItem(fixture, {
      name: "Keripik",
      price: 12000,
      stock: "4.000",
    });
    const payload = makePayload({
      fixture,
      key: "idempoten-1",
      itemId,
      total: 12000,
      cashReceived: 12000,
    });

    const first = await createSale(fixture.ctx, payload);
    const second = await createSale(fixture.ctx, payload);

    expect(second.id).toBe(first.id);
    expect(second.receiptNumber).toBe(first.receiptNumber);

    const saleRows = await db
      .select({ id: sales.id })
      .from(sales)
      .where(eq(sales.tenantId, fixture.auth.tenant.id));
    expect(saleRows).toHaveLength(1);

    const [stock] = await db
      .select({ quantity: stockLevels.quantity })
      .from(stockLevels)
      .where(eq(stockLevels.itemId, itemId));
    expect(stock?.quantity).toBe("3.000");
  });

  it("hanya membuat satu penjualan saat dua request paralel memakai key sama", async () => {
    const fixture = await createFixture("idempoten-paralel");
    const itemId = await createStockItem(fixture, {
      name: "Mie Ayam",
      price: 20000,
      stock: "5.000",
    });
    const payload = makePayload({
      fixture,
      key: "paralel-key",
      itemId,
      total: 20000,
      cashReceived: 50000,
    });

    const results = await Promise.allSettled([
      createSale(fixture.ctx, payload),
      createSale(fixture.ctx, payload),
    ]);

    const fulfilled = results.filter(
      (result): result is PromiseFulfilledResult<Awaited<ReturnType<typeof createSale>>> =>
        result.status === "fulfilled",
    );
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);

    const saleRows = await db
      .select({ id: sales.id })
      .from(sales)
      .where(eq(sales.tenantId, fixture.auth.tenant.id));
    expect(saleRows).toHaveLength(1);
    expect(new Set(fulfilled.map((result) => result.value.id)).size).toBe(1);

    const [stock] = await db
      .select({ quantity: stockLevels.quantity })
      .from(stockLevels)
      .where(eq(stockLevels.itemId, itemId));
    expect(stock?.quantity).toBe("4.000");
  });

  it("hanya satu checkout berhasil saat stok tersisa satu", async () => {
    const fixture = await createFixture("stok-satu");
    const itemId = await createStockItem(fixture, {
      name: "Kue Terakhir",
      price: 10000,
      stock: "1.000",
    });

    const results = await Promise.allSettled([
      createSale(
        fixture.ctx,
        makePayload({
          fixture,
          key: "stok-satu-a",
          itemId,
          total: 10000,
          cashReceived: 10000,
        }),
      ),
      createSale(
        fixture.ctx,
        makePayload({
          fixture,
          key: "stok-satu-b",
          itemId,
          total: 10000,
          cashReceived: 20000,
        }),
      ),
    ]);

    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result) => result.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const rejection = rejected[0];
    if (rejection?.status === "rejected") {
      expect(rejection.reason).toBeInstanceOf(ConflictError);
    }

    const saleRows = await db
      .select({ id: sales.id })
      .from(sales)
      .where(eq(sales.tenantId, fixture.auth.tenant.id));
    expect(saleRows).toHaveLength(1);

    const [stock] = await db
      .select({ quantity: stockLevels.quantity })
      .from(stockLevels)
      .where(eq(stockLevels.itemId, itemId));
    expect(stock?.quantity).toBe("0.000");
  });

  it("menandai selisih harga tanpa mengikuti total klien", async () => {
    const fixture = await createFixture("discrepancy");
    const itemId = await createStockItem(fixture, {
      name: "Nasi Goreng",
      price: 22000,
      stock: "3.000",
    });

    const sale = await createSale(
      fixture.ctx,
      makePayload({
        fixture,
        key: "discrepancy-1",
        itemId,
        total: 20000,
        cashReceived: 25000,
      }),
    );

    expect(sale.clientTotal).toBe(20000);
    expect(sale.total).toBe(22000);
    expect(sale.hasPriceDiscrepancy).toBe(true);
    expect(sale.changeAmount).toBe(3000);
  });

  it("menolak item milik tenant lain", async () => {
    const fixtureA = await createFixture("isolasi-a");
    const fixtureB = await createFixture("isolasi-b");
    const itemB = await createStockItem(fixtureB, {
      name: "Produk Tenant B",
      price: 9000,
      stock: "5.000",
    });

    await expect(
      createSale(
        fixtureA.ctx,
        makePayload({
          fixture: fixtureA,
          key: "isolasi-1",
          itemId: itemB,
          total: 9000,
          cashReceived: 9000,
        }),
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("M3.3 pembayaran non-tunai", () => {
  it("menyelesaikan tunai dengan kembalian dan menolak uang kurang", () => {
    const cash = {
      name: "Tunai",
      type: "cash" as const,
      requiresReference: false,
    };

    expect(settlePayment(56000, cash, { cashReceived: 100000 })).toEqual({
      amount: 56000,
      cashReceived: 100000,
      changeAmount: 44000,
      referenceNumber: null,
    });

    expect(() => settlePayment(56000, cash, { cashReceived: 50000 })).toThrow(
      ValidationError,
    );
    expect(() => settlePayment(56000, cash, {})).toThrow(ValidationError);
  });

  it("menerima QRIS dengan nomor referensi dan tanpa kembalian", async () => {
    const fixture = await createFixture("qris");
    const itemId = await createStockItem(fixture, {
      name: "Kopi Susu",
      price: 8000,
      stock: "6.000",
    });

    const sale = await createSale(
      fixture.ctx,
      makePayload({
        fixture,
        key: "qris-1",
        itemId,
        quantity: "2",
        total: 16000,
        methodId: fixture.nonCashMethodId,
        referenceNumber: "QR-2026-0001",
      }),
    );

    expect(sale.total).toBe(16000);
    expect(sale.cashReceived).toBeNull();
    expect(sale.changeAmount).toBeNull();
    expect(sale.referenceNumber).toBe("QR-2026-0001");
    expect(sale.paymentMethod).toEqual({ name: "QRIS", type: "non_cash" });

    const [payment] = await db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.tenantId, fixture.auth.tenant.id),
          eq(payments.saleId, sale.id),
        ),
      );
    expect(payment).toMatchObject({
      methodType: "non_cash",
      referenceNumber: "QR-2026-0001",
      cashReceived: null,
      changeAmount: null,
    });

    const [stock] = await db
      .select({ quantity: stockLevels.quantity })
      .from(stockLevels)
      .where(eq(stockLevels.itemId, itemId));
    expect(stock?.quantity).toBe("4.000");
  });

  it("menolak referensi kosong atau terlalu pendek", async () => {
    const fixture = await createFixture("referensi");
    const itemId = await createStockItem(fixture, {
      name: "Roti Bakar",
      price: 15000,
      stock: "3.000",
    });

    await expect(
      createSale(
        fixture.ctx,
        makePayload({
          fixture,
          key: "referensi-1",
          itemId,
          total: 15000,
          methodId: fixture.nonCashMethodId,
        }),
      ),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      createSale(
        fixture.ctx,
        makePayload({
          fixture,
          key: "referensi-2",
          itemId,
          total: 15000,
          methodId: fixture.nonCashMethodId,
          referenceNumber: "123",
        }),
      ),
    ).rejects.toBeInstanceOf(ValidationError);

    const saleRows = await db
      .select({ id: sales.id })
      .from(sales)
      .where(eq(sales.tenantId, fixture.auth.tenant.id));
    expect(saleRows).toHaveLength(0);
  });

  it("menolak uang diterima pada pembayaran non-tunai", async () => {
    const fixture = await createFixture("nontunai-kas");
    const itemId = await createStockItem(fixture, {
      name: "Nasi Goreng",
      price: 22000,
      stock: "3.000",
    });

    await expect(
      createSale(
        fixture.ctx,
        makePayload({
          fixture,
          key: "nontunai-kas-1",
          itemId,
          total: 22000,
          methodId: fixture.nonCashMethodId,
          referenceNumber: "QR-2026-0002",
          cashReceived: 50000,
        }),
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("mengizinkan non-tunai tanpa referensi bila metode tidak mewajibkannya", async () => {
    const fixture = await createFixture("kartu");
    const itemId = await createStockItem(fixture, {
      name: "Teh Botol",
      price: 7000,
      stock: "5.000",
    });

    const methodId = uuidv7();
    await db.insert(paymentMethods).values({
      id: methodId,
      tenantId: fixture.auth.tenant.id,
      name: "Kartu Debit",
      type: "non_cash",
      isActive: true,
      requiresReference: false,
      sortOrder: 4,
    });

    const sale = await createSale(
      fixture.ctx,
      makePayload({
        fixture,
        key: "kartu-1",
        itemId,
        total: 7000,
        methodId,
      }),
    );

    expect(sale.paymentMethod).toEqual({
      name: "Kartu Debit",
      type: "non_cash",
    });
    expect(sale.referenceNumber).toBeNull();
    expect(sale.changeAmount).toBeNull();
  });
});

describe("M3.2 route API penjualan", () => {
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

  function makeRequest(body: unknown, sessionToken: string): NextRequest {
    return new NextRequest("http://localhost:3000/api/sales", {
      method: "POST",
      headers: {
        host: "localhost:3000",
        origin: "http://localhost:3000",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        cookie: `pos_session=${sessionToken}`,
      },
      body: JSON.stringify(body),
    });
  }

  it("mengembalikan 201 dan menolak payload tidak valid", async () => {
    const fixture = await createFixture("route");
    const itemId = await createStockItem(fixture, {
      name: "Es Teh",
      price: 8000,
      stock: "6.000",
    });
    cookieState.sessionToken = await createSessionToken(fixture.ctx);

    const validBody = {
      idempotencyKey: `sale-${runId}-route-1`,
      clientTotal: 16000,
      items: [{ itemId, quantity: "2" }],
      payment: {
        methodId: fixture.cashMethodId,
        cashReceived: 20000,
      },
    };

    const created = await postSaleRoute(makeRequest(validBody, cookieState.sessionToken));
    expect(created.status).toBe(201);
    const createdBody = await created.json();
    expect(createdBody.sale.receiptNumber).toMatch(/^INV-\d{8}-\d{4}$/);
    expect(createdBody.sale.total).toBe(16000);

    const invalid = await postSaleRoute(
      makeRequest(
        { ...validBody, idempotencyKey: `sale-${runId}-route-2`, items: [] },
        cookieState.sessionToken,
      ),
    );
    expect(invalid.status).toBe(400);
    const invalidBody = await invalid.json();
    expect(invalidBody.code).toBe("VALIDATION_ERROR");
  });
});
