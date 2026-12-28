import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq, inArray } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { afterAll, describe, expect, it } from "vitest";
import {
  clearAllPosCartStorage,
  getPosCartStorageKey,
  isSafeTenantLogoUrl,
  parsePersistedPosCart,
  reconcilePosCartWithCatalog,
  type PosCatalogItem,
} from "@/components/pos/pos-types";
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
  users,
  userSessions,
} from "@/db/schema.mysql";
import { ConflictError } from "@/lib/auth/errors";
import {
  deleteTenantLogo,
  MAX_TENANT_LOGO_BYTES,
  readTenantLogo,
  saveTenantLogo,
} from "@/lib/storage/tenant-logo";
import { updateTenantSettingsSchema } from "@/lib/validators/auth";
import { createSaleSchema } from "@/lib/validators/sale";
import { registerOwnerAndTenant } from "@/services/auth.service";
import { createItem, listUnits } from "@/services/catalog.service";
import { createSale } from "@/services/checkout.service";
import { listPaymentMethods } from "@/services/payment-method.service";
import { getSaleDetail } from "@/services/sale.service";
import type { TenantContext } from "@/services/tenant-context";
import { updateTenantSettings } from "@/services/tenant.service";
import { voidSale } from "@/services/void.service";

const runId = uuidv7();
const trackedEmails = new Set<string>();
const trackedTenantIds = new Set<string>();

function makeTestEmail(label: string): string {
  const email = `m5-polish-${runId}-${label}@example.test`.toLowerCase();
  trackedEmails.add(email);
  return email;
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
      await db
        .delete(loginAttempts)
        .where(inArray(loginAttempts.email, emailList));
    }

    const tenantIdList = Array.from(trackedTenantIds);
    if (tenantIdList.length > 0) {
      await db.delete(auditLogs).where(inArray(auditLogs.tenantId, tenantIdList));
      await db
        .delete(analyticsEvents)
        .where(inArray(analyticsEvents.tenantId, tenantIdList));
      await db
        .delete(stockLedger)
        .where(inArray(stockLedger.tenantId, tenantIdList));
      await db
        .delete(stockLevels)
        .where(inArray(stockLevels.tenantId, tenantIdList));
      await db.delete(payments).where(inArray(payments.tenantId, tenantIdList));
      await db.delete(saleItems).where(inArray(saleItems.tenantId, tenantIdList));
      await db.delete(sales).where(inArray(sales.tenantId, tenantIdList));
      await db
        .delete(saleCounters)
        .where(inArray(saleCounters.tenantId, tenantIdList));
      await db.delete(shifts).where(inArray(shifts.tenantId, tenantIdList));
      await db
        .delete(priceHistory)
        .where(inArray(priceHistory.tenantId, tenantIdList));
      await db.delete(items).where(inArray(items.tenantId, tenantIdList));
      await db
        .delete(categories)
        .where(inArray(categories.tenantId, tenantIdList));
      await db
        .delete(paymentMethods)
        .where(inArray(paymentMethods.tenantId, tenantIdList));
      await db.delete(units).where(inArray(units.tenantId, tenantIdList));
      await db
        .delete(userSessions)
        .where(inArray(userSessions.tenantId, tenantIdList));
      await db
        .delete(userOutlets)
        .where(inArray(userOutlets.tenantId, tenantIdList));
      await db.delete(users).where(inArray(users.tenantId, tenantIdList));
      await db.delete(outlets).where(inArray(outlets.tenantId, tenantIdList));
      await db.delete(tenants).where(inArray(tenants.id, tenantIdList));
    }
  } finally {
    await pool.end();
  }
});

