import { and, desc, eq, inArray } from "drizzle-orm";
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
  priceHistory,
  stockLevels,
  tenants,
  units,
  userOutlets,
  userSessions,
  users,
} from "@/db/schema.mysql";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { signSessionToken } from "@/lib/auth/session";
import {
  DEFAULT_SKU_PREFIX,
  deriveCategorySkuPrefix,
  extractSkuSequence,
  formatSequentialSku,
  getNextSkuSequenceFromList,
} from "@/lib/sku-generator";
import {
  createCategorySchema,
  createItemSchema,
  createUnitSchema,
  isSafeItemImageUrl,
  updateCategorySchema,
  updateItemSchema,
  updateUnitSchema,
} from "@/lib/validators/catalog";
import { registerOwnerAndTenant, type AuthResult } from "@/services/auth.service";
import {
  createCategory,
  createItem,
  createUnit,
  getItemDetail,
  listItems,
  listUnits,
  updateCategory,
  updateItem,
  updateUnit,
} from "@/services/catalog.service";
import type { TenantContext } from "@/services/tenant-context";
import { createUser } from "@/services/user.service";
import {
  GET as getUnitsRoute,
  POST as postUnitsRoute,
} from "@/app/api/units/route";
import { PATCH as patchUnitRoute } from "@/app/api/units/[id]/route";
import {
  GET as getCategoriesRoute,
  POST as postCategoriesRoute,
} from "@/app/api/categories/route";
import { PATCH as patchCategoryRoute } from "@/app/api/categories/[id]/route";
import {
  GET as getItemsRoute,
  POST as postItemsRoute,
} from "@/app/api/items/route";
import { GET as getNextSkuRoute } from "@/app/api/items/next-sku/route";
import {
  GET as getItemByIdRoute,
  PATCH as patchItemByIdRoute,
} from "@/app/api/items/[id]/route";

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
const trackedTenantIds = new Set<string>();
const trackedEmails = new Set<string>();

function makeTestEmail(label: string): string {
  const email = `m2-test-${runId}-${label}@example.test`.toLowerCase();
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
    businessName: `Usaha M2 ${label}`,
    businessType: "retail",
    timezone: "Asia/Jakarta",
    ownerName: `Pemilik ${label}`,
    email: makeTestEmail(label),
    password: "Password123!",
  });
  trackedTenantIds.add(auth.tenant.id);
  return auth;
}

async function createSignedSessionForUser(ctx: TenantContext): Promise<string> {
  const jti = uuidv7();
  const expiresAt = new Date(Date.now() + 3600 * 1000);
  await db.insert(userSessions).values({
    id: jti,
    tenantId: ctx.tenantId,
    userId: ctx.userId,
    expiresAt,
    revokedAt: null,
  });
  return signSessionToken({
    userId: ctx.userId,
    tenantId: ctx.tenantId,
    role: ctx.role,
    jti,
  });
}

