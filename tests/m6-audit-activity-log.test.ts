import { and, eq, inArray } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { afterAll, describe, expect, it } from "vitest";
import { db, pool } from "@/db";
import {
  analyticsEvents,
  auditLogs,
  items,
  loginAttempts,
  outlets,
  paymentMethods,
  priceHistory,
  tenants,
  units,
  userOutlets,
  userSessions,
  users,
} from "@/db/schema.mysql";
import { AuthError, ForbiddenError, ValidationError } from "@/lib/auth/errors";
import {
  AUDIT_ACTION_LABELS,
  computeAuditFieldChanges,
  getAuditActionBadgeVariant,
  getAuditActionLabel,
  getAuditEntityLabel,
} from "@/lib/constants/audit-labels";
import {
  listAuditLogs,
  listAuditLogsForExport,
  recordAuditLog,
  redactSensitiveAuditFields,
} from "@/services/audit.service";
import {
  authenticateUser,
  registerOwnerAndTenant,
  type AuthResult,
} from "@/services/auth.service";
import { createItem } from "@/services/catalog.service";
import type { TenantContext } from "@/services/tenant-context";
import { createUser, updateUser } from "@/services/user.service";

const EXPECTED_ACTION_CODES = [
  "auth.registered",
  "auth.login_succeeded",
  "auth.login_failed",
  "auth.login_blocked",
  "auth.logout",
  "sale.created",
  "sale.voided",
  "shift.opened",
  "shift.closed",
  "stock.adjusted",
  "outlet.created",
  "payment_method.created",
  "payment_method.updated",
  "unit_created",
  "unit_updated",
  "category_created",
  "category_updated",
  "item_created",
  "item_updated",
  "item_price_changed",
  "item_deactivated",
  "items_imported",
  "settings_updated",
  "user_created",
  "user_updated",
  "user_password_changed",
  "user_password_reset",
] as const;

const runId = uuidv7();
const trackedEmails = new Set<string>();
const trackedTenantIds = new Set<string>();

