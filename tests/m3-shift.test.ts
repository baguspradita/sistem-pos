import { eq, inArray } from "drizzle-orm";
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
import { POST as postCloseShiftRoute } from "@/app/api/shifts/close/route";
import { POST as postOpenShiftRoute } from "@/app/api/shifts/open/route";
import { ConflictError, ValidationError } from "@/lib/auth/errors";
import { signSessionToken } from "@/lib/auth/session";
import { createSaleSchema } from "@/lib/validators/sale";
import { listActivePaymentMethods } from "@/repositories/payment-method.repository";
import { findOpenShiftByOutlet, findShiftById } from "@/repositories/shift.repository";
import { registerOwnerAndTenant, type AuthResult } from "@/services/auth.service";
import { createSale } from "@/services/checkout.service";
import {
  closeShift as closeShiftService,
  openShift as openShiftService,
} from "@/services/shift.service";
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

function toTenantContext(auth: AuthResult): TenantContext {
  return {
    tenantId: auth.user.tenantId,
    userId: auth.user.id,
    role: auth.user.role,
  };
}

async function registerTrackedTenant(label: string): Promise<AuthResult> {
  const email = `m3-shift-${runId}-${label}@example.test`.toLowerCase();
  trackedEmails.add(email);

  const auth = await registerOwnerAndTenant({
    businessName: `Usaha Shift ${label}`,
    businessType: "retail",
    timezone: "Asia/Jakarta",
    ownerName: `Pemilik ${label}`,
    email,
    password: "Password123!",
  });
  trackedTenantIds.add(auth.tenant.id);
  return auth;
}

interface ShiftFixture {
  auth: AuthResult;
  ctx: TenantContext;
  outletId: string;
  cashMethodId: string;
  nonCashMethodId: string;
  unitId: string;
}

async function createFixture(label: string): Promise<ShiftFixture> {
  const auth = await registerTrackedTenant(label);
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
  const nonCash = methods.find((method) => method.type === "non_cash");

  if (!outlet || !unit || !cash || !nonCash) {
    throw new Error("Fixture shift tidak lengkap");
  }

  return {
    auth,
    ctx: toTenantContext(auth),
    outletId: outlet.id,
    cashMethodId: cash.id,
    nonCashMethodId: nonCash.id,
    unitId: unit.id,
  };
}

async function createItem(
  fixture: ShiftFixture,
  name: string,
  price: number,
): Promise<string> {
  const itemId = uuidv7();
  await db.insert(items).values({
    id: itemId,
    tenantId: fixture.auth.tenant.id,
    unitId: fixture.unitId,
    type: "barang",
    name,
    price,
    trackStock: false,
    isActive: true,
  });
  return itemId;
}

