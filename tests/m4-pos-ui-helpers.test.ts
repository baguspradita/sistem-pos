import { inArray } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { afterAll, describe, expect, it } from "vitest";
import {
  formatInputQuantityString,
  formatQuantityDisplay,
  formatReceiptDateTime,
  millisToQuantityDecimal,
  parseEditableQuantityToDecimal,
  parseRupiahIntegerInput,
} from "@/components/pos/pos-types";
import { db, pool } from "@/db";
import {
  analyticsEvents,
  auditLogs,
  loginAttempts,
  outlets,
  paymentMethods,
  tenants,
  units,
  userOutlets,
  users,
} from "@/db/schema.mysql";
import { MAX_MONEY_AMOUNT } from "@/lib/money";
import { registerOwnerAndTenant } from "@/services/auth.service";
import { listUserOutlets, resolveOutlet } from "@/services/outlet-context";
import type { TenantContext } from "@/services/tenant-context";
import { createUser } from "@/services/user.service";

const runId = uuidv7();
const trackedEmails = new Set<string>();
const trackedTenantIds = new Set<string>();

function makeTestEmail(label: string): string {
  const email = `m4-pos-${runId}-${label}@example.test`.toLowerCase();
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
    }

    const tenantIdList = Array.from(trackedTenantIds);
    if (tenantIdList.length > 0) {
      await db.delete(auditLogs).where(inArray(auditLogs.tenantId, tenantIdList));
      await db
        .delete(analyticsEvents)
        .where(inArray(analyticsEvents.tenantId, tenantIdList));
      await db
        .delete(userOutlets)
        .where(inArray(userOutlets.tenantId, tenantIdList));
      await db
        .delete(paymentMethods)
        .where(inArray(paymentMethods.tenantId, tenantIdList));
      await db.delete(units).where(inArray(units.tenantId, tenantIdList));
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

describe("M4 POS client helpers", () => {
  it("memformat dan memparsing kuantitas bulat vs desimal hingga 3 digit", () => {
    expect(millisToQuantityDecimal(750)).toBe("0.750");
    expect(millisToQuantityDecimal(2000)).toBe("2.000");

    expect(formatQuantityDisplay("2.000", false)).toBe("2");
    expect(formatQuantityDisplay("0.750", true)).toBe("0,75");
    expect(formatInputQuantityString("0.750", true)).toBe("0.75");
    expect(formatInputQuantityString("2.000", false)).toBe("2");

    expect(parseEditableQuantityToDecimal("0.750", true)).toBe("0.750");
    expect(parseEditableQuantityToDecimal("0,75", true)).toBe("0.750");
    expect(parseEditableQuantityToDecimal("0.5", false)).toBeNull();
    expect(parseEditableQuantityToDecimal("0", true)).toBeNull();
    expect(parseEditableQuantityToDecimal("0.1234", true)).toBeNull();
    expect(parseEditableQuantityToDecimal("abc", false)).toBeNull();
  });

  it("memvalidasi input Rupiah integer terhadap batas maksimum", () => {
    expect(parseRupiahIntegerInput("150000")).toBe(150000);
    expect(parseRupiahIntegerInput("Rp 20.000")).toBe(20000);
    expect(parseRupiahIntegerInput("")).toBeNull();
    expect(parseRupiahIntegerInput(String(MAX_MONEY_AMOUNT + 1))).toBeNull();
  });

  it("memformat waktu struk sesuai zona waktu tenant", () => {
    const formattedWib = formatReceiptDateTime(
      "2026-12-11T07:32:00.000Z",
      "Asia/Jakarta",
    );
    expect(formattedWib).toContain("WIB");
    expect(formattedWib).toContain("14.32");

    const formattedWita = formatReceiptDateTime(
      "2026-12-11T07:32:00.000Z",
      "Asia/Makassar",
    );
    expect(formattedWita).toContain("WITA");
    expect(formattedWita).toContain("15.32");
  });
});

describe("M4 listUserOutlets helper", () => {
  it("mengembalikan hanya outlet aktif yang ditugaskan kepada pengguna dan terisolasi per tenant", async () => {
    const tenantA = await registerOwnerAndTenant({
      businessName: "Toko M4 A",
      businessType: "retail",
      timezone: "Asia/Jakarta",
      ownerName: "Owner A",
      email: makeTestEmail("owner-a"),
      password: "Password123!",
    });
    trackedTenantIds.add(tenantA.tenant.id);

    const tenantB = await registerOwnerAndTenant({
      businessName: "Toko M4 B",
      businessType: "fnb",
      timezone: "Asia/Makassar",
      ownerName: "Owner B",
      email: makeTestEmail("owner-b"),
      password: "Password123!",
    });
    trackedTenantIds.add(tenantB.tenant.id);

    const ownerACtx: TenantContext = {
      tenantId: tenantA.tenant.id,
      userId: tenantA.user.id,
      role: "owner",
    };

    const initialOutletsA = await listUserOutlets(ownerACtx);
    expect(initialOutletsA).toHaveLength(1);
    const primaryOutletId = initialOutletsA[0].id;

    const secondOutletId = uuidv7();
    const inactiveOutletId = uuidv7();
    await db.insert(outlets).values([
      {
        id: secondOutletId,
        tenantId: tenantA.tenant.id,
        name: "Cabang Selatan",
        isActive: true,
      },
      {
        id: inactiveOutletId,
        tenantId: tenantA.tenant.id,
        name: "Cabang Nonaktif",
        isActive: false,
      },
    ]);

    await db.insert(userOutlets).values([
      {
        id: uuidv7(),
        tenantId: tenantA.tenant.id,
        userId: tenantA.user.id,
        outletId: secondOutletId,
      },
      {
        id: uuidv7(),
        tenantId: tenantA.tenant.id,
        userId: tenantA.user.id,
        outletId: inactiveOutletId,
      },
    ]);

    const ownerOutlets = await listUserOutlets(ownerACtx);
    expect(ownerOutlets.map((outlet) => outlet.id)).toEqual([
      primaryOutletId,
      secondOutletId,
    ]);

    const cashier = await createUser(ownerACtx, {
      name: "Kasir Satu Outlet",
      email: makeTestEmail("cashier-a"),
      password: "Password123!",
      role: "cashier",
      outletIds: [secondOutletId],
    });

    const cashierCtx: TenantContext = {
      tenantId: tenantA.tenant.id,
      userId: cashier.id,
      role: "cashier",
    };

    const cashierOutlets = await listUserOutlets(cashierCtx);
    expect(cashierOutlets).toHaveLength(1);
    expect(cashierOutlets[0].id).toBe(secondOutletId);
    expect(await resolveOutlet(cashierCtx, cashierOutlets[0].id)).toBe(
      secondOutletId,
    );

    const ownerBCtx: TenantContext = {
      tenantId: tenantB.tenant.id,
      userId: tenantB.user.id,
      role: "owner",
    };
    const tenantBOutlets = await listUserOutlets(ownerBCtx);
    expect(tenantBOutlets).toHaveLength(1);
    expect(tenantBOutlets[0].id).not.toBe(primaryOutletId);
    expect(tenantBOutlets[0].id).not.toBe(secondOutletId);
  });
});