describe("Online Mode Polish: logoUrl validator & secure local storage", () => {
  it("validates safe logoUrl values and rejects unsafe schemes/paths", () => {
    expect(updateTenantSettingsSchema.parse({ logoUrl: "" }).logoUrl).toBeNull();
    expect(
      updateTenantSettingsSchema.parse({ logoUrl: "   " }).logoUrl,
    ).toBeNull();
    expect(
      updateTenantSettingsSchema.parse({ logoUrl: null }).logoUrl,
    ).toBeNull();
    expect(
      updateTenantSettingsSchema.parse({ name: "Toko Uji" }).logoUrl,
    ).toBeUndefined();
    expect(
      updateTenantSettingsSchema.parse({
        logoUrl: "https://cdn.example.com/logo.png",
      }).logoUrl,
    ).toBe("https://cdn.example.com/logo.png");
    expect(
      updateTenantSettingsSchema.parse({ logoUrl: "/api/tenant/logo" }).logoUrl,
    ).toBe("/api/tenant/logo");
    expect(
      updateTenantSettingsSchema.parse({
        logoUrl: "/api/tenant/logo?v=1734839427000",
      }).logoUrl,
    ).toBe("/api/tenant/logo?v=1734839427000");

    const invalidUrls = [
      "javascript:alert(1)",
      "data:image/png;base64,iVBORw0KGgo=",
      "http://example.com/logo.png",
      "file:///etc/passwd",
      "//evil.com/logo.png",
      "/api/tenant/logo/../secret",
      "/api/tenant/logo?v=abc",
      "/api/tenant/logo?v=123&x=1",
      `https://${"a".repeat(510)}.com/x.png`,
    ];

    for (const bad of invalidUrls) {
      expect(
        updateTenantSettingsSchema.safeParse({ logoUrl: bad }).success,
      ).toBe(false);
    }
  });

  it("enforces magic bytes, size limit, replacement cleanup, and deletion in isolated storage", async () => {
    const previousDir = process.env.TENANT_LOGO_DIR;
    const previousDriver = process.env.STORAGE_DRIVER;
    const tempDir = mkdtempSync(path.join(tmpdir(), "pos-logo-test-"));
    process.env.TENANT_LOGO_DIR = tempDir;
    process.env.STORAGE_DRIVER = "local";

    const tenantId = uuidv7();
    const pngBuf = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
    ]);
    const jpgBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const webpBuf = Buffer.concat([
      Buffer.from("RIFF"),
      Buffer.from([0x10, 0x00, 0x00, 0x00]),
      Buffer.from("WEBP"),
      Buffer.from([0x00, 0x01]),
    ]);

    try {
      await expect(saveTenantLogo("../evil", pngBuf)).rejects.toThrow();
      await expect(saveTenantLogo(tenantId, Buffer.alloc(0))).rejects.toThrow();
      await expect(
        saveTenantLogo(
          tenantId,
          Buffer.concat([pngBuf, Buffer.alloc(MAX_TENANT_LOGO_BYTES)]),
        ),
      ).rejects.toThrow();
      await expect(
        saveTenantLogo(
          tenantId,
          Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
        ),
      ).rejects.toThrow();

      const savedPng = await saveTenantLogo(tenantId, pngBuf);
      expect(savedPng.ext).toBe("png");
      expect(savedPng.contentType).toBe("image/png");
      const readPng = await readTenantLogo(tenantId);
      expect(readPng?.contentType).toBe("image/png");
      expect(readPng?.buffer.equals(pngBuf)).toBe(true);

      const savedJpg = await saveTenantLogo(tenantId, jpgBuf);
      expect(savedJpg.ext).toBe("jpg");
      expect(existsSync(path.join(tempDir, `${tenantId}.png`))).toBe(false);
      expect((await readTenantLogo(tenantId))?.contentType).toBe("image/jpeg");

      const savedWebp = await saveTenantLogo(tenantId, webpBuf);
      expect(savedWebp.ext).toBe("webp");
      expect(existsSync(path.join(tempDir, `${tenantId}.jpg`))).toBe(false);
      expect((await readTenantLogo(tenantId))?.contentType).toBe("image/webp");

      await deleteTenantLogo(tenantId);
      expect(await readTenantLogo(tenantId)).toBeNull();
      expect(existsSync(path.join(tempDir, `${tenantId}.webp`))).toBe(false);
    } finally {
      if (previousDir === undefined) {
        delete process.env.TENANT_LOGO_DIR;
      } else {
        process.env.TENANT_LOGO_DIR = previousDir;
      }
      if (previousDriver === undefined) {
        delete process.env.STORAGE_DRIVER;
      } else {
        process.env.STORAGE_DRIVER = previousDriver;
      }
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe("Online Mode Polish: POS cart persistence & logo safety helpers", () => {
  it("parses, reconciles, clamps stock, and clears tenant-scoped cart keys cleanly", () => {
    expect(getPosCartStorageKey("t1", "o1")).toBe("pos_cart_v1:t1:o1");

    expect(isSafeTenantLogoUrl("/api/tenant/logo")).toBe(true);
    expect(isSafeTenantLogoUrl("/api/tenant/logo?v=1734840000")).toBe(true);
    expect(isSafeTenantLogoUrl("https://cdn.example.com/logo.png")).toBe(true);
    expect(isSafeTenantLogoUrl("http://cdn.example.com/logo.png")).toBe(false);
    expect(isSafeTenantLogoUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeTenantLogoUrl("data:image/png;base64,aaa")).toBe(false);
    expect(isSafeTenantLogoUrl(null)).toBe(false);

    expect(parsePersistedPosCart("{bad json")).toEqual([]);
    expect(
      parsePersistedPosCart(
        JSON.stringify([
          { itemId: "a", quantityMillis: 2000 },
          { itemId: "a", quantityMillis: 5000 },
          { itemId: "", quantityMillis: 1000 },
          { itemId: "b", quantityMillis: 0 },
          { itemId: "c", quantityMillis: -1000 },
          { itemId: "d", quantityMillis: 1234.4 },
        ]),
      ),
    ).toEqual([
      { itemId: "a", quantityMillis: 2000 },
      { itemId: "d", quantityMillis: 1234 },
    ]);

    const catalog: PosCatalogItem[] = [
      {
        id: "a",
        categoryId: null,
        categoryName: null,
        unitName: "Pcs",
        unitSymbol: "pcs",
        unitAllowDecimal: false,
        type: "barang",
        name: "Kopi Baru",
        sku: null,
        barcode: null,
        imageUrl: null,
        price: 15000,
        trackStock: true,
        isFavorite: true,
        outletStockMillis: 3000,
      },
      {
        id: "b",
        categoryId: null,
        categoryName: null,
        unitName: "Pcs",
        unitSymbol: "pcs",
        unitAllowDecimal: false,
        type: "barang",
        name: "Habis",
        sku: null,
        barcode: null,
        imageUrl: null,
        price: 10000,
        trackStock: true,
        isFavorite: false,
        outletStockMillis: 0,
      },
      {
        id: "c",
        categoryId: null,
        categoryName: null,
        unitName: "Kilogram",
        unitSymbol: "kg",
        unitAllowDecimal: true,
        type: "barang",
        name: "Gula",
        sku: null,
        barcode: null,
        imageUrl: null,
        price: 18000,
        trackStock: true,
        isFavorite: false,
        outletStockMillis: 2500,
      },
      {
        id: "d",
        categoryId: null,
        categoryName: null,
        unitName: "Porsi",
        unitSymbol: "porsi",
        unitAllowDecimal: false,
        type: "jasa",
        name: "Jasa",
        sku: null,
        barcode: null,
        imageUrl: null,
        price: 5000,
        trackStock: false,
        isFavorite: false,
        outletStockMillis: null,
      },
    ];

    const reconciled = reconcilePosCartWithCatalog(
      [
        { itemId: "a", quantityMillis: 5000 },
        { itemId: "b", quantityMillis: 1000 },
        { itemId: "missing", quantityMillis: 1000 },
        { itemId: "c", quantityMillis: 4500 },
        { itemId: "d", quantityMillis: 2000 },
      ],
      catalog,
      true,
    );

    expect(reconciled).toEqual([
      {
        itemId: "a",
        name: "Kopi Baru",
        unitSymbol: "pcs",
        unitAllowDecimal: false,
        unitPrice: 15000,
        quantity: "3.000",
        trackStock: true,
        outletStockMillis: 3000,
      },
      {
        itemId: "c",
        name: "Gula",
        unitSymbol: "kg",
        unitAllowDecimal: true,
        unitPrice: 18000,
        quantity: "2.500",
        trackStock: true,
        outletStockMillis: 2500,
      },
      {
        itemId: "d",
        name: "Jasa",
        unitSymbol: "porsi",
        unitAllowDecimal: false,
        unitPrice: 5000,
        quantity: "2.000",
        trackStock: false,
        outletStockMillis: null,
      },
    ]);

    // When moduleStock is disabled, zero-stock item is allowed and quantity is not clamped.
    const noStockModule = reconcilePosCartWithCatalog(
      [
        { itemId: "a", quantityMillis: 5000 },
        { itemId: "b", quantityMillis: 1000 },
      ],
      catalog,
      false,
    );
    expect(noStockModule).toHaveLength(2);
    expect(noStockModule[0].quantity).toBe("5.000");

    const store = new Map<string, string>([
      ["pos_cart_v1:t1:o1", "[]"],
      ["pos_cart_v1:t2:o2", "[]"],
      ["unrelated_key", "keep"],
    ]);
    const originalWindow = (globalThis as Record<string, unknown>).window;
    try {
      (globalThis as Record<string, unknown>).window = {
        localStorage: {
          get length() {
            return store.size;
          },
          key(index: number) {
            return Array.from(store.keys())[index] ?? null;
          },
          removeItem(key: string) {
            store.delete(key);
          },
        },
      };
      clearAllPosCartStorage();
      expect(Array.from(store.keys())).toEqual(["unrelated_key"]);
    } finally {
      if (originalWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = originalWindow;
      }
    }
  });
});

describe("Online Mode Polish: createSale respects moduleShift & moduleStock + logoUrl in receipt", () => {
  it("allows checkout without shift/stock when modules are disabled and includes logoUrl in sale detail", async () => {
    const reg = await registerOwnerAndTenant({
      businessName: "Warung Modul Fleksibel",
      businessType: "fnb",
      timezone: "Asia/Jakarta",
      ownerName: "Owner Fleksibel",
      email: makeTestEmail("modules"),
      password: "Password123!",
    });
    trackedTenantIds.add(reg.tenant.id);

    const ownerCtx: TenantContext = {
      tenantId: reg.tenant.id,
      userId: reg.user.id,
      role: "owner",
    };

    const tenantUnits = await listUnits(ownerCtx);
    const pcsUnit = tenantUnits.find((u) => !u.allowDecimal);
    expect(pcsUnit).toBeDefined();

    const methods = await listPaymentMethods(ownerCtx);
    const cashMethod = methods.find((m) => m.type === "cash");
    expect(cashMethod).toBeDefined();

    // Create a tracked barang item with ZERO initial stock
    const createdItem = await createItem(ownerCtx, {
      type: "barang",
      name: "Nasi Uduk",
      unitId: pcsUnit!.id,
      price: 15000,
      trackStock: true,
      isFavorite: true,
    });

    // Disable both moduleShift & moduleStock and set HTTPS logoUrl
    await updateTenantSettings(
      ownerCtx,
      updateTenantSettingsSchema.parse({
        moduleShift: false,
        moduleStock: false,
        logoUrl: "https://cdn.example.com/warung-logo.png",
      }),
    );

    // Checkout succeeds with NO open shift and ZERO stock
    const sale = await createSale(
      ownerCtx,
      createSaleSchema.parse({
        idempotencyKey: `polish-sale-${runId}`,
        clientTotal: 30000,
        items: [{ itemId: createdItem.id, quantity: "2.000" }],
        payment: {
          methodId: cashMethod!.id,
          cashReceived: 50000,
        },
      }),
    );

    expect(sale.shiftId).toBeNull();
    expect(sale.total).toBe(30000);
    expect(sale.changeAmount).toBe(20000);

    // Verify 0 stock_ledger rows were created for this sale
    const ledgerRows = await db
      .select()
      .from(stockLedger)
      .where(eq(stockLedger.referenceId, sale.id));
    expect(ledgerRows).toHaveLength(0);

    // Verify logoUrl is returned in GET sale detail receipt config
    const detail = await getSaleDetail(ownerCtx, sale.id);
    expect(detail.tenant.logoUrl).toBe("https://cdn.example.com/warung-logo.png");

    // Void succeeds cleanly with 0 restored stock items
    const voided = await voidSale(ownerCtx, sale.id, {
      reason: "Pembeli batal pesan",
    });
    expect(voided.status).toBe("voided");
    expect(voided.restoredItemsCount).toBe(0);

    // Re-enabling moduleShift blocks checkout when no shift is open
    await updateTenantSettings(
      ownerCtx,
      updateTenantSettingsSchema.parse({ moduleShift: true }),
    );
    await expect(
      createSale(
        ownerCtx,
        createSaleSchema.parse({
          idempotencyKey: `polish-sale-blocked-${runId}`,
          clientTotal: 15000,
          items: [{ itemId: createdItem.id, quantity: "1.000" }],
          payment: {
            methodId: cashMethod!.id,
            cashReceived: 20000,
          },
        }),
      ),
    ).rejects.toThrow(ConflictError);
  });
});