function makeSameOriginRequest(
  url: string,
  method: "GET" | "POST" | "PATCH",
  body?: unknown,
): NextRequest {
  const headers: Record<string, string> = {
    host: "localhost:3000",
  };
  if (method !== "GET") {
    headers.origin = "http://localhost:3000";
    headers["sec-fetch-site"] = "same-origin";
    headers["content-type"] = "application/json";
  }

  return new NextRequest(url, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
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
        .delete(stockLevels)
        .where(inArray(stockLevels.tenantId, tenantIdList));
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

describe("M2 Zod catalog validators", () => {
  it("validates unit and category schemas without force-casting strings", () => {
    expect(
      createUnitSchema.safeParse({
        name: "  Kotak  ",
        symbol: " ktk ",
        allowDecimal: false,
      }),
    ).toEqual({
      success: true,
      data: { name: "Kotak", symbol: "ktk", allowDecimal: false },
    });

    expect(
      createUnitSchema.safeParse({
        name: "Kotak",
        symbol: "ktk",
        allowDecimal: "false",
      }).success,
    ).toBe(false);

    expect(updateUnitSchema.safeParse({}).success).toBe(false);

    const catParsed = createCategorySchema.safeParse({ name: "  Minuman  " });
    expect(catParsed.success).toBe(true);
    if (catParsed.success) {
      expect(catParsed.data).toEqual({ name: "Minuman", sortOrder: 0 });
    }

    expect(
      createCategorySchema.safeParse({
        name: "Minuman",
        sortOrder: "2",
      }).success,
    ).toBe(false);
    expect(
      createCategorySchema.safeParse({
        name: "Minuman",
        sortOrder: -1,
      }).success,
    ).toBe(false);
    expect(updateCategorySchema.safeParse({}).success).toBe(false);
  });

  it("validates item schemas, defaults, jasa trackStock forcing, and partial updates", () => {
    const unitId = uuidv7();
    const barang = createItemSchema.safeParse({
      type: "barang",
      name: "  Kopi Hitam  ",
      sku: "   ",
      barcode: "",
      unitId,
      price: 12000,
    });
    expect(barang.success).toBe(true);
    if (barang.success) {
      expect(barang.data.name).toBe("Kopi Hitam");
      expect(barang.data.sku).toBeNull();
      expect(barang.data.barcode).toBeNull();
      expect(barang.data.trackStock).toBe(true);
      expect(barang.data.isFavorite).toBe(false);
    }

    const jasa = createItemSchema.safeParse({
      type: "jasa",
      name: "Cuci Kilat",
      unitId,
      price: 0,
      trackStock: true,
      isFavorite: true,
    });
    expect(jasa.success).toBe(true);
    if (jasa.success) {
      expect(jasa.data.trackStock).toBe(false);
      expect(jasa.data.isFavorite).toBe(true);
    }

    expect(
      createItemSchema.safeParse({
        type: "barang",
        name: "Kopi",
        unitId,
        price: "15000",
      }).success,
    ).toBe(false);
    expect(
      createItemSchema.safeParse({
        type: "barang",
        name: "Kopi",
        unitId,
        price: 15000.5,
      }).success,
    ).toBe(false);
    expect(
      createItemSchema.safeParse({
        type: "barang",
        name: "Kopi",
        unitId,
        price: 1_000_000_001,
      }).success,
    ).toBe(false);
    expect(
      createItemSchema.safeParse({
        type: "barang",
        name: "Kopi",
        unitId,
        price: 15000,
        trackStock: "true",
      }).success,
    ).toBe(false);

    const partialUpdate = updateItemSchema.safeParse({ price: 15000 });
    expect(partialUpdate.success).toBe(true);
    if (partialUpdate.success) {
      expect(partialUpdate.data).toEqual({ price: 15000 });
      expect(partialUpdate.data.name).toBeUndefined();
      expect(partialUpdate.data.sku).toBeUndefined();
    }

    expect(updateItemSchema.safeParse({}).success).toBe(false);
    expect(updateItemSchema.safeParse({ autoGenerateSku: true })).toEqual({
      success: true,
      data: { autoGenerateSku: true },
    });
    expect(
      updateItemSchema.safeParse({ autoGenerateSku: "true" }).success,
    ).toBe(false);
  });

  it("validates item imageUrl helper and schema allowlist strictly", () => {
    const unitId = uuidv7();
    const maxHttpsUrl = `https://example.com/${"a".repeat(512 - "https://example.com/".length)}`;
    const tooLongHttpsUrl = `${maxHttpsUrl}x`;

    expect(isSafeItemImageUrl("/images/menu/kopi-susu-01.webp")).toBe(true);
    expect(isSafeItemImageUrl("/images/menu/ES-TEH.PNG")).toBe(true);
    expect(isSafeItemImageUrl("/images/menu/nasi.jpg")).toBe(true);
    expect(isSafeItemImageUrl("/images/menu/bakso.jpeg")).toBe(true);
    expect(isSafeItemImageUrl("https://cdn.example.com/menu/kopi.webp")).toBe(
      true,
    );
    expect(isSafeItemImageUrl(maxHttpsUrl)).toBe(true);

    expect(isSafeItemImageUrl(null)).toBe(false);
    expect(isSafeItemImageUrl(undefined)).toBe(false);
    expect(isSafeItemImageUrl("")).toBe(false);
    expect(isSafeItemImageUrl("   ")).toBe(false);
    expect(isSafeItemImageUrl("/images/menu/../secret.jpg")).toBe(false);
    expect(isSafeItemImageUrl("/images/menu/sub/kopi.jpg")).toBe(false);
    expect(isSafeItemImageUrl("/images/menu/kopi.svg")).toBe(false);
    expect(isSafeItemImageUrl("/images/menu/kopi.jpg?v=1")).toBe(false);
    expect(isSafeItemImageUrl("/images/other/kopi.jpg")).toBe(false);
    expect(isSafeItemImageUrl("//evil.example/kopi.jpg")).toBe(false);
    expect(isSafeItemImageUrl("http://example.com/kopi.jpg")).toBe(false);
    expect(isSafeItemImageUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeItemImageUrl("data:image/png;base64,abc")).toBe(false);
    expect(isSafeItemImageUrl("https://example.com/kopi susu.jpg")).toBe(false);
    expect(isSafeItemImageUrl(tooLongHttpsUrl)).toBe(false);

    const createdWithLocal = createItemSchema.safeParse({
      type: "barang",
      name: "Kopi Foto",
      unitId,
      price: 10000,
      imageUrl: "  /images/menu/kopi-foto.webp  ",
    });
    expect(createdWithLocal.success).toBe(true);
    if (createdWithLocal.success) {
      expect(createdWithLocal.data.imageUrl).toBe(
        "/images/menu/kopi-foto.webp",
      );
    }

    const createdWithEmpty = createItemSchema.safeParse({
      type: "barang",
      name: "Kopi Kosong",
      unitId,
      price: 10000,
      imageUrl: "   ",
    });
    expect(createdWithEmpty.success).toBe(true);
    if (createdWithEmpty.success) {
      expect(createdWithEmpty.data.imageUrl).toBeNull();
    }

    expect(
      createItemSchema.safeParse({
        type: "barang",
        name: "Kopi Buruk",
        unitId,
        price: 10000,
        imageUrl: "javascript:alert(1)",
      }).success,
    ).toBe(false);

    const clearImageUpdate = updateItemSchema.safeParse({ imageUrl: "" });
    expect(clearImageUpdate.success).toBe(true);
    if (clearImageUpdate.success) {
      expect(clearImageUpdate.data).toEqual({ imageUrl: null });
    }

    expect(
      updateItemSchema.safeParse({ imageUrl: "http://insecure.test/a.jpg" })
        .success,
    ).toBe(false);
    expect(
      updateItemSchema.safeParse({ imageUrl: "/images/menu/../secret.png" })
        .success,
    ).toBe(false);
    expect(
      updateItemSchema.safeParse({ imageUrl: tooLongHttpsUrl }).success,
    ).toBe(false);
  });
});

describe("M2 Catalog service RBAC, tenant isolation, CRUD, and price history", () => {
  it("enforces owner-only mutations, cashier read-only access, and strict tenant isolation", async () => {
    const ownerA = await registerTrackedTenant("rbac-a");
    const ownerB = await registerTrackedTenant("rbac-b");
    const ctxOwnerA = toTenantContext(ownerA);
    const ctxOwnerB = toTenantContext(ownerB);

    const cashierA = await createUser(ctxOwnerA, {
      name: "Kasir A",
      email: makeTestEmail("cashier-a"),
      password: "Password123!",
      role: "cashier",
    });

    const ctxCashierA: TenantContext = {
      tenantId: ctxOwnerA.tenantId,
      userId: cashierA.id,
      role: "cashier",
    };

    const unitsA = await listUnits(ctxCashierA);
    const pcsUnitA = unitsA.find((u) => u.name === "pcs")!;
    expect(pcsUnitA).toBeDefined();

    // Cashier blocked from all mutations
    await expect(
      createUnit(ctxCashierA, {
        name: "Lusin",
        symbol: "lsn",
        allowDecimal: false,
      }),
    ).rejects.toThrowError(ForbiddenError);
    await expect(
      updateUnit(ctxCashierA, pcsUnitA.id, { symbol: "pc" }),
    ).rejects.toThrowError(ForbiddenError);
    await expect(
      createCategory(ctxCashierA, { name: "Snack" }),
    ).rejects.toThrowError(ForbiddenError);
    await expect(
      createItem(ctxCashierA, {
        type: "barang",
        name: "Permen",
        unitId: pcsUnitA.id,
        price: 1000,
      }),
    ).rejects.toThrowError(ForbiddenError);

    // Owner can create & update unit, category, and item
    const createdUnit = await createUnit(ctxOwnerA, {
      name: "Lusin",
      symbol: "lsn",
      allowDecimal: false,
    });
    expect(createdUnit.name).toBe("Lusin");

    // Duplicate unit name within same tenant throws ConflictError, but succeeds in tenant B
    await expect(
      createUnit(ctxOwnerA, {
        name: "lusin",
        symbol: "ls",
        allowDecimal: false,
      }),
    ).rejects.toThrowError(ConflictError);
    const unitB = await createUnit(ctxOwnerB, {
      name: "Lusin",
      symbol: "lsn",
      allowDecimal: false,
    });
    expect(unitB.tenantId).toBe(ctxOwnerB.tenantId);

    const updatedUnit = await updateUnit(ctxOwnerA, createdUnit.id, {
      symbol: "dzn",
    });
    expect(updatedUnit.name).toBe("Lusin");
    expect(updatedUnit.symbol).toBe("dzn");

    const catA = await createCategory(ctxOwnerA, {
      name: "Minuman",
      sortOrder: 1,
    });
    const updatedCatA = await updateCategory(ctxOwnerA, catA.id, {
      sortOrder: 5,
    });
    expect(updatedCatA.name).toBe("Minuman");
    expect(updatedCatA.sortOrder).toBe(5);

    // Cross-tenant access blocked
    await expect(
      updateUnit(ctxOwnerB, createdUnit.id, { symbol: "x" }),
    ).rejects.toThrowError(NotFoundError);
    await expect(
      updateCategory(ctxOwnerB, catA.id, { name: "Hack" }),
    ).rejects.toThrowError(NotFoundError);
    await expect(
      createItem(ctxOwnerB, {
        type: "barang",
        name: "Cross Tenant Item",
        unitId: createdUnit.id,
        price: 5000,
      }),
    ).rejects.toThrowError(ValidationError);

    const itemA = await createItem(ctxOwnerA, {
      type: "barang",
      name: "Es Teh Manis",
      categoryId: catA.id,
      unitId: pcsUnitA.id,
      sku: "TEH-01",
      barcode: "8990001",
      price: 5000,
      isFavorite: true,
    });

    // Cashier can read items & item detail within own tenant
    const cashierItems = await listItems(ctxCashierA);
    expect(cashierItems.some((i) => i.id === itemA.id)).toBe(true);
    const cashierDetail = await getItemDetail(ctxCashierA, itemA.id);
    expect(cashierDetail.name).toBe("Es Teh Manis");

    // Tenant B cannot see or mutate Tenant A's item
    expect(await listItems(ctxOwnerB)).toHaveLength(0);
    await expect(getItemDetail(ctxOwnerB, itemA.id)).rejects.toThrowError(
      NotFoundError,
    );
    await expect(
      updateItem(ctxOwnerB, itemA.id, { price: 9999 }),
    ).rejects.toThrowError(NotFoundError);

    // Verify audit logs recorded for units, categories, items
    const logs = await db
      .select({ action: auditLogs.action, entityType: auditLogs.entityType })
      .from(auditLogs)
      .where(eq(auditLogs.tenantId, ctxOwnerA.tenantId));
    expect(logs.map((l) => `${l.entityType}:${l.action}`)).toEqual(
      expect.arrayContaining([
        "unit:unit_created",
        "unit:unit_updated",
        "category:category_created",
        "category:category_updated",
        "item:item_created",
      ]),
    );
  });

  it("handles item creation, price history, partial update preservation, filtering, and stock totals", async () => {
    const owner = await registerTrackedTenant("items-crud");
    const ctx = toTenantContext(owner);

    const tenantUnits = await listUnits(ctx);
    const pcsUnit = tenantUnits.find((u) => u.name === "pcs")!;
    const catMinuman = await createCategory(ctx, {
      name: "Minuman",
      sortOrder: 1,
    });
    const catJasa = await createCategory(ctx, {
      name: "Layanan",
      sortOrder: 2,
    });

    const kopi = await createItem(ctx, {
      type: "barang",
      name: "Kopi Tubruk 50%",
      categoryId: catMinuman.id,
      unitId: pcsUnit.id,
      sku: "KOP-100",
      barcode: "111222333",
      imageUrl: "/images/menu/kopi-tubruk.webp",
      price: 12000,
      isFavorite: false,
    });
    expect(kopi.trackStock).toBe(true);
    expect(kopi.imageUrl).toBe("/images/menu/kopi-tubruk.webp");

    // Jasa forces trackStock = false even if true passed
    const jasa = await createItem(ctx, {
      type: "jasa",
      name: "Antar Pesanan",
      categoryId: catJasa.id,
      unitId: pcsUnit.id,
      sku: "JAS-100",
      price: 10000,
      trackStock: true,
      isFavorite: true,
    });
    expect(jasa.trackStock).toBe(false);
    expect(jasa.imageUrl).toBeNull();

    // Duplicate SKU/barcode rejected with ConflictError
    await expect(
      createItem(ctx, {
        type: "barang",
        name: "Duplikat SKU",
        unitId: pcsUnit.id,
        sku: "kop-100",
        price: 5000,
      }),
    ).rejects.toThrowError(ConflictError);
    await expect(
      createItem(ctx, {
        type: "barang",
        name: "Duplikat Barcode",
        unitId: pcsUnit.id,
        barcode: "111222333",
        price: 5000,
      }),
    ).rejects.toThrowError(ConflictError);

    // Insert stock level for kopi and verify aggregate works cleanly under ONLY_FULL_GROUP_BY
    const tenantOutletRows = await db
      .select({ id: outlets.id })
      .from(outlets)
      .where(eq(outlets.tenantId, ctx.tenantId))
      .limit(1);
    await db.insert(stockLevels).values({
      id: uuidv7(),
      tenantId: ctx.tenantId,
      outletId: tenantOutletRows[0]!.id,
      itemId: kopi.id,
      quantity: "15.000",
    });

    // Update only price -> omitted fields remain untouched, priceHistory records change
    const kopiUpdatedPrice = await updateItem(ctx, kopi.id, { price: 15000 });
    expect(kopiUpdatedPrice.name).toBe("Kopi Tubruk 50%");
    expect(kopiUpdatedPrice.sku).toBe("KOP-100");
    expect(kopiUpdatedPrice.barcode).toBe("111222333");
    expect(kopiUpdatedPrice.categoryId).toBe(catMinuman.id);
    expect(kopiUpdatedPrice.trackStock).toBe(true);
    expect(kopiUpdatedPrice.isActive).toBe(true);
    expect(kopiUpdatedPrice.price).toBe(15000);
    expect(kopiUpdatedPrice.imageUrl).toBe("/images/menu/kopi-tubruk.webp");
    expect(kopiUpdatedPrice.stockTotal).toBe(15);

    // Detail returns imageUrl + priceHistory newest-first with changedByName
    const detail = await getItemDetail(ctx, kopi.id);
    expect(detail.imageUrl).toBe("/images/menu/kopi-tubruk.webp");
    expect(detail.priceHistory).toHaveLength(2);
    expect(detail.priceHistory[0]!.oldPrice).toBe(12000);
    expect(detail.priceHistory[0]!.newPrice).toBe(15000);
    expect(detail.priceHistory[0]!.changedByName).toBe("Pemilik items-crud");
    expect(detail.priceHistory[1]!.oldPrice).toBe(12000);
    expect(detail.priceHistory[1]!.newPrice).toBe(12000);

    // Deactivate jasa -> excluded by default, shown with includeInactive: true
    await updateItem(ctx, jasa.id, { isActive: false });
    const activeList = await listItems(ctx);
    expect(activeList.map((i) => i.id)).toEqual([kopi.id]);

    const allList = await listItems(ctx, { includeInactive: true });
    // Ordering: isFavorite DESC (jasa is favorite=true), then name ASC
    expect(allList.map((i) => i.id)).toEqual([jasa.id, kopi.id]);

    // Search with % literal, SKU, barcode, and category filter
    const percentSearch = await listItems(ctx, { search: "50%" });
    expect(percentSearch.map((i) => i.id)).toEqual([kopi.id]);
    expect(
      (await listItems(ctx, { search: "KOP-100" })).map((i) => i.id),
    ).toEqual([kopi.id]);
    expect(
      (await listItems(ctx, { search: "111222333" })).map((i) => i.id),
    ).toEqual([kopi.id]);
    expect(
      (await listItems(ctx, { categoryId: catMinuman.id })).map((i) => i.id),
    ).toEqual([kopi.id]);
    expect(
      (
        await listItems(ctx, { favoriteOnly: true, includeInactive: true })
      ).map((i) => i.id),
    ).toEqual([jasa.id]);

    // Switching barang -> jasa forces trackStock=false and clearing categoryId/sku/imageUrl sets null without touching price
    const switchedToJasa = await updateItem(ctx, kopi.id, {
      type: "jasa",
      categoryId: null,
      sku: null,
      imageUrl: null,
    });
    expect(switchedToJasa.type).toBe("jasa");
    expect(switchedToJasa.trackStock).toBe(false);
    expect(switchedToJasa.categoryId).toBeNull();
    expect(switchedToJasa.sku).toBeNull();
    expect(switchedToJasa.imageUrl).toBeNull();
    expect(switchedToJasa.price).toBe(15000);
    expect(switchedToJasa.barcode).toBe("111222333");

    // Direct service defense-in-depth rejects unsafe imageUrl
    await expect(
      updateItem(ctx, kopi.id, { imageUrl: "javascript:alert(1)" }),
    ).rejects.toThrowError(ValidationError);

    // Analytics & audit logs
    const itemAnalytics = await db
      .select({ properties: analyticsEvents.properties })
      .from(analyticsEvents)
      .where(
        and(
          eq(analyticsEvents.tenantId, ctx.tenantId),
          eq(analyticsEvents.eventName, "item_created"),
        ),
      );
    expect(itemAnalytics).toHaveLength(2);

    const itemAudits = await db
      .select({ action: auditLogs.action })
      .from(auditLogs)
      .where(eq(auditLogs.tenantId, ctx.tenantId))
      .orderBy(desc(auditLogs.createdAt));
    expect(itemAudits.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        "item_created",
        "item_price_changed",
        "item_deactivated",
      ]),
    );
  });

  it("generates atomic category-based SKUs for createItem without collisions", async () => {
    const ownerA = await registerTrackedTenant("auto-sku-a");
    const ownerB = await registerTrackedTenant("auto-sku-b");
    const ctxA = toTenantContext(ownerA);
    const ctxB = toTenantContext(ownerB);

    const pcsA = (await listUnits(ctxA)).find((u) => u.name === "pcs")!;
    const pcsB = (await listUnits(ctxB)).find((u) => u.name === "pcs")!;
    const catMakananA = await createCategory(ctxA, { name: "Makanan" });
    const catMinumanA = await createCategory(ctxA, { name: "Minuman" });
    const catMakananB = await createCategory(ctxB, { name: "Makanan" });

    // First auto-generated SKU uses category prefix and records resolved SKU in audit log
    const firstFood = await createItem(ctxA, {
      type: "barang",
      name: "Nasi Uduk",
      categoryId: catMakananA.id,
      unitId: pcsA.id,
      price: 15000,
    });
    expect(firstFood.sku).toBe("MKN-001");

    const auditRows = await db
      .select({ afterValue: auditLogs.afterValue })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, ctxA.tenantId),
          eq(auditLogs.entityId, firstFood.id),
          eq(auditLogs.action, "item_created"),
        ),
      )
      .limit(1);
    expect((auditRows[0]?.afterValue as { sku?: string } | null)?.sku).toBe(
      "MKN-001",
    );

    // Lowercase manual SKU creates a gap that subsequent auto-SKUs advance past
    const manualGap = await createItem(ctxA, {
      type: "barang",
      name: "Soto Ayam",
      categoryId: catMakananA.id,
      unitId: pcsA.id,
      sku: "mkn-005",
      price: 18000,
    });
    expect(manualGap.sku).toBe("mkn-005");

    const nullSkuFood = await createItem(ctxA, {
      type: "barang",
      name: "Bakso",
      categoryId: catMakananA.id,
      unitId: pcsA.id,
      sku: null,
      price: 20000,
    });
    expect(nullSkuFood.sku).toBe("MKN-006");

    const blankSkuFood = await createItem(ctxA, {
      type: "barang",
      name: "Mie Ayam",
      categoryId: catMakananA.id,
      unitId: pcsA.id,
      sku: "   ",
      price: 16000,
    });
    expect(blankSkuFood.sku).toBe("MKN-007");

    // No category falls back to DEFAULT_SKU_PREFIX
    const uncategorized = await createItem(ctxA, {
      type: "barang",
      name: "Plastik",
      categoryId: null,
      unitId: pcsA.id,
      price: 1000,
    });
    expect(uncategorized.sku).toBe(`${DEFAULT_SKU_PREFIX}-001`);

    // Tenant isolation: another tenant starts at 001 for the same prefix
    const tenantBFood = await createItem(ctxB, {
      type: "barang",
      name: "Gado Gado",
      categoryId: catMakananB.id,
      unitId: pcsB.id,
      price: 14000,
    });
    expect(tenantBFood.sku).toBe("MKN-001");

    // Concurrent creates inside the same tenant produce distinct sequential SKUs
    const concurrentDrinks = await Promise.all(
      ["Teh", "Kopi", "Jeruk", "Susu", "Matcha"].map((name) =>
        createItem(ctxA, {
          type: "barang",
          name,
          categoryId: catMinumanA.id,
          unitId: pcsA.id,
          price: 10000,
        }),
      ),
    );
    expect(concurrentDrinks.map((item) => item.sku).sort()).toEqual([
      "MNM-001",
      "MNM-002",
      "MNM-003",
      "MNM-004",
      "MNM-005",
    ]);

    // Concurrent duplicate manual SKU allows exactly one winner
    const duplicateResults = await Promise.allSettled([
      createItem(ctxA, {
        type: "barang",
        name: "Duplikat 1",
        unitId: pcsA.id,
        sku: "DUP-999",
        price: 5000,
      }),
      createItem(ctxA, {
        type: "barang",
        name: "Duplikat 2",
        unitId: pcsA.id,
        sku: "dup-999",
        price: 5000,
      }),
    ]);
    const fulfilledCount = duplicateResults.filter(
      (result) => result.status === "fulfilled",
    ).length;
    const rejectedErrors = duplicateResults
      .filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      )
      .map((result) => result.reason);
    expect(fulfilledCount).toBe(1);
    expect(rejectedErrors).toHaveLength(1);
    expect(rejectedErrors[0]).toBeInstanceOf(ConflictError);
  });

  it("atomically regenerates category-based SKUs on updateItem and logs audit changes", async () => {
    const owner = await registerTrackedTenant("auto-sku-update");
    const otherOwner = await registerTrackedTenant("auto-sku-update-other");
    const ctx = toTenantContext(owner);
    const otherCtx = toTenantContext(otherOwner);

    const pcs = (await listUnits(ctx)).find((u) => u.name === "pcs")!;
    const catMakanan = await createCategory(ctx, { name: "Makanan" });
    const catMinuman = await createCategory(ctx, { name: "Minuman" });
    const catSnack = await createCategory(ctx, { name: "Snack" });
    const otherCat = await createCategory(otherCtx, { name: "Rahasia" });

    const foodOne = await createItem(ctx, {
      type: "barang",
      name: "Nasi Rames",
      categoryId: catMakanan.id,
      unitId: pcs.id,
      price: 15000,
    });
    const foodTwo = await createItem(ctx, {
      type: "barang",
      name: "Rawon",
      categoryId: catMakanan.id,
      unitId: pcs.id,
      price: 25000,
    });
    expect(foodOne.sku).toBe("MKN-001");
    expect(foodTwo.sku).toBe("MKN-002");

    // Clearing sku explicitly still stores null
    const clearedFood = await updateItem(ctx, foodOne.id, { sku: null });
    expect(clearedFood.sku).toBeNull();

    // Regenerating on an item with null SKU uses its active category prefix
    const regeneratedFood = await updateItem(ctx, foodOne.id, {
      autoGenerateSku: true,
    });
    expect(regeneratedFood.sku).toBe("MKN-003");
    expect(regeneratedFood.categoryId).toBe(catMakanan.id);

    // Changing category with autoGenerateSku atomically switches prefix and logs audit
    const switchedToDrink = await updateItem(ctx, foodOne.id, {
      categoryId: catMinuman.id,
      autoGenerateSku: true,
    });
    expect(switchedToDrink.categoryId).toBe(catMinuman.id);
    expect(switchedToDrink.sku).toBe("MNM-001");

    const switchAudits = await db
      .select({
        beforeValue: auditLogs.beforeValue,
        afterValue: auditLogs.afterValue,
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, ctx.tenantId),
          eq(auditLogs.entityId, foodOne.id),
          eq(auditLogs.action, "item_updated"),
        ),
      );
    const categorySwitchAudit = switchAudits.find(
      (row) =>
        (row.afterValue as { sku?: string | null } | null)?.sku === "MNM-001",
    );
    expect(categorySwitchAudit).toBeDefined();
    expect(
      (categorySwitchAudit?.beforeValue as { sku?: string | null } | null)?.sku,
    ).toBe("MKN-003");
    expect(
      (categorySwitchAudit?.afterValue as { sku?: string | null } | null)?.sku,
    ).toBe("MNM-001");

    // Uncategorized item with null SKU falls back to DEFAULT_SKU_PREFIX
    const uncat = await createItem(ctx, {
      type: "barang",
      name: "Kantong Kresek",
      categoryId: null,
      unitId: pcs.id,
      price: 500,
    });
    expect(uncat.sku).toBe(`${DEFAULT_SKU_PREFIX}-001`);
    await updateItem(ctx, uncat.id, { sku: null });
    const regenUncat = await updateItem(ctx, uncat.id, {
      autoGenerateSku: true,
    });
    expect(regenUncat.sku).toBe(`${DEFAULT_SKU_PREFIX}-001`);

    // Cross-tenant category rejected before mutating SKU
    await expect(
      updateItem(ctx, foodTwo.id, {
        categoryId: otherCat.id,
        autoGenerateSku: true,
      }),
    ).rejects.toThrowError(ValidationError);

    // Concurrent updates with autoGenerateSku serialize cleanly under tenant lock
    const snackPrefix = deriveCategorySkuPrefix(catSnack.name);
    const concurrentUpdates = await Promise.all([
      updateItem(ctx, foodOne.id, {
        categoryId: catSnack.id,
        autoGenerateSku: true,
      }),
      updateItem(ctx, foodTwo.id, {
        categoryId: catSnack.id,
        autoGenerateSku: true,
      }),
    ]);
    expect(concurrentUpdates.map((item) => item.sku).sort()).toEqual([
      `${snackPrefix}-001`,
      `${snackPrefix}-002`,
    ]);
  });

  it("serializes concurrent manual SKU and barcode updates across different items", async () => {
    const owner = await registerTrackedTenant("manual-code-lock");
    const ctx = toTenantContext(owner);
    const pcs = (await listUnits(ctx)).find((u) => u.name === "pcs")!;

    const itemOne = await createItem(ctx, {
      type: "barang",
      name: "Barang Kunci 1",
      unitId: pcs.id,
      price: 10000,
    });
    const itemTwo = await createItem(ctx, {
      type: "barang",
      name: "Barang Kunci 2",
      unitId: pcs.id,
      price: 12000,
    });

    const barcodeResults = await Promise.allSettled([
      updateItem(ctx, itemOne.id, { barcode: "8991234567890" }),
      updateItem(ctx, itemTwo.id, { barcode: "8991234567890" }),
    ]);
    const barcodeFulfilled = barcodeResults.filter(
      (result) => result.status === "fulfilled",
    );
    const barcodeRejected = barcodeResults
      .filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      )
      .map((result) => result.reason);
    expect(barcodeFulfilled).toHaveLength(1);
    expect(barcodeRejected).toHaveLength(1);
    expect(barcodeRejected[0]).toBeInstanceOf(ConflictError);

    const skuResults = await Promise.allSettled([
      updateItem(ctx, itemOne.id, { sku: "LOCK-999" }),
      updateItem(ctx, itemTwo.id, { sku: "lock-999" }),
    ]);
    const skuFulfilled = skuResults.filter(
      (result) => result.status === "fulfilled",
    );
    const skuRejected = skuResults
      .filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      )
      .map((result) => result.reason);
    expect(skuFulfilled).toHaveLength(1);
    expect(skuRejected).toHaveLength(1);
    expect(skuRejected[0]).toBeInstanceOf(ConflictError);
  });
});

