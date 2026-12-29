import { and, desc, eq, inArray } from "drizzle-orm";
import { NextRequest } from "next/server";
import { v7 as uuidv7 } from "uuid";
import { afterAll, describe, expect, it, vi } from "vitest";
import { GET as getPaymentMethodsRoute, POST as postPaymentMethodsRoute } from "@/app/api/payment-methods/route";
import { PATCH as patchPaymentMethodRoute } from "@/app/api/payment-methods/[id]/route";
import { GET as getSalesRoute } from "@/app/api/sales/route";
import { GET as getSaleDetailRoute } from "@/app/api/sales/[id]/route";
import { GET as getCurrentShiftRoute } from "@/app/api/shifts/current/route";
import { POST as postAdjustStockRoute } from "@/app/api/stock/adjust/route";
import { GET as getStockRoute } from "@/app/api/stock/route";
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
  type UserRole,
} from "@/db/schema.mysql";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import { signSessionToken } from "@/lib/auth/session";
import {
  createPaymentMethodSchema,
  updatePaymentMethodSchema,
} from "@/lib/validators/payment-method";
import { createSaleSchema } from "@/lib/validators/sale";
import { adjustStockSchema } from "@/lib/validators/stock";
import { listActivePaymentMethods } from "@/repositories/payment-method.repository";
import { getStockLevel } from "@/repositories/stock.repository";
import { registerOwnerAndTenant, type AuthResult } from "@/services/auth.service";
import { createSale } from "@/services/checkout.service";
import { listSales } from "@/services/sale.service";
import {
  createPaymentMethod,
  listPaymentMethods,
  updatePaymentMethod,
} from "@/services/payment-method.service";
import { closeShift, openShift } from "@/services/shift.service";
import { adjustStock, listStockOverview } from "@/services/stock.service";
import type { TenantContext } from "@/services/tenant-context";
import { updateTenantSettings } from "@/services/tenant.service";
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
  const email = `m3-spr-${runId}-${label}@example.test`.toLowerCase();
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