function makeTestEmail(label: string): string {
  const email = `m6-audit-${runId}-${label}@example.test`.toLowerCase();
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
        .delete(priceHistory)
        .where(inArray(priceHistory.tenantId, tenantIdList));
      await db.delete(items).where(inArray(items.tenantId, tenantIdList));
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

describe("M6.4 audit-labels unit tests", () => {
  it("maps all 27 action codes to non-empty Indonesian labels without prototype collisions", () => {
    expect(EXPECTED_ACTION_CODES).toHaveLength(27);
    expect(Object.keys(AUDIT_ACTION_LABELS)).toHaveLength(27);

    for (const action of EXPECTED_ACTION_CODES) {
      const label = getAuditActionLabel(action);
      expect(typeof label).toBe("string");
      expect(label.trim().length).toBeGreaterThan(0);
      expect(label).not.toBe(action);
      expect(label).not.toContain("\u2014");
    }

    expect(getAuditActionLabel("unknown.action_code")).toBe(
      "unknown.action_code",
    );
    expect(getAuditActionLabel("toString")).toBe("toString");
    expect(getAuditActionLabel("constructor")).toBe("constructor");
    expect(getAuditEntityLabel("toString")).toBe("toString");
    expect(getAuditEntityLabel("constructor")).toBe("constructor");
    expect(getAuditEntityLabel("unknown_entity")).toBe("unknown_entity");
  });

  it("returns expected badge variants for known, unknown, and prototype keys", () => {
    expect(getAuditActionBadgeVariant("sale.voided")).toBe("danger");
    expect(getAuditActionBadgeVariant("auth.login_failed")).toBe("danger");
    expect(getAuditActionBadgeVariant("auth.login_blocked")).toBe("danger");
    expect(getAuditActionBadgeVariant("item_deactivated")).toBe("danger");

    expect(getAuditActionBadgeVariant("sale.created")).toBe("success");
    expect(getAuditActionBadgeVariant("shift.opened")).toBe("success");
    expect(getAuditActionBadgeVariant("auth.login_succeeded")).toBe("success");
    expect(getAuditActionBadgeVariant("auth.registered")).toBe("success");

    expect(getAuditActionBadgeVariant("item_price_changed")).toBe("warning");
    expect(getAuditActionBadgeVariant("stock.adjusted")).toBe("warning");

    expect(getAuditActionBadgeVariant("auth.logout")).toBe("info");
    expect(getAuditActionBadgeVariant("shift.closed")).toBe("info");
    expect(getAuditActionBadgeVariant("user_password_changed")).toBe("info");
    expect(getAuditActionBadgeVariant("user_password_reset")).toBe("warning");

    expect(getAuditActionBadgeVariant("unknown.action")).toBe("default");
    expect(getAuditActionBadgeVariant("toString")).toBe("default");
    expect(getAuditActionBadgeVariant("constructor")).toBe("default");
  });

  it("computes field diffs for added, modified, removed, unchanged, null, boolean, and empty strings", () => {
    const changes = computeAuditFieldChanges(
      {
        unchanged: "tetap",
        nestedSame: { b: 2, a: 1 },
        price: 15000,
        isActive: true,
        removedField: "lama",
        nullableToValue: null,
        bothNull: null,
        emptyAfter: "ada isi",
      },
      {
        unchanged: "tetap",
        nestedSame: { a: 1, b: 2 },
        price: 18000,
        isActive: false,
        addedField: "baru",
        nullableToValue: "terisi",
        bothNull: null,
        emptyAfter: "",
      },
    );

    expect(changes).toEqual([
      { field: "price", before: "15000", after: "18000" },
      { field: "isActive", before: "Ya", after: "Tidak" },
      { field: "removedField", before: "lama", after: "-" },
      { field: "nullableToValue", before: "-", after: "terisi" },
      { field: "emptyAfter", before: "ada isi", after: "(kosong)" },
      { field: "addedField", before: "-", after: "baru" },
    ]);

    expect(computeAuditFieldChanges(null, null)).toEqual([]);
    expect(computeAuditFieldChanges(undefined, undefined)).toEqual([]);
    expect(
      computeAuditFieldChanges(null, { name: "Kopi", isActive: true }),
    ).toEqual([
      { field: "name", before: "-", after: "Kopi" },
      { field: "isActive", before: "-", after: "Ya" },
    ]);
    expect(
      computeAuditFieldChanges({ note: "", isActive: false }, null),
    ).toEqual([
      { field: "note", before: "(kosong)", after: "-" },
      { field: "isActive", before: "Tidak", after: "-" },
    ]);
  });
});

describe("M6.4 broadened audit redaction unit test", () => {
  it("redacts all credential keys while keeping safe business fields", () => {
    const result = redactSensitiveAuditFields({
      newPassword: "new-secret-password",
      currentPassword: "old-secret-password",
      refreshToken: "refresh-token-value",
      accessToken: "access-token-value",
      apiKey: "api-key-camel",
      api_key: "api-key-snake",
      secretKey: "secret-key-value",
      sessionToken: "session-token-value",
      pin: "123456",
      pinHash: "$2b$10$pinhash",
      pin_hash: "$2b$10$pinhashsnake",
      authorization: "Bearer secret-jwt",
      total: 45000,
      unitPrice: 15000,
      receiptNumber: "INV-20261228-0001",
      itemName: "Kopi Susu Gula Aren",
      openingCash: 100000,
    });

    expect(result).toEqual({
      newPassword: "[REDACTED]",
      currentPassword: "[REDACTED]",
      refreshToken: "[REDACTED]",
      accessToken: "[REDACTED]",
      apiKey: "[REDACTED]",
      api_key: "[REDACTED]",
      secretKey: "[REDACTED]",
      sessionToken: "[REDACTED]",
      pin: "[REDACTED]",
      pinHash: "[REDACTED]",
      pin_hash: "[REDACTED]",
      authorization: "[REDACTED]",
      total: 45000,
      unitPrice: 15000,
      receiptNumber: "INV-20261228-0001",
      itemName: "Kopi Susu Gula Aren",
      openingCash: 100000,
    });
  });
});

describe("M6.4 activity and audit log MySQL integration tests", () => {
  it("records auth lifecycle logs with actor metadata, filters by actorId, and enforces truncation/normalization", async () => {
    const ownerEmail = makeTestEmail("owner-a");
    const ownerAuth = await registerOwnerAndTenant(
      {
        businessName: "Kedai Audit M6",
        businessType: "fnb",
        timezone: "Asia/Jakarta",
        ownerName: "Pemilik Audit A",
        email: ownerEmail,
        password: "Password123!",
      },
      {
        ipAddress: "203.0.113.10",
        userAgent: "TestAgent/1.0",
      },
    );
    trackedTenantIds.add(ownerAuth.tenant.id);

    const ownerCtx = toTenantContext(ownerAuth);

    const [registeredRow] = await db
      .select({
        action: auditLogs.action,
        actorId: auditLogs.actorId,
        actorRole: auditLogs.actorRole,
        ipAddress: auditLogs.ipAddress,
        userAgent: auditLogs.userAgent,
        entityType: auditLogs.entityType,
        entityId: auditLogs.entityId,
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, ownerAuth.tenant.id),
          eq(auditLogs.action, "auth.registered"),
        ),
      )
      .limit(1);

    expect(registeredRow).toEqual({
      action: "auth.registered",
      actorId: ownerAuth.user.id,
      actorRole: "owner",
      ipAddress: "203.0.113.10",
      userAgent: "TestAgent/1.0",
      entityType: "user",
      entityId: ownerAuth.user.id,
    });

    const [outlet] = await db
      .select({ id: outlets.id })
      .from(outlets)
      .where(eq(outlets.tenantId, ownerAuth.tenant.id))
      .limit(1);
    if (!outlet) {
      throw new Error("Outlet fixture untuk Tenant A tidak ditemukan");
    }

    const cashierEmail = makeTestEmail("cashier-a");
    const cashierPassword = "CashierPassword123!";
    const wrongPassword = "WrongPassword999!";
    const cashier = await createUser(ownerCtx, {
      name: "Kasir Audit A",
      email: cashierEmail,
      password: cashierPassword,
      role: "cashier",
      outletIds: [outlet.id],
    });

    // Wrong password attempt -> auth.login_failed without password/hash leakage
    await expect(
      authenticateUser(
        { email: cashierEmail, password: wrongPassword },
        "198.51.100.20",
        { ipAddress: "198.51.100.20", userAgent: "CashierApp/1.0" },
      ),
    ).rejects.toThrowError(AuthError);

    const [failedRow] = await db
      .select({
        action: auditLogs.action,
        actorId: auditLogs.actorId,
        actorRole: auditLogs.actorRole,
        ipAddress: auditLogs.ipAddress,
        userAgent: auditLogs.userAgent,
        afterValue: auditLogs.afterValue,
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, ownerAuth.tenant.id),
          eq(auditLogs.action, "auth.login_failed"),
        ),
      )
      .limit(1);

    expect(failedRow).toMatchObject({
      action: "auth.login_failed",
      actorId: cashier.id,
      actorRole: "cashier",
      ipAddress: "198.51.100.20",
      userAgent: "CashierApp/1.0",
      afterValue: {
        reason: "invalid_password",
        email: cashierEmail,
      },
    });
    const failedAfter = failedRow.afterValue ?? {};
    expect(Object.hasOwn(failedAfter, "password")).toBe(false);
    expect(Object.hasOwn(failedAfter, "passwordHash")).toBe(false);
    expect(Object.hasOwn(failedAfter, "password_hash")).toBe(false);
    expect(JSON.stringify(failedAfter)).not.toContain(wrongPassword);
    expect(JSON.stringify(failedAfter)).not.toContain("$2b$");

    // Valid login attempt -> auth.login_succeeded with role, ipAddress, userAgent
    const loginResult = await authenticateUser(
      { email: cashierEmail, password: cashierPassword },
      "198.51.100.21",
      { ipAddress: "198.51.100.21", userAgent: "CashierApp/1.1" },
    );
    expect(loginResult.user.id).toBe(cashier.id);

    const [succeededRow] = await db
      .select({
        action: auditLogs.action,
        actorId: auditLogs.actorId,
        actorRole: auditLogs.actorRole,
        ipAddress: auditLogs.ipAddress,
        userAgent: auditLogs.userAgent,
        afterValue: auditLogs.afterValue,
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, ownerAuth.tenant.id),
          eq(auditLogs.action, "auth.login_succeeded"),
        ),
      )
      .limit(1);

    expect(succeededRow).toMatchObject({
      action: "auth.login_succeeded",
      actorId: cashier.id,
      actorRole: "cashier",
      ipAddress: "198.51.100.21",
      userAgent: "CashierApp/1.1",
      afterValue: {
        email: cashierEmail,
        role: "cashier",
      },
    });

    // Deactivate cashier and attempt login -> auth.login_blocked
    await updateUser(ownerCtx, cashier.id, { isActive: false });

    await expect(
      authenticateUser(
        { email: cashierEmail, password: cashierPassword },
        "198.51.100.22",
        { ipAddress: "198.51.100.22", userAgent: "CashierApp/1.2" },
      ),
    ).rejects.toThrowError(ForbiddenError);

    const [blockedRow] = await db
      .select({
        action: auditLogs.action,
        actorId: auditLogs.actorId,
        actorRole: auditLogs.actorRole,
        ipAddress: auditLogs.ipAddress,
        userAgent: auditLogs.userAgent,
        afterValue: auditLogs.afterValue,
      })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, ownerAuth.tenant.id),
          eq(auditLogs.action, "auth.login_blocked"),
        ),
      )
      .limit(1);

    expect(blockedRow).toMatchObject({
      action: "auth.login_blocked",
      actorId: cashier.id,
      actorRole: "cashier",
      ipAddress: "198.51.100.22",
      userAgent: "CashierApp/1.2",
      afterValue: {
        reason: "account_inactive",
        email: cashierEmail,
      },
    });

    // Filter listAuditLogs by actorId -> only cashier logs; actors list includes owner & cashier with roles
    const cashierFiltered = await listAuditLogs(ownerCtx, {
      actorId: cashier.id,
      page: 1,
      limit: 25,
    });
    expect(cashierFiltered.items).toHaveLength(3);
    expect(
      cashierFiltered.items.every((item) => item.actorId === cashier.id),
    ).toBe(true);
    expect(
      cashierFiltered.items.map((item) => item.action).sort(),
    ).toEqual([
      "auth.login_blocked",
      "auth.login_failed",
      "auth.login_succeeded",
    ]);

    expect(cashierFiltered.filters.actors).toEqual(
      expect.arrayContaining([
        {
          id: ownerAuth.user.id,
          name: "Pemilik Audit A",
          role: "owner",
        },
        {
          id: cashier.id,
          name: "Kasir Audit A",
          role: "cashier",
        },
      ]),
    );
    expect(cashierFiltered.filters.actors).toHaveLength(2);

    // Invalid actorId UUID fails validation cleanly
    await expect(
      listAuditLogs(ownerCtx, { actorId: "not-a-uuid" }),
    ).rejects.toThrowError(ValidationError);

    // Verify recordAuditLog truncation (32 / 64 / 255) and whitespace-to-null normalization
    const truncatedAuditId = await recordAuditLog(db, {
      tenantId: ownerAuth.tenant.id,
      actorId: ownerAuth.user.id,
      actorNameSnapshot: "Pemilik Audit A",
      actorRole: `  ${"r".repeat(50)}  `,
      ipAddress: `  ${"9".repeat(90)}  `,
      userAgent: `  ${"u".repeat(300)}  `,
      action: "settings_updated",
      entityType: "tenant",
      entityId: ownerAuth.tenant.id,
    });

    const [truncatedRow] = await db
      .select({
        actorRole: auditLogs.actorRole,
        ipAddress: auditLogs.ipAddress,
        userAgent: auditLogs.userAgent,
      })
      .from(auditLogs)
      .where(eq(auditLogs.id, truncatedAuditId))
      .limit(1);

    expect(truncatedRow).toEqual({
      actorRole: "r".repeat(32),
      ipAddress: "9".repeat(64),
      userAgent: "u".repeat(255),
    });

    const normalizedAuditId = await recordAuditLog(db, {
      tenantId: ownerAuth.tenant.id,
      actorId: ownerAuth.user.id,
      actorNameSnapshot: "Pemilik Audit A",
      actorRole: "   ",
      ipAddress: "\t\n  ",
      userAgent: "",
      action: "settings_updated",
      entityType: "tenant",
      entityId: ownerAuth.tenant.id,
    });

    const [normalizedRow] = await db
      .select({
        actorRole: auditLogs.actorRole,
        ipAddress: auditLogs.ipAddress,
        userAgent: auditLogs.userAgent,
      })
      .from(auditLogs)
      .where(eq(auditLogs.id, normalizedAuditId))
      .limit(1);

    expect(normalizedRow).toEqual({
      actorRole: null,
      ipAddress: null,
      userAgent: null,
    });
  });

  it("persists actorRole on new domain writes, falls back to users.role for historical nulls, preserves snapshots, and enforces cross-tenant join isolation", async () => {
    const ownerAuthA = await registerOwnerAndTenant({
      businessName: "Usaha Fallback A",
      businessType: "retail",
      timezone: "Asia/Jakarta",
      ownerName: "Owner Fallback A",
      email: makeTestEmail("fallback-owner-a"),
      password: "Password123!",
    });
    trackedTenantIds.add(ownerAuthA.tenant.id);
    const ownerCtxA = toTenantContext(ownerAuthA);

    const ownerAuthB = await registerOwnerAndTenant({
      businessName: "Usaha Fallback B",
      businessType: "retail",
      timezone: "Asia/Jakarta",
      ownerName: "Owner Fallback B",
      email: makeTestEmail("fallback-owner-b"),
      password: "Password123!",
    });
    trackedTenantIds.add(ownerAuthB.tenant.id);
    const ownerCtxB = toTenantContext(ownerAuthB);

    const [outletA] = await db
      .select({ id: outlets.id })
      .from(outlets)
      .where(eq(outlets.tenantId, ownerAuthA.tenant.id))
      .limit(1);
    const [outletB] = await db
      .select({ id: outlets.id })
      .from(outlets)
      .where(eq(outlets.tenantId, ownerAuthB.tenant.id))
      .limit(1);
    const [unitA] = await db
      .select({ id: units.id })
      .from(units)
      .where(eq(units.tenantId, ownerAuthA.tenant.id))
      .limit(1);
    if (!outletA || !outletB || !unitA) {
      throw new Error("Fixture fallback audit tidak lengkap.");
    }

    const cashierA = await createUser(ownerCtxA, {
      name: "Kasir Fallback A",
      email: makeTestEmail("fallback-cashier-a"),
      password: "CashierPassword123!",
      role: "cashier",
      outletIds: [outletA.id],
    });
    const cashierB = await createUser(ownerCtxB, {
      name: "Kasir Tenant B",
      email: makeTestEmail("fallback-cashier-b"),
      password: "CashierPassword123!",
      role: "cashier",
      outletIds: [outletB.id],
    });

    // Verify user_created stored actorRole from ctx.role
    const [userCreatedRow] = await db
      .select({ actorRole: auditLogs.actorRole })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, ownerAuthA.tenant.id),
          eq(auditLogs.action, "user_created"),
          eq(auditLogs.entityId, cashierA.id),
        ),
      )
      .limit(1);
    expect(userCreatedRow?.actorRole).toBe("owner");

    // Verify item_created stored actorRole from ctx.role
    const createdItem = await createItem(ownerCtxA, {
      type: "barang",
      name: "Kopi Test Actor Role",
      unitId: unitA.id,
      price: 18000,
      trackStock: false,
    });

    const [itemCreatedRow] = await db
      .select({ actorRole: auditLogs.actorRole })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, ownerAuthA.tenant.id),
          eq(auditLogs.action, "item_created"),
          eq(auditLogs.entityId, createdItem.id),
        ),
      )
      .limit(1);
    expect(itemCreatedRow?.actorRole).toBe("owner");

    // Verify user_updated stored actorRole from ctx.role
    await updateUser(ownerCtxA, cashierA.id, { name: "Kasir Fallback A2" });
    const [userUpdatedRow] = await db
      .select({ actorRole: auditLogs.actorRole })
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.tenantId, ownerAuthA.tenant.id),
          eq(auditLogs.action, "user_updated"),
          eq(auditLogs.entityId, cashierA.id),
        ),
      )
      .limit(1);
    expect(userUpdatedRow?.actorRole).toBe("owner");

    // Historical row with actor_role = NULL and valid same-tenant actorId -> resolves users.role
    const historicalNullRoleId = await recordAuditLog(db, {
      tenantId: ownerAuthA.tenant.id,
      actorId: cashierA.id,
      actorNameSnapshot: "Kasir Historis A",
      actorRole: null,
      action: "sale.created",
      entityType: "sale",
      entityId: uuidv7(),
    });

    // Historical row with explicit snapshot actorRole != current users.role -> snapshot wins
    const snapshotPreservedId = await recordAuditLog(db, {
      tenantId: ownerAuthA.tenant.id,
      actorId: ownerAuthA.user.id,
      actorNameSnapshot: "Eks Kasir Naik Jabatan",
      actorRole: "cashier",
      action: "shift.opened",
      entityType: "shift",
      entityId: uuidv7(),
    });

    // System row with actorId = NULL and actorRole = NULL -> stays null (renders "Sistem")
    const systemRowId = await recordAuditLog(db, {
      tenantId: ownerAuthA.tenant.id,
      actorId: null,
      actorNameSnapshot: "Sistem Otomatis",
      actorRole: null,
      action: "settings_updated",
      entityType: "tenant",
      entityId: ownerAuthA.tenant.id,
    });

    // Cross-tenant row inside Tenant A referencing Tenant B's user with actorRole = NULL
    const crossTenantNullRoleId = await recordAuditLog(db, {
      tenantId: ownerAuthA.tenant.id,
      actorId: cashierB.id,
      actorNameSnapshot: "Referensi Lintas Tenant",
      actorRole: null,
      action: "sale.voided",
      entityType: "sale",
      entityId: uuidv7(),
    });

    const listResult = await listAuditLogs(ownerCtxA, { page: 1, limit: 50 });
    const listById = new Map(listResult.items.map((row) => [row.id, row]));

    expect(listById.get(historicalNullRoleId)?.actorRole).toBe("cashier");
    expect(listById.get(snapshotPreservedId)?.actorRole).toBe("cashier");
    expect(listById.get(systemRowId)?.actorRole).toBeNull();
    expect(listById.get(crossTenantNullRoleId)?.actorRole).toBeNull();

    const actorsById = new Map(
      listResult.filters.actors.map((actor) => [actor.id, actor]),
    );
    expect(actorsById.get(cashierA.id)?.role).toBe("cashier");
    expect(actorsById.get(cashierB.id)?.role).toBeNull();

    const exportRows = await listAuditLogsForExport(ownerCtxA);
    const exportById = new Map(exportRows.map((row) => [row.id, row]));

    expect(exportById.get(historicalNullRoleId)?.actorRole).toBe("cashier");
    expect(exportById.get(snapshotPreservedId)?.actorRole).toBe("cashier");
    expect(exportById.get(systemRowId)?.actorRole).toBeNull();
    expect(exportById.get(crossTenantNullRoleId)?.actorRole).toBeNull();
  });

  it("strips ASCII control characters in audit metadata and propagates ctx.auditMeta across domain mutations", async () => {
    const ownerAuth = await registerOwnerAndTenant({
      businessName: "Usaha Meta Audit",
      businessType: "retail",
      timezone: "Asia/Jakarta",
      ownerName: "Owner Meta Audit",
      email: makeTestEmail("meta-owner"),
      password: "Password123!",
    });
    trackedTenantIds.add(ownerAuth.tenant.id);

    const [outlet] = await db
      .select({ id: outlets.id })
      .from(outlets)
      .where(eq(outlets.tenantId, ownerAuth.tenant.id))
      .limit(1);
    const [unit] = await db
      .select({ id: units.id })
      .from(units)
      .where(eq(units.tenantId, ownerAuth.tenant.id))
      .limit(1);
    if (!outlet || !unit) {
      throw new Error("Fixture metadata audit tidak lengkap.");
    }

    // Verifikasi langsung recordAuditLog membersihkan \r, \n, dan \x00 pada ipAddress dan userAgent.
    const sanitizedDirectId = await recordAuditLog(db, {
      tenantId: ownerAuth.tenant.id,
      actorId: ownerAuth.user.id,
      actorNameSnapshot: "Owner Meta Audit",
      actorRole: "owner",
      ipAddress: "203.0.113.42\r\nX-Injected: 1\x00tail",
      userAgent: "BagitaDirect/1.0\r\nInjected\x00Agent",
      action: "settings_updated",
      entityType: "tenant",
      entityId: ownerAuth.tenant.id,
    });

    const [sanitizedDirectRow] = await db
      .select({
        ipAddress: auditLogs.ipAddress,
        userAgent: auditLogs.userAgent,
      })
      .from(auditLogs)
      .where(eq(auditLogs.id, sanitizedDirectId))
      .limit(1);

    expect(sanitizedDirectRow?.ipAddress).toBe("203.0.113.42 X-Injected: 1 tail");
    expect(sanitizedDirectRow?.userAgent).toBe("BagitaDirect/1.0 Injected Agent");
    for (const value of [
      sanitizedDirectRow?.ipAddress ?? "",
      sanitizedDirectRow?.userAgent ?? "",
    ]) {
      expect(value).not.toContain("\r");
      expect(value).not.toContain("\n");
      expect(value).not.toContain("\x00");
    }

    const ownerCtxWithMeta: TenantContext = {
      ...toTenantContext(ownerAuth),
      auditMeta: {
        ipAddress: "203.0.113.42",
        userAgent: "BagitaTestBrowser/1.0\r\nInjected",
      },
    };

    const cashier = await createUser(ownerCtxWithMeta, {
      name: "Kasir Meta Audit",
      email: makeTestEmail("meta-cashier"),
      password: "CashierPassword123!",
      role: "cashier",
      outletIds: [outlet.id],
    });

    const createdItem = await createItem(ownerCtxWithMeta, {
      type: "barang",
      name: "Kopi Meta Audit",
      unitId: unit.id,
      price: 20000,
      trackStock: false,
    });

    await updateUser(ownerCtxWithMeta, cashier.id, {
      name: "Kasir Meta Audit 2",
    });

    const expectedMutations = [
      { action: "user_created", entityId: cashier.id },
      { action: "item_created", entityId: createdItem.id },
      { action: "user_updated", entityId: cashier.id },
    ] as const;

    for (const mutation of expectedMutations) {
      const [row] = await db
        .select({
          ipAddress: auditLogs.ipAddress,
          userAgent: auditLogs.userAgent,
        })
        .from(auditLogs)
        .where(
          and(
            eq(auditLogs.tenantId, ownerAuth.tenant.id),
            eq(auditLogs.action, mutation.action),
            eq(auditLogs.entityId, mutation.entityId),
          ),
        )
        .limit(1);

      expect(row).toEqual({
        ipAddress: "203.0.113.42",
        userAgent: "BagitaTestBrowser/1.0 Injected",
      });
      expect(row?.userAgent).not.toContain("\r");
      expect(row?.userAgent).not.toContain("\n");
    }
  });
});