describe("SKU generator helper", () => {
  it("derives normalized 3-char category prefixes", () => {
    expect(deriveCategorySkuPrefix(null)).toBe(DEFAULT_SKU_PREFIX);
    expect(deriveCategorySkuPrefix(undefined)).toBe(DEFAULT_SKU_PREFIX);
    expect(deriveCategorySkuPrefix("")).toBe(DEFAULT_SKU_PREFIX);
    expect(deriveCategorySkuPrefix("   --- !@#  ")).toBe(DEFAULT_SKU_PREFIX);

    expect(deriveCategorySkuPrefix("Bahan Pokok Dapur")).toBe("BPD");
    expect(deriveCategorySkuPrefix("Alat Tulis Kantor & Sekolah")).toBe("ATK");

    expect(deriveCategorySkuPrefix("Makanan Berat")).toBe("MBR");
    expect(deriveCategorySkuPrefix("Makanan Ringan")).toBe("MRN");
    expect(deriveCategorySkuPrefix("Kopi Susu")).toBe("KSS");
    expect(deriveCategorySkuPrefix("Roti Bakar")).toBe("RBK");
    expect(deriveCategorySkuPrefix("Café Susu")).toBe("CSS");
    expect(deriveCategorySkuPrefix("Kopi EA")).toBe("KEA");
    expect(deriveCategorySkuPrefix("Es A")).toBe("EAS");
    expect(deriveCategorySkuPrefix("A B")).toBe("ABX");

    expect(deriveCategorySkuPrefix("ATK")).toBe("ATK");
    expect(deriveCategorySkuPrefix("Teh")).toBe("TEH");
    expect(deriveCategorySkuPrefix("Es")).toBe("ESX");
    expect(deriveCategorySkuPrefix("A")).toBe("AXX");

    expect(deriveCategorySkuPrefix("Makanan")).toBe("MKN");
    expect(deriveCategorySkuPrefix("Minuman")).toBe("MNM");
    expect(deriveCategorySkuPrefix("Cemilan")).toBe("CML");
    expect(deriveCategorySkuPrefix("Sembako")).toBe("SMB");
    expect(deriveCategorySkuPrefix("Elektronik")).toBe("ELK");

    expect(deriveCategorySkuPrefix("Kopi")).toBe("KOP");
    expect(deriveCategorySkuPrefix("Jasa")).toBe("JAS");
    expect(deriveCategorySkuPrefix("Roti")).toBe("ROT");
    expect(deriveCategorySkuPrefix("Susu")).toBe("SUS");
  });

  it("formats, parses, and computes next sequential SKUs", () => {
    expect(formatSequentialSku("MKN", 1)).toBe("MKN-001");
    expect(formatSequentialSku("MKN", 42)).toBe("MKN-042");
    expect(formatSequentialSku("MKN", 1000)).toBe("MKN-1000");
    expect(formatSequentialSku("MKN", 5, 4)).toBe("MKN-0005");

    expect(extractSkuSequence("MKN-001", "MKN")).toBe(1);
    expect(extractSkuSequence("mkn-007", "MKN")).toBe(7);
    expect(extractSkuSequence("MKN-000", "MKN")).toBe(0);
    expect(extractSkuSequence(" MKN-1234 ", "MKN")).toBe(1234);
    expect(extractSkuSequence("MNM-001", "MKN")).toBeNull();
    expect(extractSkuSequence("MKN-ABC", "MKN")).toBeNull();
    expect(extractSkuSequence("MKN-1-2", "MKN")).toBeNull();
    expect(extractSkuSequence("MKN-", "MKN")).toBeNull();
    expect(extractSkuSequence("MKN-99999999999999999999", "MKN")).toBeNull();
    expect(extractSkuSequence("", "MKN")).toBeNull();
    expect(extractSkuSequence(null, "MKN")).toBeNull();
    expect(extractSkuSequence("MKN-001", "")).toBeNull();

    expect(getNextSkuSequenceFromList([], "MKN")).toBe(1);
    expect(getNextSkuSequenceFromList(["MKN-000"], "MKN")).toBe(1);
    expect(
      getNextSkuSequenceFromList(
        ["MKN-001", "mkn-005", "MNM-099", "MKN-003", "MKN-BAD", null],
        "MKN",
      ),
    ).toBe(6);
  });
});