async function sell(
  fixture: ShiftFixture,
  input: {
    key: string;
    itemId: string;
    quantity: string;
    total: number;
    cashReceived?: number;
    methodId?: string;
    referenceNumber?: string;
  },
) {
  return createSale(
    fixture.ctx,
    createSaleSchema.parse({
      idempotencyKey: `sale-${runId}-${input.key}`,
      clientTotal: input.total,
      items: [{ itemId: input.itemId, quantity: input.quantity }],
      payment: {
        methodId: input.methodId ?? fixture.cashMethodId,
        ...(input.cashReceived !== undefined
          ? { cashReceived: input.cashReceived }
          : {}),
        ...(input.referenceNumber !== undefined
          ? { referenceNumber: input.referenceNumber }
          : {}),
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

describe("M3.4 buka shift", () => {
  it("membuka shift dan menolak shift kedua di outlet yang sama", async () => {
    const fixture = await createFixture("buka");
    const shift = await openShiftService(fixture.ctx, { openingCash: 200000 });

    expect(shift.status).toBe("open");
    expect(shift.openingCash).toBe(200000);
    expect(shift.outletId).toBe(fixture.outletId);

    await expect(
      openShiftService(fixture.ctx, { openingCash: 100000 }),
    ).rejects.toBeInstanceOf(ConflictError);

    const openShifts = await db
      .select({ id: shifts.id })
      .from(shifts)
      .where(eq(shifts.tenantId, fixture.auth.tenant.id));
    expect(openShifts).toHaveLength(1);
  });

  it("hanya satu shift terbuka saat dua request buka paralel", async () => {
    const fixture = await createFixture("buka-paralel");

    const results = await Promise.allSettled([
      openShiftService(fixture.ctx, { openingCash: 150000 }),
      openShiftService(fixture.ctx, { openingCash: 150000 }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(
      1,
    );
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(
      1,
    );

    const shiftRows = await db
      .select({ id: shifts.id })
      .from(shifts)
      .where(eq(shifts.tenantId, fixture.auth.tenant.id));
    expect(shiftRows).toHaveLength(1);
  });

  it("tidak menghalangi tenant lain membuka shift di outletnya sendiri", async () => {
    const fixtureA = await createFixture("isolasi-a");
    const fixtureB = await createFixture("isolasi-b");

    await openShiftService(fixtureA.ctx, { openingCash: 100000 });
    await expect(
      openShiftService(fixtureB.ctx, { openingCash: 100000 }),
    ).resolves.toMatchObject({ status: "open" });
  });
});

describe("M3.4 tutup shift", () => {
  it("menutup shift tanpa transaksi dengan selisih nol", async () => {
    const fixture = await createFixture("tutup-kosong");
    const opened = await openShiftService(fixture.ctx, { openingCash: 200000 });

    const closed = await closeShiftService(fixture.ctx, {
      actualCash: 200000,
    });

    expect(closed).toMatchObject({
      id: opened.id,
      status: "closed",
      openingCash: 200000,
      cashSales: 0,
      expectedCash: 200000,
      actualCash: 200000,
      cashDifference: 0,
      closingNote: null,
    });

    await expect(
      findOpenShiftByOutlet(db, fixture.auth.tenant.id, fixture.outletId),
    ).resolves.toBeNull();
  });

  it("menghitung kas seharusnya dari tunai saja", async () => {
    const fixture = await createFixture("tutup-transaksi");
    await openShiftService(fixture.ctx, { openingCash: 200000 });

    const cashItem = await createItem(fixture, "Kopi Susu", 18000);
    const qrisItem = await createItem(fixture, "Roti Bakar", 16000);

    await sell(fixture, {
      key: "tutup-tunai",
      itemId: cashItem,
      quantity: "2",
      total: 36000,
      cashReceived: 50000,
    });
    await sell(fixture, {
      key: "tutup-qris",
      itemId: qrisItem,
      quantity: "1",
      total: 16000,
      methodId: fixture.nonCashMethodId,
      referenceNumber: "QR-2026-0010",
    });

    const closed = await closeShiftService(fixture.ctx, {
      actualCash: 236000,
    });

    expect(closed.cashSales).toBe(36000);
    expect(closed.expectedCash).toBe(236000);
    expect(closed.cashDifference).toBe(0);
  });

  it("mewajibkan catatan saat ada selisih dan menyimpannya", async () => {
    const fixture = await createFixture("selisih");
    const opened = await openShiftService(fixture.ctx, { openingCash: 200000 });

    await expect(
      closeShiftService(fixture.ctx, { actualCash: 190000 }),
    ).rejects.toBeInstanceOf(ValidationError);

    await expect(
      findOpenShiftByOutlet(db, fixture.auth.tenant.id, fixture.outletId),
    ).resolves.toMatchObject({ id: opened.id, status: "open" });

    const closed = await closeShiftService(fixture.ctx, {
      actualCash: 190000,
      note: "Uang receh kurang di laci",
    });

    expect(closed.cashDifference).toBe(-10000);
    expect(closed.closingNote).toBe("Uang receh kurang di laci");

    const stored = await findShiftById(db, fixture.auth.tenant.id, opened.id);
    expect(stored).toMatchObject({
      status: "closed",
      expectedCash: 200000,
      actualCash: 190000,
      cashDifference: -10000,
      closingNote: "Uang receh kurang di laci",
    });
  });

  it("menolak tutup shift bila tidak ada shift terbuka", async () => {
    const fixture = await createFixture("tanpa-shift");

    await expect(
      closeShiftService(fixture.ctx, { actualCash: 0 }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("hanya satu tutup shift yang berhasil saat dua request paralel", async () => {
    const fixture = await createFixture("tutup-paralel");
    await openShiftService(fixture.ctx, { openingCash: 100000 });

    const results = await Promise.allSettled([
      closeShiftService(fixture.ctx, { actualCash: 100000 }),
      closeShiftService(fixture.ctx, { actualCash: 100000 }),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(
      1,
    );
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(
      1,
    );
  });
});

describe("M3.4 route API shift", () => {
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

  function makeRequest(
    path: string,
    body: unknown,
    sessionToken: string,
  ): NextRequest {
    return new NextRequest(`http://localhost:3000${path}`, {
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

  it("membuka dan menutup shift lewat route", async () => {
    const fixture = await createFixture("route");
    cookieState.sessionToken = await createSessionToken(fixture.ctx);

    const opened = await postOpenShiftRoute(
      makeRequest(
        "/api/shifts/open",
        { openingCash: 250000 },
        cookieState.sessionToken,
      ),
    );
    expect(opened.status).toBe(201);
    const openedBody = await opened.json();
    expect(openedBody.shift.status).toBe("open");

    const closed = await postCloseShiftRoute(
      makeRequest(
        "/api/shifts/close",
        { actualCash: 250000 },
        cookieState.sessionToken,
      ),
    );
    expect(closed.status).toBe(200);
    const closedBody = await closed.json();
    expect(closedBody.shift).toMatchObject({
      status: "closed",
      expectedCash: 250000,
      cashDifference: 0,
    });

    const invalid = await postOpenShiftRoute(
      makeRequest(
        "/api/shifts/open",
        { openingCash: "banyak" },
        cookieState.sessionToken,
      ),
    );
    expect(invalid.status).toBe(400);
  });
});
