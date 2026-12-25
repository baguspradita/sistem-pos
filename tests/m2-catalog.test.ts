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
  buildCatalogCsvTemplate,
  parseCsvRows,
  sanitizeCsvCell,
} from "@/lib/csv/catalog-csv";
import {
  createCategorySchema,
  createItemSchema,
  createUnitSchema,
  importItemsCsvSchema,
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
  CsvImportValidationError,
  getItemDetail,
  importItemsFromCsv,
  listCategories,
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
import {
  GET as getItemByIdRoute,
  PATCH as patchItemByIdRoute,
} from "@/app/api/items/[id]/route";
import {
  GET as getImportTemplateRoute,
  POST as postImportItemsRoute,
} from "@/app/api/items/import/route";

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
    expect(
      importItemsCsvSchema.safeParse({ csvText: "   ", dryRun: true }).success,
    ).toBe(false);
    expect(
      importItemsCsvSchema.safeParse({ csvText: "a,b", dryRun: "false" })
        .success,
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

describe("M2 CSV helper", () => {
  it("parses BOM, CRLF/LF, quoted fields, and escaped quotes cleanly", () => {
    const csv =
      '\uFEFFnama,tipe,catatan\r\n"Kopi, Susu",barang,"Rasa ""Spesial""\nDingin"\r\nTeh,barang,Biasa\r\n';
    expect(parseCsvRows(csv)).toEqual([
      ["nama", "tipe", "catatan"],
      ["Kopi, Susu", "barang", 'Rasa "Spesial"\nDingin'],
      ["Teh", "barang", "Biasa"],
    ]);

    expect(() => parseCsvRows('nama\n"unclosed')).toThrowError(ValidationError);
  });

  it("sanitizes formula injection prefixes and quotes special CSV characters", () => {
    expect(sanitizeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(sanitizeCsvCell("+62812345")).toBe("'+62812345");
    expect(sanitizeCsvCell("-100")).toBe("'-100");
    expect(sanitizeCsvCell("@cmd")).toBe("'@cmd");
    expect(sanitizeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(sanitizeCsvCell("  =1+1")).toBe("'  =1+1");
    expect(sanitizeCsvCell('Kopi "A", Enak')).toBe('"Kopi ""A"", Enak"');
    expect(sanitizeCsvCell('=HYPERLINK("a","b")')).toBe(
      '"\'=HYPERLINK(""a"",""b"")"',
    );
  });

  it("builds Indonesian CSV template with expected header and 2 example rows", () => {
    const template = buildCatalogCsvTemplate();
    const parsed = parseCsvRows(template);
    expect(parsed).toHaveLength(3);
    expect(parsed[0]).toEqual([
      "nama",
      "tipe",
      "satuan",
      "kategori",
      "sku",
      "barcode",
      "harga_jual",
      "lacak_stok",
      "favorit",
    ]);
  });
});

describe("M2 Catalog service RBAC, tenant isolation, CRUD, price history, and CSV importer", () => {
  it("enforces owner/manager-only mutations, cashier read-only access, and strict tenant isolation", async () => {
    const ownerA = await registerTrackedTenant("rbac-a");
    const ownerB = await registerTrackedTenant("rbac-b");
    const ctxOwnerA = toTenantContext(ownerA);
    const ctxOwnerB = toTenantContext(ownerB);

    const managerA = await createUser(ctxOwnerA, {
      name: "Manajer A",
      email: makeTestEmail("manager-a"),
      password: "Password123!",
      role: "manager",
    });
    const cashierA = await createUser(ctxOwnerA, {
      name: "Kasir A",
      email: makeTestEmail("cashier-a"),
      password: "Password123!",
      role: "cashier",
    });

    const ctxManagerA: TenantContext = {
      tenantId: ctxOwnerA.tenantId,
      userId: managerA.id,
      role: "manager",
    };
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
    await expect(
      importItemsFromCsv(ctxCashierA, {
        csvText: buildCatalogCsvTemplate(),
        dryRun: true,
      }),
    ).rejects.toThrowError(ForbiddenError);

    // Manager can create & update unit, category, and item
    const createdUnit = await createUnit(ctxManagerA, {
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

    const catA = await createCategory(ctxManagerA, {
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

    const itemA = await createItem(ctxManagerA, {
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

  it("supports CSV dryRun, atomic validation rollback, auto-created categories, and batch import", async () => {
    const owner = await registerTrackedTenant("csv-import");
    const ctx = toTenantContext(owner);

    const templateCsv = buildCatalogCsvTemplate();

    // dryRun previews without writing
    const dryResult = await importItemsFromCsv(ctx, {
      csvText: templateCsv,
      dryRun: true,
    });
    expect(dryResult.dryRun).toBe(true);
    expect(dryResult.totalRows).toBe(2);
    expect(dryResult.validCount).toBe(2);
    expect(dryResult.errorCount).toBe(0);
    expect(dryResult.importedCount).toBe(0);
    expect(await listItems(ctx)).toHaveLength(0);
    expect(await listCategories(ctx)).toHaveLength(0);

    // Invalid CSV with dryRun: false throws CsvImportValidationError and leaves zero partial writes
    const badCsv = [
      "nama,tipe,satuan,kategori,sku,barcode,harga_jual,lacak_stok,favorit",
      "Item Valid,barang,pcs,KategoriBaru,SKU-OK,123456,10000,ya,tidak",
      "Item Bad Unit,barang,karung_tidak_ada,KategoriBaru2,SKU-BAD,,15000,ya,tidak",
      "Item Bad Price,jasa,PCS,,SKU-OK,,12.500,mungkin,tidak",
    ].join("\n");

    let caughtErr: unknown;
    try {
      await importItemsFromCsv(ctx, { csvText: badCsv, dryRun: false });
    } catch (error) {
      caughtErr = error;
    }
    expect(caughtErr).toBeInstanceOf(CsvImportValidationError);
    expect(caughtErr).toBeInstanceOf(ValidationError);
    const importErr = caughtErr as CsvImportValidationError;
    expect(importErr.importResult.errorCount).toBeGreaterThanOrEqual(4);
    expect(await listItems(ctx)).toHaveLength(0);
    expect(await listCategories(ctx)).toHaveLength(0);

    // Real import from template succeeds atomically
    const imported = await importItemsFromCsv(ctx, {
      csvText: templateCsv,
      dryRun: false,
    });
    expect(imported.dryRun).toBe(false);
    expect(imported.totalRows).toBe(2);
    expect(imported.validCount).toBe(2);
    expect(imported.errorCount).toBe(0);
    expect(imported.importedCount).toBe(2);
    expect(imported.createdCategoriesCount).toBe(2);

    const createdItems = await listItems(ctx);
    expect(createdItems).toHaveLength(2);
    const createdCats = await listCategories(ctx);
    expect(createdCats.map((c) => c.name).sort()).toEqual([
      "Layanan",
      "Minuman",
    ]);

    // Re-importing same CSV detects existing SKU/barcode in DB
    const dupCheck = await importItemsFromCsv(ctx, {
      csvText: templateCsv,
      dryRun: true,
    });
    expect(dupCheck.errorCount).toBeGreaterThanOrEqual(3);

    const importAnalytics = await db
      .select({ properties: analyticsEvents.properties })
      .from(analyticsEvents)
      .where(
        and(
          eq(analyticsEvents.tenantId, ctx.tenantId),
          eq(analyticsEvents.eventName, "item_created"),
        ),
      );
    expect(importAnalytics).toHaveLength(1);
    expect(importAnalytics[0]!.properties).toEqual({
      source: "import",
      count: 2,
    });
  });
});

describe("M2 API Route Handlers", () => {
  it("enforces auth, RBAC, same-origin CSRF, validation, and CSV template/import responses", async () => {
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
        item: { id: string; price: number; imageUrl: string | null };
      };
      expect(item.imageUrl).toBe("https://cdn.example.com/nasi-goreng.jpg");

      const patchItemRes = await patchItemByIdRoute(
        makeSameOriginRequest(
          `http://localhost:3000/api/items/${item.id}`,
          "PATCH",
          { price: 25000 },
        ),
        { params: Promise.resolve({ id: item.id }) },
      );
      expect(patchItemRes.status).toBe(200);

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

      // CSV Template GET + POST import
      const templateRes = await getImportTemplateRoute();
      expect(templateRes.status).toBe(200);
      expect(templateRes.headers.get("content-type")).toContain("text/csv");
      const templateBody = await templateRes.text();
      expect(templateBody).toContain(
        "nama,tipe,satuan,kategori,sku,barcode,harga_jual,lacak_stok,favorit",
      );

      const badImportRes = await postImportItemsRoute(
        makeSameOriginRequest(
          "http://localhost:3000/api/items/import",
          "POST",
          {
            csvText:
              "nama,tipe,satuan,harga_jual\nSalah,barang,tidak_ada,abc",
            dryRun: false,
          },
        ),
      );
      expect(badImportRes.status).toBe(400);
      const badImportJson = (await badImportRes.json()) as {
        errorCount: number;
        errors: unknown[];
      };
      expect(badImportJson.errorCount).toBeGreaterThanOrEqual(2);
      expect(badImportJson.errors.length).toBeGreaterThanOrEqual(2);

      const goodImportRes = await postImportItemsRoute(
        makeSameOriginRequest(
          "http://localhost:3000/api/items/import",
          "POST",
          {
            csvText: templateBody,
            dryRun: false,
          },
        ),
      );
      expect(goodImportRes.status).toBe(200);
      expect((await goodImportRes.json()).importedCount).toBe(2);
    } finally {
      cookieState.sessionToken = undefined;
    }
  });
});