describe("M2 API Route Handlers", () => {
  it("enforces auth, RBAC, same-origin CSRF, and validation responses", async () => {
    const owner = await registerTrackedTenant("routes");
    const ownerCtx = toTenantContext(owner);
    const cashier = await createUser(ownerCtx, {
      name: "Kasir Route",
      email: makeTestEmail("route-cashier"),
      password: "Password123!",
      role: "cashier",
    });
    const cashierCtx: TenantContext = {
      tenantId: ownerCtx.tenantId,
      userId: cashier.id,
      role: "cashier",
    };

    const ownerToken = await createSignedSessionForUser(ownerCtx);
    const cashierToken = await createSignedSessionForUser(cashierCtx);

    try {
      // Unauthenticated GET -> 401
      cookieState.sessionToken = undefined;
      const unauthRes = await getUnitsRoute();
      expect(unauthRes.status).toBe(401);
      expect(
        (
          await getNextSkuRoute(
            makeSameOriginRequest(
              "http://localhost:3000/api/items/next-sku",
              "GET",
            ),
          )
        ).status,
      ).toBe(401);

      // Cross-origin mutation -> 403
      cookieState.sessionToken = ownerToken;
      const crossOriginReq = new NextRequest(
        "http://localhost:3000/api/units",
        {
          method: "POST",
          headers: {
            host: "localhost:3000",
            origin: "https://evil.example",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            name: "Dus",
            symbol: "dus",
            allowDecimal: false,
          }),
        },
      );
      expect((await postUnitsRoute(crossOriginReq)).status).toBe(403);

      // Cashier GET succeeds (200) while POST/PATCH returns 403
      cookieState.sessionToken = cashierToken;
      expect((await getUnitsRoute()).status).toBe(200);
      expect((await getCategoriesRoute()).status).toBe(200);
      expect(
        (
          await getItemsRoute(
            makeSameOriginRequest("http://localhost:3000/api/items", "GET"),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await getNextSkuRoute(
            makeSameOriginRequest(
              "http://localhost:3000/api/items/next-sku",
              "GET",
            ),
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await postUnitsRoute(
            makeSameOriginRequest("http://localhost:3000/api/units", "POST", {
              name: "Box",
              symbol: "box",
              allowDecimal: false,
            }),
          )
        ).status,
      ).toBe(403);

      // Owner CRUD flow across all route handlers
      cookieState.sessionToken = ownerToken;
      const createUnitRes = await postUnitsRoute(
        makeSameOriginRequest("http://localhost:3000/api/units", "POST", {
          name: "Box",
          symbol: "box",
          allowDecimal: false,
        }),
      );
      expect(createUnitRes.status).toBe(201);
      const { unit } = (await createUnitRes.json()) as {
        unit: { id: string; symbol: string };
      };

      const patchUnitRes = await patchUnitRoute(
        makeSameOriginRequest(
          `http://localhost:3000/api/units/${unit.id}`,
          "PATCH",
          { symbol: "bx" },
        ),
        { params: Promise.resolve({ id: unit.id }) },
      );
      expect(patchUnitRes.status).toBe(200);
      expect((await patchUnitRes.json()).unit.symbol).toBe("bx");

      const createCatRes = await postCategoriesRoute(
        makeSameOriginRequest("http://localhost:3000/api/categories", "POST", {
          name: "Makanan",
        }),
      );
      expect(createCatRes.status).toBe(201);
      const { category } = (await createCatRes.json()) as {
        category: { id: string; sortOrder: number };
      };

      const patchCatRes = await patchCategoryRoute(
        makeSameOriginRequest(
          `http://localhost:3000/api/categories/${category.id}`,
          "PATCH",
          { sortOrder: 3 },
        ),
        { params: Promise.resolve({ id: category.id }) },
      );
      expect(patchCatRes.status).toBe(200);
      expect((await patchCatRes.json()).category.sortOrder).toBe(3);

      const createItemRes = await postItemsRoute(
        makeSameOriginRequest("http://localhost:3000/api/items", "POST", {
          type: "barang",
          name: "Nasi Goreng",
          categoryId: category.id,
          unitId: unit.id,
          imageUrl: "https://cdn.example.com/nasi-goreng.jpg",
          price: 22000,
        }),
      );
      expect(createItemRes.status).toBe(201);
      const { item } = (await createItemRes.json()) as {
        item: {
          id: string;
          sku: string | null;
          price: number;
          imageUrl: string | null;
        };
      };
      expect(item.sku).toBe("MKN-001");
      expect(item.imageUrl).toBe("https://cdn.example.com/nasi-goreng.jpg");

      // Explicit null sku under the same category advances the auto-SKU sequence
      const createSecondItemRes = await postItemsRoute(
        makeSameOriginRequest("http://localhost:3000/api/items", "POST", {
          type: "barang",
          name: "Nasi Goreng Spesial",
          categoryId: category.id,
          unitId: unit.id,
          sku: null,
          price: 28000,
        }),
      );
      expect(createSecondItemRes.status).toBe(201);
      const secondItemBody = (await createSecondItemRes.json()) as {
        item: { id: string; sku: string | null };
      };
      expect(secondItemBody.item.sku).toBe("MKN-002");

      // Preview next auto-generated SKU reflects existing items without mutating state
      const nextCategorySkuRes = await getNextSkuRoute(
        makeSameOriginRequest(
          `http://localhost:3000/api/items/next-sku?categoryId=${encodeURIComponent(category.id)}`,
          "GET",
        ),
      );
      expect(nextCategorySkuRes.status).toBe(200);
      expect(nextCategorySkuRes.headers.get("cache-control")).toBe("no-store");
      expect(await nextCategorySkuRes.json()).toEqual({
        sku: "MKN-003",
        prefix: "MKN",
      });

      const nextDefaultSkuRes = await getNextSkuRoute(
        makeSameOriginRequest(
          "http://localhost:3000/api/items/next-sku",
          "GET",
        ),
      );
      expect(nextDefaultSkuRes.status).toBe(200);
      expect(nextDefaultSkuRes.headers.get("cache-control")).toBe("no-store");
      expect(await nextDefaultSkuRes.json()).toEqual({
        sku: "ITM-001",
        prefix: "ITM",
      });

      expect(
        (
          await getNextSkuRoute(
            makeSameOriginRequest(
              "http://localhost:3000/api/items/next-sku?categoryId=invalid-uuid",
              "GET",
            ),
          )
        ).status,
      ).toBe(400);

      // Whitespace di sekitar UUID categoryId tetap di-trim bersih dan mengembalikan 200.
      const trimmedCategorySkuRes = await getNextSkuRoute(
        makeSameOriginRequest(
          `http://localhost:3000/api/items/next-sku?categoryId=%20${encodeURIComponent(category.id)}%20`,
          "GET",
        ),
      );
      expect(trimmedCategorySkuRes.status).toBe(200);
      expect(await trimmedCategorySkuRes.json()).toEqual({
        sku: "MKN-003",
        prefix: "MKN",
      });

      expect(
        (
          await getNextSkuRoute(
            makeSameOriginRequest(
              `http://localhost:3000/api/items/next-sku?categoryId=${encodeURIComponent(uuidv7())}`,
              "GET",
            ),
          )
        ).status,
      ).toBe(400);

      const patchItemRes = await patchItemByIdRoute(
        makeSameOriginRequest(
          `http://localhost:3000/api/items/${item.id}`,
          "PATCH",
          { price: 25000 },
        ),
        { params: Promise.resolve({ id: item.id }) },
      );
      expect(patchItemRes.status).toBe(200);

      // PATCH with categoryId + autoGenerateSku atomically generates new category SKU
      const createMinumanCatRes = await postCategoriesRoute(
        makeSameOriginRequest("http://localhost:3000/api/categories", "POST", {
          name: "Minuman",
        }),
      );
      expect(createMinumanCatRes.status).toBe(201);
      const { category: minumanCategory } =
        (await createMinumanCatRes.json()) as {
          category: { id: string };
        };

      const patchAutoSkuRes = await patchItemByIdRoute(
        makeSameOriginRequest(
          `http://localhost:3000/api/items/${item.id}`,
          "PATCH",
          { categoryId: minumanCategory.id, autoGenerateSku: true },
        ),
        { params: Promise.resolve({ id: item.id }) },
      );
      expect(patchAutoSkuRes.status).toBe(200);
      const patchAutoSkuBody = (await patchAutoSkuRes.json()) as {
        item: { sku: string | null; categoryId: string | null };
      };
      expect(patchAutoSkuBody.item.categoryId).toBe(minumanCategory.id);
      expect(patchAutoSkuBody.item.sku).toBe("MNM-001");

      expect(
        (
          await patchItemByIdRoute(
            makeSameOriginRequest(
              `http://localhost:3000/api/items/${item.id}`,
              "PATCH",
              { autoGenerateSku: "true" },
            ),
            { params: Promise.resolve({ id: item.id }) },
          )
        ).status,
      ).toBe(400);

      const detailRes = await getItemByIdRoute(
        makeSameOriginRequest(
          `http://localhost:3000/api/items/${item.id}`,
          "GET",
        ),
        { params: Promise.resolve({ id: item.id }) },
      );
      expect(detailRes.status).toBe(200);
      const detailBody = (await detailRes.json()) as {
        item: { price: number; imageUrl: string | null; priceHistory: unknown[] };
      };
      expect(detailBody.item.price).toBe(25000);
      expect(detailBody.item.imageUrl).toBe(
        "https://cdn.example.com/nasi-goreng.jpg",
      );
      expect(detailBody.item.priceHistory).toHaveLength(2);

      // Invalid imageUrl rejected with 400
      expect(
        (
          await patchItemByIdRoute(
            makeSameOriginRequest(
              `http://localhost:3000/api/items/${item.id}`,
              "PATCH",
              { imageUrl: "javascript:alert(1)" },
            ),
            { params: Promise.resolve({ id: item.id }) },
          )
        ).status,
      ).toBe(400);

      // Invalid UUID & invalid query param -> 400
      expect(
        (
          await getItemByIdRoute(
            makeSameOriginRequest(
              "http://localhost:3000/api/items/not-a-uuid",
              "GET",
            ),
            { params: Promise.resolve({ id: "not-a-uuid" }) },
          )
        ).status,
      ).toBe(400);
      expect(
        (
          await getItemsRoute(
            makeSameOriginRequest(
              "http://localhost:3000/api/items?includeInactive=maybe",
              "GET",
            ),
          )
        ).status,
      ).toBe(400);
      expect(
        (
          await getItemsRoute(
            makeSameOriginRequest(
              `http://localhost:3000/api/items?search=${"a".repeat(120)}`,
              "GET",
            ),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await getItemsRoute(
            makeSameOriginRequest(
              `http://localhost:3000/api/items?search=${"a".repeat(121)}`,
              "GET",
            ),
          )
        ).status,
      ).toBe(400);
    } finally {
      cookieState.sessionToken = undefined;
    }
  });
});