function makeGetRequest(path: string, sessionToken: string): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`, {
    method: "GET",
    headers: {
      host: "localhost:3000",
      cookie: `pos_session=${sessionToken}`,
    },
  });
}

function makeMutationRequest(
  path: string,
  method: "POST" | "PATCH",
  body: unknown,
  sessionToken: string,
): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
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

interface TestFixture {
  ownerAuth: AuthResult;
  ownerCtx: TenantContext;
  cashierCtx: TenantContext;
  outletId: string;
  pcsUnitId: string;
  kgUnitId: string;
  cashMethodId: string;
  nonCashMethodId: string;
}

async function createFixture(label: string): Promise<TestFixture> {
  const ownerAuth = await registerOwnerAndTenant({
    businessName: `Usaha SPR ${label}`,
    businessType: "retail",
    timezone: "Asia/Jakarta",
    ownerName: `Pemilik ${label}`,
    email: makeTestEmail(`owner-${label}`),
    password: "Password123!",
  });
  trackedTenantIds.add(ownerAuth.tenant.id);

  const ownerCtx = toTenantContext(ownerAuth);
  const [outlet] = await db
    .select({ id: outlets.id })
    .from(outlets)
    .where(eq(outlets.tenantId, ownerAuth.tenant.id))
    .limit(1);

  const unitRows = await db
    .select({ id: units.id, symbol: units.symbol })
    .from(units)
    .where(eq(units.tenantId, ownerAuth.tenant.id));

  const pcsUnit = unitRows.find((unit) => unit.symbol === "pcs");
  const kgUnit = unitRows.find((unit) => unit.symbol === "kg");
  const methods = await listActivePaymentMethods(db, ownerAuth.tenant.id);
  const cash = methods.find((method) => method.type === "cash");
  const nonCash = methods.find((method) => method.type === "non_cash");

  if (!outlet || !pcsUnit || !kgUnit || !cash || !nonCash) {
    throw new Error("Fixture tidak lengkap");
  }

  const cashier = await createUser(ownerCtx, {
    name: `Kasir ${label}`,
    email: makeTestEmail(`cashier-${label}`),
    password: "Password123!",
    role: "cashier",
    outletIds: [outlet.id],
  });

  return {
    ownerAuth,
    ownerCtx,
    cashierCtx: {
      tenantId: ownerAuth.tenant.id,
      userId: cashier.id,
      role: "cashier",
    },
    outletId: outlet.id,
    pcsUnitId: pcsUnit.id,
    kgUnitId: kgUnit.id,
    cashMethodId: cash.id,
    nonCashMethodId: nonCash.id,
  };
}

async function insertItemRecord(
  fixture: TestFixture,
  input: {
    name: string;
    unitId: string;
    type?: "barang" | "jasa";
    trackStock?: boolean;
    isActive?: boolean;
    price?: number;
    initialStock?: string;
  },
): Promise<string> {
  const itemId = uuidv7();
  await db.insert(items).values({
    id: itemId,
    tenantId: fixture.ownerAuth.tenant.id,
    unitId: input.unitId,
    type: input.type ?? "barang",
    name: input.name,
    price: input.price ?? 15000,
    trackStock: input.trackStock ?? true,
    isActive: input.isActive ?? true,
  });

  if (input.initialStock !== undefined) {
    await db.insert(stockLevels).values({
      id: uuidv7(),
      tenantId: fixture.ownerAuth.tenant.id,
      outletId: fixture.outletId,
      itemId,
      quantity: input.initialStock,
    });
  }

  return itemId;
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
      await db.delete(payments).where(inArray(payments.tenantId, tenantIdList));
      await db.delete(saleItems).where(inArray(saleItems.tenantId, tenantIdList));
      await db.delete(sales).where(inArray(sales.tenantId, tenantIdList));
      await db.delete(stockLedger).where(inArray(stockLedger.tenantId, tenantIdList));
      await db.delete(stockLevels).where(inArray(stockLevels.tenantId, tenantIdList));
      await db.delete(shifts).where(inArray(shifts.tenantId, tenantIdList));
      await db.delete(saleCounters).where(inArray(saleCounters.tenantId, tenantIdList));
      await db.delete(priceHistory).where(inArray(priceHistory.tenantId, tenantIdList));
      await db.delete(items).where(inArray(items.tenantId, tenantIdList));
      await db.delete(categories).where(inArray(categories.tenantId, tenantIdList));
      await db.delete(units).where(inArray(units.tenantId, tenantIdList));
      await db.delete(auditLogs).where(inArray(auditLogs.tenantId, tenantIdList));
      await db.delete(analyticsEvents).where(inArray(analyticsEvents.tenantId, tenantIdList));
      await db.delete(userSessions).where(inArray(userSessions.tenantId, tenantIdList));
      await db.delete(userOutlets).where(inArray(userOutlets.tenantId, tenantIdList));
      await db.delete(paymentMethods).where(inArray(paymentMethods.tenantId, tenantIdList));
      await db.delete(users).where(inArray(users.tenantId, tenantIdList));
      await db.delete(outlets).where(inArray(outlets.tenantId, tenantIdList));
      await db.delete(tenants).where(inArray(tenants.id, tenantIdList));
    }

    if (emailList.length > 0) {
      await db.delete(loginAttempts).where(inArray(loginAttempts.email, emailList));
    }
  } finally {
    await pool.end();
  }
});
describe("Permissions & Validators", () => {
  it("memastikan izin stock:manage, payment_methods:manage, dan sales:read sesuai peran", () => {
    expect(canAccess("owner", "stock:manage")).toBe(true);
    expect(canAccess("manager" as UserRole, "stock:manage")).toBe(false);
    expect(canAccess("cashier", "stock:manage")).toBe(false);

    expect(canAccess("owner", "payment_methods:manage")).toBe(true);
    expect(canAccess("manager" as UserRole, "payment_methods:manage")).toBe(false);
    expect(canAccess("cashier", "payment_methods:manage")).toBe(false);

    expect(canAccess("owner", "sales:read")).toBe(true);
    expect(canAccess("manager" as UserRole, "sales:read")).toBe(false);
    expect(canAccess("cashier", "sales:read")).toBe(true);
  });

  it("memvalidasi adjustStockSchema dan payment method schemas dengan ketat", () => {
    const itemId = uuidv7();

    const validPurchase = adjustStockSchema.safeParse({
      itemId,
      type: "purchase_in",
      quantityDelta: "+12.5",
      reason: "Stok masuk pagi",
    });
    expect(validPurchase.success).toBe(true);
    if (validPurchase.success) {
      expect(validPurchase.data.quantityDelta).toBe("12.500");
    }

    const validAdj = adjustStockSchema.safeParse({
      itemId,
      type: "adjustment",
      quantityDelta: "-2.25",
      reason: "Koreksi opname",
    });
    expect(validAdj.success).toBe(true);
    if (validAdj.success) {
      expect(validAdj.data.quantityDelta).toBe("-2.250");
    }

    expect(
      adjustStockSchema.safeParse({
        itemId,
        type: "purchase_in",
        quantityDelta: "0",
        reason: "Stok nol",
      }).success,
    ).toBe(false);

    expect(
      adjustStockSchema.safeParse({
        itemId,
        type: "purchase_in",
        quantityDelta: "-5",
        reason: "Negatif tidak valid",
      }).success,
    ).toBe(false);

    expect(
      adjustStockSchema.safeParse({
        itemId,
        type: "adjustment",
        quantityDelta: "0.000",
        reason: "Selisih nol",
      }).success,
    ).toBe(false);

    expect(
      adjustStockSchema.safeParse({
        itemId,
        type: "adjustment",
        quantityDelta: "1.2345",
        reason: "Terlalu banyak desimal",
      }).success,
    ).toBe(false);

    expect(
      adjustStockSchema.safeParse({
        itemId,
        type: "purchase_in",
        quantityDelta: 5,
        reason: "Bukan string",
      }).success,
    ).toBe(false);

    expect(
      adjustStockSchema.safeParse({
        itemId,
        type: "purchase_in",
        quantityDelta: "5",
        reason: "ab",
      }).success,
    ).toBe(false);

    expect(
      createPaymentMethodSchema.safeParse({
        name: "GoPay",
        type: "non_cash",
      }).success,
    ).toBe(true);
    expect(updatePaymentMethodSchema.safeParse({}).success).toBe(false);
  });
});

describe("FR-STK-03 Stock-in & Penyesuaian Manual", () => {
  it("mencatat purchase_in dari nol, adjustment positif/negatif, dan audit log", async () => {
    const fixture = await createFixture("stock-crud");
    const kgItemId = await insertItemRecord(fixture, {
      name: "Biji Kopi",
      unitId: fixture.kgUnitId,
    });
    const serviceItemId = await insertItemRecord(fixture, {
      name: "Jasa Seduh",
      unitId: fixture.pcsUnitId,
      type: "jasa",
      trackStock: false,
    });
    const untrackedItemId = await insertItemRecord(fixture, {
      name: "Gelas Plastik",
      unitId: fixture.pcsUnitId,
      type: "barang",
      trackStock: false,
    });
    await insertItemRecord(fixture, {
      name: "Item Nonaktif",
      unitId: fixture.pcsUnitId,
      isActive: false,
      initialStock: "5.000",
    });

    const initialOverview = await listStockOverview(fixture.ownerCtx);
    expect(initialOverview.outletId).toBe(fixture.outletId);
    expect(initialOverview.items.map((item) => item.name)).toEqual([
      "Biji Kopi",
    ]);
    expect(initialOverview.items[0].quantity).toBe("0.000");

    // Purchase in inserts initial stock_levels row
    const stockIn = await adjustStock(
      fixture.ownerCtx,
      adjustStockSchema.parse({
        itemId: kgItemId,
        type: "purchase_in",
        quantityDelta: "2.5",
        reason: "Pembelian dari roastery",
      }),
    );
    expect(stockIn.quantityBefore).toBe("0.000");
    expect(stockIn.quantityDelta).toBe("2.500");
    expect(stockIn.quantityAfter).toBe("2.500");

    // Manual negative adjustment
    const adjusted = await adjustStock(
      fixture.ownerCtx,
      adjustStockSchema.parse({
        itemId: kgItemId,
        type: "adjustment",
        quantityDelta: "-0.75",
        reason: "Penyusutan penimbangan",
      }),
    );
    expect(adjusted.quantityBefore).toBe("2.500");
    expect(adjusted.quantityDelta).toBe("-0.750");
    expect(adjusted.quantityAfter).toBe("1.750");

    const stored = await getStockLevel(db, {
      tenantId: fixture.ownerAuth.tenant.id,
      outletId: fixture.outletId,
      itemId: kgItemId,
    });
    expect(stored?.quantity).toBe("1.750");

    const overviewAfter = await listStockOverview(fixture.ownerCtx, {
      search: "Kopi",
    });
    expect(overviewAfter.items).toHaveLength(1);
    expect(overviewAfter.items[0].quantity).toBe("1.750");
    expect(overviewAfter.ledger).toHaveLength(2);
    expect(overviewAfter.ledger[0]).toMatchObject({
      itemName: "Biji Kopi",
      unitSymbol: "kg",
      type: "adjustment",
      quantityDelta: "-0.750",
      quantityAfter: "1.750",
      reason: "Penyusutan penimbangan",
      referenceType: "manual",
      referenceId: null,
      actorName: fixture.ownerAuth.user.name,
    });

    const overviewWithoutLedger = await listStockOverview(fixture.ownerCtx, {
      search: "Kopi",
      includeLedger: false,
    });
    expect(overviewWithoutLedger.items).toHaveLength(1);
    expect(overviewWithoutLedger.items[0].quantity).toBe("1.750");
    expect(overviewWithoutLedger.ledger).toEqual([]);

    const auditRows = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, fixture.ownerAuth.tenant.id),
          eq(auditLogs.action, "stock.adjusted"),
        ),
      )
      .orderBy(desc(auditLogs.createdAt));
    expect(auditRows).toHaveLength(2);

    // Rejects service and untracked barang items
    await expect(
      adjustStock(
        fixture.ownerCtx,
        adjustStockSchema.parse({
          itemId: serviceItemId,
          type: "purchase_in",
          quantityDelta: "1",
          reason: "Test jasa",
        }),
      ),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      adjustStock(
        fixture.ownerCtx,
        adjustStockSchema.parse({
          itemId: untrackedItemId,
          type: "purchase_in",
          quantityDelta: "1",
          reason: "Test untracked",
        }),
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("menolak stok negatif (ConflictError) dan menegakkan satuan bulat vs desimal", async () => {
    const fixture = await createFixture("stock-rules");
    const pcsItemId = await insertItemRecord(fixture, {
      name: "Roti Kemasan",
      unitId: fixture.pcsUnitId,
      initialStock: "3.000",
    });
    const noRowItemId = await insertItemRecord(fixture, {
      name: "Susu UHT",
      unitId: fixture.pcsUnitId,
    });

    // Reject negative adjustment when no stock_levels row exists
    await expect(
      adjustStock(
        fixture.ownerCtx,
        adjustStockSchema.parse({
          itemId: noRowItemId,
          type: "adjustment",
          quantityDelta: "-1",
          reason: "Kurangi dari nol",
        }),
      ),
    ).rejects.toBeInstanceOf(ConflictError);

    // Reject negative adjustment exceeding available stock
    await expect(
      adjustStock(
        fixture.ownerCtx,
        adjustStockSchema.parse({
          itemId: pcsItemId,
          type: "adjustment",
          quantityDelta: "-4",
          reason: "Barang rusak berlebih",
        }),
      ),
    ).rejects.toBeInstanceOf(ConflictError);

    const unchanged = await getStockLevel(db, {
      tenantId: fixture.ownerAuth.tenant.id,
      outletId: fixture.outletId,
      itemId: pcsItemId,
    });
    expect(unchanged?.quantity).toBe("3.000");

    // Reject decimal quantity for whole-number unit (pcs)
    await expect(
      adjustStock(
        fixture.ownerCtx,
        adjustStockSchema.parse({
          itemId: pcsItemId,
          type: "purchase_in",
          quantityDelta: "1.5",
          reason: "Desimal tidak boleh untuk pcs",
        }),
      ),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      adjustStock(
        fixture.ownerCtx,
        adjustStockSchema.parse({
          itemId: pcsItemId,
          type: "adjustment",
          quantityDelta: "-1.25",
          reason: "Desimal negatif pcs",
        }),
      ),
    ).rejects.toBeInstanceOf(ValidationError);

    // Parallel purchase_in on item without stock_levels row safely accumulates
    const [p1, p2] = await Promise.all([
      adjustStock(
        fixture.ownerCtx,
        adjustStockSchema.parse({
          itemId: noRowItemId,
          type: "purchase_in",
          quantityDelta: "5",
          reason: "Batch pagi 1",
        }),
      ),
      adjustStock(
        fixture.ownerCtx,
        adjustStockSchema.parse({
          itemId: noRowItemId,
          type: "purchase_in",
          quantityDelta: "3",
          reason: "Batch pagi 2",
        }),
      ),
    ]);
    expect(p1.quantityAfter).toBeDefined();
    expect(p2.quantityAfter).toBeDefined();
    const afterParallel = await getStockLevel(db, {
      tenantId: fixture.ownerAuth.tenant.id,
      outletId: fixture.outletId,
      itemId: noRowItemId,
    });
    expect(afterParallel?.quantity).toBe("8.000");
  });

  it("memblokir kasir (403), menjaga isolasi lintas tenant, dan melayani route GET/POST stok", async () => {
    const fixtureA = await createFixture("stock-iso-a");
    const fixtureB = await createFixture("stock-iso-b");

    const itemA = await insertItemRecord(fixtureA, {
      name: "Teh Celup",
      unitId: fixtureA.pcsUnitId,
    });
    const itemB = await insertItemRecord(fixtureB, {
      name: "Kopi Tenant B",
      unitId: fixtureB.pcsUnitId,
      initialStock: "10.000",
    });

    // Cashier blocked in service
    await expect(
      adjustStock(
        fixtureA.cashierCtx,
        adjustStockSchema.parse({
          itemId: itemA,
          type: "purchase_in",
          quantityDelta: "5",
          reason: "Kasir coba tambah",
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);

    // Cross-tenant isolation
    await expect(
      adjustStock(
        fixtureA.ownerCtx,
        adjustStockSchema.parse({
          itemId: itemB,
          type: "purchase_in",
          quantityDelta: "5",
          reason: "Akses item tenant lain",
        }),
      ),
    ).rejects.toBeInstanceOf(NotFoundError);

    await expect(
      adjustStock(
        fixtureA.ownerCtx,
        adjustStockSchema.parse({
          outletId: fixtureB.outletId,
          itemId: itemA,
          type: "purchase_in",
          quantityDelta: "5",
          reason: "Akses outlet tenant lain",
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);

    // Route handler tests
    const cashierToken = await createSessionToken(fixtureA.cashierCtx);
    const ownerToken = await createSessionToken(fixtureA.ownerCtx);

    cookieState.sessionToken = cashierToken;
    const cashierPostRes = await postAdjustStockRoute(
      makeMutationRequest(
        "/api/stock/adjust",
        "POST",
        {
          itemId: itemA,
          type: "purchase_in",
          quantityDelta: "5",
          reason: "Kasir via API",
        },
        cashierToken,
      ),
    );
    expect(cashierPostRes.status).toBe(403);

    cookieState.sessionToken = ownerToken;
    const ownerPostRes = await postAdjustStockRoute(
      makeMutationRequest(
        "/api/stock/adjust",
        "POST",
        {
          itemId: itemA,
          type: "purchase_in",
          quantityDelta: "10",
          reason: "Restok dari API",
        },
        ownerToken,
      ),
    );
    expect(ownerPostRes.status).toBe(200);
    const postBody = await ownerPostRes.json();
    expect(postBody.adjustment.quantityAfter).toBe("10.000");

    const getRes = await getStockRoute(
      makeGetRequest("/api/stock", ownerToken),
    );
    expect(getRes.status).toBe(200);
    const getBody = await getRes.json();
    expect(getBody.outletId).toBe(fixtureA.outletId);
    expect(getBody.items).toHaveLength(1);
    expect(getBody.items[0].quantity).toBe("10.000");
    expect(getBody.ledger).toHaveLength(1);

    const noLedgerRes = await getStockRoute(
      makeGetRequest("/api/stock?includeLedger=false", ownerToken),
    );
    expect(noLedgerRes.status).toBe(200);
    const noLedgerBody = await noLedgerRes.json();
    expect(noLedgerBody.items).toHaveLength(1);
    expect(noLedgerBody.items[0].quantity).toBe("10.000");
    expect(noLedgerBody.ledger).toEqual([]);

    const invalidLedgerRes = await getStockRoute(
      makeGetRequest("/api/stock?includeLedger=yes", ownerToken),
    );
    expect(invalidLedgerRes.status).toBe(400);

    const invalidQueryRes = await getStockRoute(
      makeGetRequest("/api/stock?outletId=bukan-uuid", ownerToken),
    );
    expect(invalidQueryRes.status).toBe(400);

    const maxSearchRes = await getStockRoute(
      makeGetRequest(`/api/stock?search=${"a".repeat(120)}`, ownerToken),
    );
    expect(maxSearchRes.status).toBe(200);

    const tooLongSearchRes = await getStockRoute(
      makeGetRequest(`/api/stock?search=${"a".repeat(121)}`, ownerToken),
    );
    expect(tooLongSearchRes.status).toBe(400);
  });
});
describe("FR-PAY-02 & FR-SET-05 Metode Pembayaran CRUD", () => {
  it("membuat, memperbarui, mengaudit, dan mencegah penonaktifan metode aktif terakhir", async () => {
    const fixture = await createFixture("pm-crud");

    // Cashier cannot create or update
    await expect(
      createPaymentMethod(
        fixture.cashierCtx,
        createPaymentMethodSchema.parse({
          name: "GoPay",
          type: "non_cash",
          requiresReference: true,
          sortOrder: 4,
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);

    // Owner creates GoPay
    const gopay = await createPaymentMethod(
      fixture.ownerCtx,
      createPaymentMethodSchema.parse({
        name: "GoPay",
        type: "non_cash",
        requiresReference: true,
        sortOrder: 4,
      }),
    );
    expect(gopay).toMatchObject({
      name: "GoPay",
      type: "non_cash",
      requiresReference: true,
      isActive: true,
      sortOrder: 4,
    });

    // Duplicate name rejected case-insensitively
    await expect(
      createPaymentMethod(
        fixture.ownerCtx,
        createPaymentMethodSchema.parse({
          name: "gopay",
          type: "non_cash",
        }),
      ),
    ).rejects.toBeInstanceOf(ConflictError);

    // Update name and sortOrder preserving requiresReference
    const updatedGopay = await updatePaymentMethod(
      fixture.ownerCtx,
      gopay.id,
      updatePaymentMethodSchema.parse({
        name: "GoPay QR",
        sortOrder: 10,
      }),
    );
    expect(updatedGopay).toMatchObject({
      id: gopay.id,
      name: "GoPay QR",
      requiresReference: true,
      isActive: true,
      sortOrder: 10,
    });

    // Deactivate until 1 remains active
    const allMethods = await listPaymentMethods(fixture.ownerCtx, {
      includeInactive: true,
    });
    expect(allMethods).toHaveLength(3);

    for (let i = 0; i < allMethods.length - 1; i++) {
      const deactivated = await updatePaymentMethod(
        fixture.ownerCtx,
        allMethods[i].id,
        { isActive: false },
      );
      expect(deactivated.isActive).toBe(false);
    }

    const activeOnly = await listPaymentMethods(fixture.cashierCtx);
    expect(activeOnly).toHaveLength(1);

    // Attempt to deactivate last active method fails with ValidationError
    const lastActive = activeOnly[0];
    await expect(
      updatePaymentMethod(fixture.ownerCtx, lastActive.id, { isActive: false }),
    ).rejects.toBeInstanceOf(ValidationError);

    // Re-activate one and verify parallel deactivation of last 2 only allows 1
    await updatePaymentMethod(fixture.ownerCtx, allMethods[0].id, {
      isActive: true,
    });
    const nowActive = await listPaymentMethods(fixture.ownerCtx);
    expect(nowActive).toHaveLength(2);

    const parallelResults = await Promise.allSettled([
      updatePaymentMethod(fixture.ownerCtx, nowActive[0].id, { isActive: false }),
      updatePaymentMethod(fixture.ownerCtx, nowActive[1].id, { isActive: false }),
    ]);
    expect(parallelResults.filter((r) => r.status === "fulfilled")).toHaveLength(
      1,
    );
    expect(parallelResults.filter((r) => r.status === "rejected")).toHaveLength(
      1,
    );

    const remainingActive = await listPaymentMethods(fixture.ownerCtx);
    expect(remainingActive).toHaveLength(1);

    // Audit logs recorded
    const pmAudits = await db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, fixture.ownerAuth.tenant.id),
          eq(auditLogs.entityType, "payment_method"),
        ),
      );
    expect(pmAudits.some((log) => log.action === "payment_method.created")).toBe(
      true,
    );
    expect(pmAudits.some((log) => log.action === "payment_method.updated")).toBe(
      true,
    );
  });

  it("melayani route GET/POST /api/payment-methods dan PATCH /api/payment-methods/[id]", async () => {
    const fixtureA = await createFixture("pm-route-a");
    const fixtureB = await createFixture("pm-route-b");

    const cashierToken = await createSessionToken(fixtureA.cashierCtx);
    const ownerToken = await createSessionToken(fixtureA.ownerCtx);

    cookieState.sessionToken = cashierToken;
    const listRes = await getPaymentMethodsRoute(
      makeGetRequest("/api/payment-methods", cashierToken),
    );
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.paymentMethods).toHaveLength(2);

    const forbiddenCreateRes = await postPaymentMethodsRoute(
      makeMutationRequest(
        "/api/payment-methods",
        "POST",
        { name: "OVO", type: "non_cash", requiresReference: true },
        cashierToken,
      ),
    );
    expect(forbiddenCreateRes.status).toBe(403);

    cookieState.sessionToken = ownerToken;
    const createRes = await postPaymentMethodsRoute(
      makeMutationRequest(
        "/api/payment-methods",
        "POST",
        { name: "OVO", type: "non_cash", requiresReference: true, sortOrder: 5 },
        ownerToken,
      ),
    );
    expect(createRes.status).toBe(201);
    const createdBody = await createRes.json();
    const ovoId = createdBody.paymentMethod.id as string;

    const patchRes = await patchPaymentMethodRoute(
      makeMutationRequest(
        `/api/payment-methods/${ovoId}`,
        "PATCH",
        { isActive: false },
        ownerToken,
      ),
      { params: Promise.resolve({ id: ovoId }) },
    );
    expect(patchRes.status).toBe(200);
    const patchedBody = await patchPaymentMethodRoute(
      makeMutationRequest(
        `/api/payment-methods/${ovoId}`,
        "PATCH",
        { name: "OVO Cash", isActive: true },
        ownerToken,
      ),
      { params: Promise.resolve({ id: ovoId }) },
    );
    expect(patchedBody.status).toBe(200);
    const patchedJson = await patchedBody.json();
    expect(patchedJson.paymentMethod.name).toBe("OVO Cash");
    expect(patchedJson.paymentMethod.isActive).toBe(true);

    // Cross-tenant PATCH returns 404
    const ownerBToken = await createSessionToken(fixtureB.ownerCtx);
    cookieState.sessionToken = ownerBToken;
    const crossTenantPatch = await patchPaymentMethodRoute(
      makeMutationRequest(
        `/api/payment-methods/${ovoId}`,
        "PATCH",
        { name: "Hack" },
        ownerBToken,
      ),
      { params: Promise.resolve({ id: ovoId }) },
    );
    expect(crossTenantPatch.status).toBe(404);

    // Invalid UUID returns 400
    const invalidIdPatch = await patchPaymentMethodRoute(
      makeMutationRequest(
        "/api/payment-methods/bukan-uuid",
        "PATCH",
        { name: "Test" },
        ownerBToken,
      ),
      { params: Promise.resolve({ id: "bukan-uuid" }) },
    );
    expect(invalidIdPatch.status).toBe(400);
  });
});

describe("M4 Read APIs (shifts/current, sales list & detail)", () => {
  it("mengembalikan shift aktif beserta cashSales & expectedCash, dan null saat tidak ada shift terbuka", async () => {
    const fixture = await createFixture("read-shift");
    const cashierToken = await createSessionToken(fixture.cashierCtx);
    cookieState.sessionToken = cashierToken;

    const beforeOpenRes = await getCurrentShiftRoute(
      makeGetRequest("/api/shifts/current", cashierToken),
    );
    expect(beforeOpenRes.status).toBe(200);
    expect(await beforeOpenRes.json()).toEqual({
      outletId: fixture.outletId,
      shift: null,
    });

    await openShift(fixture.cashierCtx, { openingCash: 100000 });
    const itemId = await insertItemRecord(fixture, {
      name: "Kopi Hitam",
      unitId: fixture.pcsUnitId,
      price: 12000,
      initialStock: "20.000",
    });

    // Cash sale: 24000
    await createSale(
      fixture.cashierCtx,
      createSaleSchema.parse({
        idempotencyKey: `spr-shift-cash-${runId}`,
        clientTotal: 24000,
        items: [{ itemId, quantity: "2" }],
        payment: { methodId: fixture.cashMethodId, cashReceived: 50000 },
      }),
    );

    // Non-cash sale: 12000 (excluded from cashSales)
    await createSale(
      fixture.cashierCtx,
      createSaleSchema.parse({
        idempotencyKey: `spr-shift-qris-${runId}`,
        clientTotal: 12000,
        items: [{ itemId, quantity: "1" }],
        payment: {
          methodId: fixture.nonCashMethodId,
          referenceNumber: "QRIS-9988",
        },
      }),
    );

    // Voided cash sale: 12000 (excluded from cashSales)
    const voidedSale = await createSale(
      fixture.cashierCtx,
      createSaleSchema.parse({
        idempotencyKey: `spr-shift-void-${runId}`,
        clientTotal: 12000,
        items: [{ itemId, quantity: "1" }],
        payment: { methodId: fixture.cashMethodId, cashReceived: 20000 },
      }),
    );
    await voidSale(fixture.ownerCtx, voidedSale.id, {
      reason: "Salah pencet kasir",
    });

    const currentRes = await getCurrentShiftRoute(
      makeGetRequest(
        `/api/shifts/current?outletId=${fixture.outletId}`,
        cashierToken,
      ),
    );
    expect(currentRes.status).toBe(200);
    const currentBody = await currentRes.json();
    expect(currentBody.outletId).toBe(fixture.outletId);
    expect(currentBody.shift).toMatchObject({
      status: "open",
      openingCash: 100000,
      cashSales: 24000,
      expectedCash: 124000,
      actualCash: null,
    });

    await closeShift(fixture.cashierCtx, { actualCash: 124000 });
    const afterCloseRes = await getCurrentShiftRoute(
      makeGetRequest("/api/shifts/current", cashierToken),
    );
    expect(afterCloseRes.status).toBe(200);
    expect(await afterCloseRes.json()).toEqual({
      outletId: fixture.outletId,
      shift: null,
    });
  });

  it("melayani GET /api/sales (filter status, tanggal, limit) dan GET /api/sales/[id] untuk reprint struk", async () => {
    const fixtureA = await createFixture("read-sales-a");
    const fixtureB = await createFixture("read-sales-b");

    await updateTenantSettings(fixtureA.ownerCtx, {
      phone: "08123456789",
      address: "Jl. Merdeka No. 10, Yogyakarta",
      receiptWidth: 80,
      receiptHeader: "Selamat Datang di Toko Kami",
      receiptFooter: "Barang yang sudah dibeli tidak dapat dikembalikan",
    });

    await openShift(fixtureA.cashierCtx, { openingCash: 50000 });
    const itemId = await insertItemRecord(fixtureA, {
      name: "Roti Cokelat",
      unitId: fixtureA.pcsUnitId,
      price: 15000,
      initialStock: "30.000",
    });

    const completedSale = await createSale(
      fixtureA.cashierCtx,
      createSaleSchema.parse({
        idempotencyKey: `spr-sale-1-${runId}`,
        clientTotal: 30000,
        items: [{ itemId, quantity: "2" }],
        payment: { methodId: fixtureA.cashMethodId, cashReceived: 50000 },
      }),
    );

    const toVoidSale = await createSale(
      fixtureA.cashierCtx,
      createSaleSchema.parse({
        idempotencyKey: `spr-sale-2-${runId}`,
        clientTotal: 15000,
        items: [{ itemId, quantity: "1" }],
        payment: {
          methodId: fixtureA.nonCashMethodId,
          referenceNumber: "TRF-102938",
        },
      }),
    );
    await voidSale(fixtureA.ownerCtx, toVoidSale.id, {
      reason: "Pembeli batal pesan",
    });

    const cashierToken = await createSessionToken(fixtureA.cashierCtx);
    cookieState.sessionToken = cashierToken;

    const allSalesRes = await getSalesRoute(
      makeGetRequest("/api/sales", cashierToken),
    );
    expect(allSalesRes.status).toBe(200);
    const allSalesBody = await allSalesRes.json();
    expect(allSalesBody.outletId).toBe(fixtureA.outletId);
    expect(allSalesBody.sales).toHaveLength(2);
    expect(allSalesBody.sales[0]).toMatchObject({
      cashierName: `Kasir read-sales-a`,
    });
    expect(allSalesBody.sales.some((s: { paymentMethodName: string }) => s.paymentMethodName === "Tunai")).toBe(true);
    expect(allSalesBody.sales.some((s: { paymentMethodName: string }) => s.paymentMethodName === "QRIS")).toBe(true);

    const voidedOnlyRes = await getSalesRoute(
      makeGetRequest("/api/sales?status=voided&limit=10", cashierToken),
    );
    expect(voidedOnlyRes.status).toBe(200);
    const voidedBody = await voidedOnlyRes.json();
    expect(voidedBody.sales).toHaveLength(1);
    expect(voidedBody.sales[0].id).toBe(toVoidSale.id);
    expect(voidedBody.sales[0].status).toBe("voided");

    // Date filter matching today in Asia/Jakarta
    const todayWib = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Jakarta",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());

    const dateFilteredRes = await getSalesRoute(
      makeGetRequest(
        `/api/sales?dateFrom=${todayWib}&dateTo=${todayWib}&status=completed`,
        cashierToken,
      ),
    );
    expect(dateFilteredRes.status).toBe(200);
    const dateFilteredBody = await dateFilteredRes.json();
    expect(dateFilteredBody.sales).toHaveLength(1);
    expect(dateFilteredBody.sales[0].id).toBe(completedSale.id);

    // Invalid query parameters return 400
    expect(
      (
        await getSalesRoute(
          makeGetRequest("/api/sales?limit=101", cashierToken),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await getSalesRoute(
          makeGetRequest("/api/sales?status=unknown", cashierToken),
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await getSalesRoute(
          makeGetRequest(
            "/api/sales?dateFrom=2026-12-20&dateTo=2026-12-10",
            cashierToken,
          ),
        )
      ).status,
    ).toBe(400);

    // Batas rentang tanggal 366 hari (inklusif) diizinkan, 367 hari dan tahun di luar MySQL ditolak.
    await expect(
      listSales(fixtureA.cashierCtx, {
        dateFrom: "2024-01-01",
        dateTo: "2024-12-31",
      }),
    ).resolves.toMatchObject({ outletId: fixtureA.outletId });
    await expect(
      listSales(fixtureA.cashierCtx, {
        dateFrom: "2024-01-01",
        dateTo: "2025-01-01",
      }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      listSales(fixtureA.cashierCtx, { dateFrom: "1000-12-31" }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      listSales(fixtureA.cashierCtx, { dateFrom: "9999-01-01T00:00:00Z" }),
    ).rejects.toBeInstanceOf(ValidationError);

    // GET /api/sales/[id] detail with tenant receipt config
    const detailRes = await getSaleDetailRoute(
      makeGetRequest(`/api/sales/${completedSale.id}`, cashierToken),
      { params: Promise.resolve({ id: completedSale.id }) },
    );
    expect(detailRes.status).toBe(200);
    const detailBody = await detailRes.json();
    expect(detailBody.sale).toMatchObject({
      id: completedSale.id,
      receiptNumber: completedSale.receiptNumber,
      status: "completed",
      total: 30000,
      cashierName: "Kasir read-sales-a",
      outletName: "Outlet Utama",
    });
    expect(detailBody.items).toHaveLength(1);
    expect(detailBody.items[0]).toMatchObject({
      name: "Roti Cokelat",
      unitName: "pcs",
      unitPrice: 15000,
      quantity: "2.000",
      subtotal: 30000,
    });
    expect(detailBody.payments).toHaveLength(1);
    expect(detailBody.payments[0]).toMatchObject({
      methodName: "Tunai",
      methodType: "cash",
      amount: 30000,
      cashReceived: 50000,
      changeAmount: 20000,
    });
    expect(detailBody.tenant).toEqual({
      name: "Usaha SPR read-sales-a",
      address: "Jl. Merdeka No. 10, Yogyakarta",
      phone: "08123456789",
      logoUrl: null,
      receiptWidth: 80,
      receiptHeader: "Selamat Datang di Toko Kami",
      receiptFooter: "Barang yang sudah dibeli tidak dapat dikembalikan",
    });

    // Cross-tenant detail returns 404
    const tenantBToken = await createSessionToken(fixtureB.ownerCtx);
    cookieState.sessionToken = tenantBToken;
    const crossTenantDetail = await getSaleDetailRoute(
      makeGetRequest(`/api/sales/${completedSale.id}`, tenantBToken),
      { params: Promise.resolve({ id: completedSale.id }) },
    );
    expect(crossTenantDetail.status).toBe(404);

    // Invalid ID returns 400
    const invalidIdDetail = await getSaleDetailRoute(
      makeGetRequest("/api/sales/bukan-uuid", tenantBToken),
      { params: Promise.resolve({ id: "bukan-uuid" }) },
    );
    expect(invalidIdDetail.status).toBe(400);
  });
});