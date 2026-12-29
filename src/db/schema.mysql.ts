import { relations, sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  datetime,
  decimal,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  text,
  uniqueIndex,
  varchar,
} from "drizzle-orm/mysql-core";
import { v7 as uuidv7 } from "uuid";

export const BUSINESS_TYPES = [
  "retail",
  "fnb",
  "fashion",
  "service",
  "fresh_goods",
  "other",
] as const;

export const TENANT_TIMEZONES = [
  "Asia/Jakarta",
  "Asia/Makassar",
  "Asia/Jayapura",
] as const;

export const USER_ROLES = ["owner", "cashier"] as const;
export const ITEM_TYPES = ["barang", "jasa"] as const;
export const PAYMENT_METHOD_TYPES = ["cash", "non_cash"] as const;
export const SHIFT_STATUSES = ["open", "closed"] as const;
export const SALE_STATUSES = ["completed", "voided"] as const;
export const STOCK_LEDGER_TYPES = [
  "sale",
  "purchase_in",
  "adjustment",
  "void_return",
] as const;
export const STOCK_REFERENCE_TYPES = ["sale", "manual", "void"] as const;

export type BusinessType = (typeof BUSINESS_TYPES)[number];
export type TenantTimezone = (typeof TENANT_TIMEZONES)[number];
export type UserRole = (typeof USER_ROLES)[number];
export type ItemType = (typeof ITEM_TYPES)[number];
export type PaymentMethodType = (typeof PAYMENT_METHOD_TYPES)[number];
export type ShiftStatus = (typeof SHIFT_STATUSES)[number];
export type SaleStatus = (typeof SALE_STATUSES)[number];
export type StockLedgerType = (typeof STOCK_LEDGER_TYPES)[number];
export type StockReferenceType = (typeof STOCK_REFERENCE_TYPES)[number];
export type ReceiptWidth = 58 | 80;

// Use UTC_TIMESTAMP(3) in DATETIME(3) defaults so timestamps stay in UTC
// regardless of the MySQL server session time_zone.
const utcNowSql = sql`(UTC_TIMESTAMP(3))`;

const uuidPrimaryKey = () =>
  char("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => uuidv7());

const createdAtColumn = () =>
  datetime("created_at", { fsp: 3 }).notNull().default(utcNowSql);

const updatedAtColumn = () =>
  datetime("updated_at", { fsp: 3 })
    .notNull()
    .default(utcNowSql)
    .$onUpdateFn(() => new Date());

export const tenants = mysqlTable("tenants", {
  id: uuidPrimaryKey(),
  name: varchar("name", { length: 160 }).notNull(),
  businessType: mysqlEnum("business_type", BUSINESS_TYPES).notNull(),
  timezone: mysqlEnum("timezone", TENANT_TIMEZONES)
    .notNull()
    .default("Asia/Jakarta"),
  currency: varchar("currency", { length: 8 }).notNull().default("IDR"),
  plan: mysqlEnum("plan", ["single", "multi_outlet"])
    .notNull()
    .default("single"),
  maxOutlets: int("max_outlets").notNull().default(1),
  phone: varchar("phone", { length: 32 }),
  address: text("address"),
  logoUrl: varchar("logo_url", { length: 512 }),
  qrisImageUrl: varchar("qris_image_url", { length: 512 }),
  receiptWidth: int("receipt_width").$type<ReceiptWidth>().notNull().default(58),
  receiptHeader: text("receipt_header"),
  receiptFooter: text("receipt_footer"),
  moduleStock: boolean("module_stock").notNull().default(true),
  moduleShift: boolean("module_shift").notNull().default(true),
  moduleCustomer: boolean("module_customer").notNull().default(false),
  moduleTax: boolean("module_tax").notNull().default(false),
  onboardingCompleted: boolean("onboarding_completed").notNull().default(false),
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
});

export const outlets = mysqlTable(
  "outlets",
  {
    id: uuidPrimaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    name: varchar("name", { length: 160 }).notNull(),
    address: text("address"),
    phone: varchar("phone", { length: 32 }),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (t) => [index("outlets_tenant_active_idx").on(t.tenantId, t.isActive)],
);

export const users = mysqlTable(
  "users",
  {
    id: uuidPrimaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    name: varchar("name", { length: 160 }).notNull(),
    email: varchar("email", { length: 255 }).notNull(),
    passwordHash: varchar("password_hash", { length: 255 }).notNull(),
    pinHash: varchar("pin_hash", { length: 255 }),
    role: mysqlEnum("role", USER_ROLES).notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (t) => [
    uniqueIndex("users_email_unique").on(t.email),
    index("users_tenant_active_idx").on(t.tenantId, t.isActive),
    index("users_tenant_role_idx").on(t.tenantId, t.role),
  ],
);

export const userOutlets = mysqlTable(
  "user_outlets",
  {
    id: uuidPrimaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    userId: char("user_id", { length: 36 })
      .notNull()
      .references(() => users.id),
    outletId: char("outlet_id", { length: 36 })
      .notNull()
      .references(() => outlets.id),
    createdAt: createdAtColumn(),
  },
  (t) => [
    uniqueIndex("user_outlets_tenant_user_outlet_unique").on(
      t.tenantId,
      t.userId,
      t.outletId,
    ),
    index("user_outlets_tenant_outlet_idx").on(t.tenantId, t.outletId),
  ],
);

export const userSessions = mysqlTable(
  "user_sessions",
  {
    id: char("id", { length: 36 }).primaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: char("user_id", { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: datetime("expires_at", { fsp: 3 }).notNull(),
    revokedAt: datetime("revoked_at", { fsp: 3 }),
    createdAt: createdAtColumn(),
  },
  (t) => [index("user_sessions_tenant_user_idx").on(t.tenantId, t.userId)],
);

export const loginAttempts = mysqlTable(
  "login_attempts",
  {
    id: uuidPrimaryKey(),
    email: varchar("email", { length: 255 }).notNull(),
    ipAddress: varchar("ip_address", { length: 45 }).notNull(),
    attempts: int("attempts").notNull().default(0),
    lockedUntil: datetime("locked_until", { fsp: 3 }),
    lastAttemptAt: datetime("last_attempt_at", { fsp: 3 })
      .notNull()
      .default(utcNowSql),
  },
  (t) => [
    uniqueIndex("login_attempts_email_ip_unique").on(t.email, t.ipAddress),
    index("login_attempts_email_idx").on(t.email),
  ],
);

export const units = mysqlTable(
  "units",
  {
    id: uuidPrimaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    name: varchar("name", { length: 64 }).notNull(),
    symbol: varchar("symbol", { length: 16 }).notNull(),
    allowDecimal: boolean("allow_decimal").notNull().default(false),
    createdAt: createdAtColumn(),
  },
  (t) => [uniqueIndex("units_tenant_name_unique").on(t.tenantId, t.name)],
);

export const categories = mysqlTable(
  "categories",
  {
    id: uuidPrimaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    name: varchar("name", { length: 120 }).notNull(),
    sortOrder: int("sort_order").notNull().default(0),
    createdAt: createdAtColumn(),
  },
  (t) => [
    uniqueIndex("categories_tenant_name_unique").on(t.tenantId, t.name),
    index("categories_tenant_sort_idx").on(t.tenantId, t.sortOrder),
  ],
);

export const items = mysqlTable(
  "items",
  {
    id: uuidPrimaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    categoryId: char("category_id", { length: 36 }).references(
      () => categories.id,
      { onDelete: "set null" },
    ),
    unitId: char("unit_id", { length: 36 })
      .notNull()
      .references(() => units.id),
    type: mysqlEnum("type", ITEM_TYPES).notNull().default("barang"),
    name: varchar("name", { length: 200 }).notNull(),
    sku: varchar("sku", { length: 64 }),
    barcode: varchar("barcode", { length: 64 }),
    imageUrl: varchar("image_url", { length: 512 }),
    price: bigint("price", { mode: "number" }).notNull(),
    trackStock: boolean("track_stock").notNull().default(false),
    isFavorite: boolean("is_favorite").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAtColumn(),
    updatedAt: updatedAtColumn(),
  },
  (t) => [
    index("items_tenant_active_idx").on(t.tenantId, t.isActive),
    index("items_tenant_sku_idx").on(t.tenantId, t.sku),
    index("items_tenant_barcode_idx").on(t.tenantId, t.barcode),
    index("items_tenant_category_idx").on(t.tenantId, t.categoryId),
    index("items_tenant_name_idx").on(t.tenantId, t.name),
  ],
);

export const priceHistory = mysqlTable(
  "price_history",
  {
    id: uuidPrimaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    itemId: char("item_id", { length: 36 })
      .notNull()
      .references(() => items.id),
    oldPrice: bigint("old_price", { mode: "number" }).notNull(),
    newPrice: bigint("new_price", { mode: "number" }).notNull(),
    changedBy: char("changed_by", { length: 36 }).references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: createdAtColumn(),
  },
  (t) => [
    index("price_history_tenant_item_created_idx").on(
      t.tenantId,
      t.itemId,
      t.createdAt,
    ),
  ],
);

export const paymentMethods = mysqlTable(
  "payment_methods",
  {
    id: uuidPrimaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    name: varchar("name", { length: 100 }).notNull(),
    type: mysqlEnum("type", PAYMENT_METHOD_TYPES).notNull(),
    isActive: boolean("is_active").notNull().default(true),
    requiresReference: boolean("requires_reference").notNull().default(false),
    sortOrder: int("sort_order").notNull().default(0),
    createdAt: createdAtColumn(),
  },
  (t) => [
    uniqueIndex("payment_methods_tenant_name_unique").on(t.tenantId, t.name),
    index("payment_methods_tenant_active_sort_idx").on(
      t.tenantId,
      t.isActive,
      t.sortOrder,
    ),
  ],
);

export const shifts = mysqlTable(
  "shifts",
  {
    id: uuidPrimaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    outletId: char("outlet_id", { length: 36 })
      .notNull()
      .references(() => outlets.id),
    cashierId: char("cashier_id", { length: 36 })
      .notNull()
      .references(() => users.id),
    status: mysqlEnum("status", SHIFT_STATUSES).notNull().default("open"),
    openingCash: bigint("opening_cash", { mode: "number" }).notNull(),
    expectedCash: bigint("expected_cash", { mode: "number" }),
    actualCash: bigint("actual_cash", { mode: "number" }),
    cashDifference: bigint("cash_difference", { mode: "number" }),
    closingNote: text("closing_note"),
    openedAt: datetime("opened_at", { fsp: 3 }).notNull().default(utcNowSql),
    closedAt: datetime("closed_at", { fsp: 3 }),
  },
  (t) => [
    index("shifts_tenant_cashier_status_idx").on(
      t.tenantId,
      t.cashierId,
      t.status,
    ),
    index("shifts_tenant_outlet_opened_idx").on(
      t.tenantId,
      t.outletId,
      t.openedAt,
    ),
  ],
);

export const saleCounters = mysqlTable(
  "sale_counters",
  {
    id: uuidPrimaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    outletId: char("outlet_id", { length: 36 })
      .notNull()
      .references(() => outlets.id),
    // Tanggal bisnis YYYYMMDD pada zona waktu tenant, bukan UTC server.
    dateKey: char("date_key", { length: 8 }).notNull(),
    lastNumber: int("last_number").notNull().default(0),
    updatedAt: updatedAtColumn(),
  },
  (t) => [
    uniqueIndex("sale_counters_tenant_outlet_date_unique").on(
      t.tenantId,
      t.outletId,
      t.dateKey,
    ),
  ],
);

export const sales = mysqlTable(
  "sales",
  {
    // Client-generated UUID v7 so offline/retried submissions share one PK.
    id: char("id", { length: 36 }).primaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    outletId: char("outlet_id", { length: 36 })
      .notNull()
      .references(() => outlets.id),
    shiftId: char("shift_id", { length: 36 }).references(() => shifts.id, {
      onDelete: "set null",
    }),
    cashierId: char("cashier_id", { length: 36 })
      .notNull()
      .references(() => users.id),
    idempotencyKey: varchar("idempotency_key", { length: 64 }).notNull(),
    receiptNumber: varchar("receipt_number", { length: 64 }).notNull(),
    subtotal: bigint("subtotal", { mode: "number" }).notNull(),
    total: bigint("total", { mode: "number" }).notNull(),
    clientTotal: bigint("client_total", { mode: "number" }).notNull(),
    hasPriceDiscrepancy: boolean("has_price_discrepancy")
      .notNull()
      .default(false),
    status: mysqlEnum("status", SALE_STATUSES).notNull().default("completed"),
    voidReason: text("void_reason"),
    voidedBy: char("voided_by", { length: 36 }).references(() => users.id, {
      onDelete: "set null",
    }),
    voidedAt: datetime("voided_at", { fsp: 3 }),
    soldAt: datetime("sold_at", { fsp: 3 }).notNull(),
    createdAt: createdAtColumn(),
  },
  (t) => [
    uniqueIndex("sales_tenant_idempotency_unique").on(
      t.tenantId,
      t.idempotencyKey,
    ),
    index("sales_tenant_sold_at_idx").on(t.tenantId, t.soldAt),
    index("sales_tenant_outlet_sold_at_idx").on(
      t.tenantId,
      t.outletId,
      t.soldAt,
    ),
    index("sales_tenant_shift_idx").on(t.tenantId, t.shiftId),
    index("sales_tenant_status_idx").on(t.tenantId, t.status),
    uniqueIndex("sales_tenant_outlet_receipt_unique").on(
      t.tenantId,
      t.outletId,
      t.receiptNumber,
    ),
  ],
);

export const saleItems = mysqlTable(
  "sale_items",
  {
    id: uuidPrimaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    saleId: char("sale_id", { length: 36 })
      .notNull()
      .references(() => sales.id),
    itemId: char("item_id", { length: 36 }).references(() => items.id, {
      onDelete: "set null",
    }),
    itemNameSnapshot: varchar("item_name_snapshot", { length: 200 }).notNull(),
    unitNameSnapshot: varchar("unit_name_snapshot", { length: 64 }).notNull(),
    unitAllowDecimalSnapshot: boolean("unit_allow_decimal_snapshot").notNull(),
    priceSnapshot: bigint("price_snapshot", { mode: "number" }).notNull(),
    quantity: decimal("quantity", { precision: 12, scale: 3 }).notNull(),
    subtotal: bigint("subtotal", { mode: "number" }).notNull(),
    createdAt: createdAtColumn(),
  },
  (t) => [
    index("sale_items_tenant_sale_idx").on(t.tenantId, t.saleId),
    index("sale_items_tenant_item_idx").on(t.tenantId, t.itemId),
  ],
);

export const payments = mysqlTable(
  "payments",
  {
    id: uuidPrimaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    saleId: char("sale_id", { length: 36 })
      .notNull()
      .references(() => sales.id),
    paymentMethodId: char("payment_method_id", { length: 36 }).references(
      () => paymentMethods.id,
      { onDelete: "set null" },
    ),
    methodNameSnapshot: varchar("method_name_snapshot", {
      length: 100,
    }).notNull(),
    methodType: mysqlEnum("method_type", PAYMENT_METHOD_TYPES).notNull(),
    amount: bigint("amount", { mode: "number" }).notNull(),
    cashReceived: bigint("cash_received", { mode: "number" }),
    changeAmount: bigint("change_amount", { mode: "number" }),
    referenceNumber: varchar("reference_number", { length: 128 }),
    createdAt: createdAtColumn(),
  },
  (t) => [
    index("payments_tenant_sale_idx").on(t.tenantId, t.saleId),
    index("payments_tenant_method_type_idx").on(t.tenantId, t.methodType),
  ],
);

export const stockLevels = mysqlTable(
  "stock_levels",
  {
    id: uuidPrimaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    outletId: char("outlet_id", { length: 36 })
      .notNull()
      .references(() => outlets.id),
    itemId: char("item_id", { length: 36 })
      .notNull()
      .references(() => items.id),
    quantity: decimal("quantity", { precision: 12, scale: 3 })
      .notNull()
      .default("0.000"),
    updatedAt: updatedAtColumn(),
  },
  (t) => [
    uniqueIndex("stock_levels_tenant_outlet_item_unique").on(
      t.tenantId,
      t.outletId,
      t.itemId,
    ),
  ],
);

export const stockLedger = mysqlTable(
  "stock_ledger",
  {
    id: uuidPrimaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    outletId: char("outlet_id", { length: 36 })
      .notNull()
      .references(() => outlets.id),
    itemId: char("item_id", { length: 36 })
      .notNull()
      .references(() => items.id),
    type: mysqlEnum("type", STOCK_LEDGER_TYPES).notNull(),
    quantityDelta: decimal("quantity_delta", {
      precision: 12,
      scale: 3,
    }).notNull(),
    quantityAfter: decimal("quantity_after", {
      precision: 12,
      scale: 3,
    }).notNull(),
    reason: text("reason"),
    referenceType: mysqlEnum("reference_type", STOCK_REFERENCE_TYPES).notNull(),
    referenceId: char("reference_id", { length: 36 }),
    createdBy: char("created_by", { length: 36 }).references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: createdAtColumn(),
  },
  (t) => [
    index("stock_ledger_tenant_outlet_item_created_idx").on(
      t.tenantId,
      t.outletId,
      t.itemId,
      t.createdAt,
    ),
    index("stock_ledger_tenant_reference_idx").on(
      t.tenantId,
      t.referenceType,
      t.referenceId,
    ),
  ],
);

export const auditLogs = mysqlTable(
  "audit_logs",
  {
    id: uuidPrimaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    actorId: char("actor_id", { length: 36 }).references(() => users.id, {
      onDelete: "set null",
    }),
    actorNameSnapshot: varchar("actor_name_snapshot", {
      length: 160,
    }).notNull(),
    actorRole: varchar("actor_role", { length: 32 }),
    ipAddress: varchar("ip_address", { length: 64 }),
    userAgent: varchar("user_agent", { length: 255 }),
    action: varchar("action", { length: 64 }).notNull(),
    entityType: varchar("entity_type", { length: 64 }).notNull(),
    entityId: char("entity_id", { length: 36 }).notNull(),
    beforeValue: json("before_value").$type<Record<string, unknown> | null>(),
    afterValue: json("after_value").$type<Record<string, unknown> | null>(),
    createdAt: createdAtColumn(),
  },
  (t) => [
    index("audit_logs_tenant_created_idx").on(t.tenantId, t.createdAt),
    index("audit_logs_tenant_entity_idx").on(
      t.tenantId,
      t.entityType,
      t.entityId,
    ),
    index("audit_logs_tenant_actor_idx").on(t.tenantId, t.actorId),
  ],
);

export const analyticsEvents = mysqlTable(
  "analytics_events",
  {
    id: uuidPrimaryKey(),
    tenantId: char("tenant_id", { length: 36 })
      .notNull()
      .references(() => tenants.id),
    eventName: varchar("event_name", { length: 64 }).notNull(),
    properties: json("properties").$type<Record<string, unknown> | null>(),
    createdAt: createdAtColumn(),
  },
  (t) => [
    index("analytics_events_tenant_event_created_idx").on(
      t.tenantId,
      t.eventName,
      t.createdAt,
    ),
  ],
);

// Relational definitions for Drizzle relational queries (db.query.*)

export const tenantsRelations = relations(tenants, ({ many }) => ({
  outlets: many(outlets),
  users: many(users),
  userSessions: many(userSessions),
  units: many(units),
  categories: many(categories),
  items: many(items),
  paymentMethods: many(paymentMethods),
  shifts: many(shifts),
  sales: many(sales),
  auditLogs: many(auditLogs),
  analyticsEvents: many(analyticsEvents),
}));

export const outletsRelations = relations(outlets, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [outlets.tenantId],
    references: [tenants.id],
  }),
  userOutlets: many(userOutlets),
  shifts: many(shifts),
  sales: many(sales),
  stockLevels: many(stockLevels),
  stockLedger: many(stockLedger),
}));

export const usersRelations = relations(users, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [users.tenantId],
    references: [tenants.id],
  }),
  userOutlets: many(userOutlets),
  userSessions: many(userSessions),
  priceChanges: many(priceHistory),
  shifts: many(shifts),
  cashierSales: many(sales, { relationName: "sale_cashier" }),
  voidedSales: many(sales, { relationName: "sale_voided_by" }),
  stockMovements: many(stockLedger),
  auditLogs: many(auditLogs),
}));

export const userSessionsRelations = relations(userSessions, ({ one }) => ({
  tenant: one(tenants, {
    fields: [userSessions.tenantId],
    references: [tenants.id],
  }),
  user: one(users, {
    fields: [userSessions.userId],
    references: [users.id],
  }),
}));

export const userOutletsRelations = relations(userOutlets, ({ one }) => ({
  tenant: one(tenants, {
    fields: [userOutlets.tenantId],
    references: [tenants.id],
  }),
  user: one(users, {
    fields: [userOutlets.userId],
    references: [users.id],
  }),
  outlet: one(outlets, {
    fields: [userOutlets.outletId],
    references: [outlets.id],
  }),
}));

export const unitsRelations = relations(units, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [units.tenantId],
    references: [tenants.id],
  }),
  items: many(items),
}));

export const categoriesRelations = relations(categories, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [categories.tenantId],
    references: [tenants.id],
  }),
  items: many(items),
}));

export const itemsRelations = relations(items, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [items.tenantId],
    references: [tenants.id],
  }),
  category: one(categories, {
    fields: [items.categoryId],
    references: [categories.id],
  }),
  unit: one(units, {
    fields: [items.unitId],
    references: [units.id],
  }),
  priceHistory: many(priceHistory),
  saleItems: many(saleItems),
  stockLevels: many(stockLevels),
  stockLedger: many(stockLedger),
}));

export const priceHistoryRelations = relations(priceHistory, ({ one }) => ({
  tenant: one(tenants, {
    fields: [priceHistory.tenantId],
    references: [tenants.id],
  }),
  item: one(items, {
    fields: [priceHistory.itemId],
    references: [items.id],
  }),
  changedByUser: one(users, {
    fields: [priceHistory.changedBy],
    references: [users.id],
  }),
}));

export const paymentMethodsRelations = relations(
  paymentMethods,
  ({ one, many }) => ({
    tenant: one(tenants, {
      fields: [paymentMethods.tenantId],
      references: [tenants.id],
    }),
    payments: many(payments),
  }),
);

export const shiftsRelations = relations(shifts, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [shifts.tenantId],
    references: [tenants.id],
  }),
  outlet: one(outlets, {
    fields: [shifts.outletId],
    references: [outlets.id],
  }),
  cashier: one(users, {
    fields: [shifts.cashierId],
    references: [users.id],
  }),
  sales: many(sales),
}));

export const salesRelations = relations(sales, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [sales.tenantId],
    references: [tenants.id],
  }),
  outlet: one(outlets, {
    fields: [sales.outletId],
    references: [outlets.id],
  }),
  shift: one(shifts, {
    fields: [sales.shiftId],
    references: [shifts.id],
  }),
  cashier: one(users, {
    fields: [sales.cashierId],
    references: [users.id],
    relationName: "sale_cashier",
  }),
  voidedByUser: one(users, {
    fields: [sales.voidedBy],
    references: [users.id],
    relationName: "sale_voided_by",
  }),
  saleItems: many(saleItems),
  payments: many(payments),
}));

export const saleItemsRelations = relations(saleItems, ({ one }) => ({
  tenant: one(tenants, {
    fields: [saleItems.tenantId],
    references: [tenants.id],
  }),
  sale: one(sales, {
    fields: [saleItems.saleId],
    references: [sales.id],
  }),
  item: one(items, {
    fields: [saleItems.itemId],
    references: [items.id],
  }),
}));

export const paymentsRelations = relations(payments, ({ one }) => ({
  tenant: one(tenants, {
    fields: [payments.tenantId],
    references: [tenants.id],
  }),
  sale: one(sales, {
    fields: [payments.saleId],
    references: [sales.id],
  }),
  paymentMethod: one(paymentMethods, {
    fields: [payments.paymentMethodId],
    references: [paymentMethods.id],
  }),
}));

export const stockLevelsRelations = relations(stockLevels, ({ one }) => ({
  tenant: one(tenants, {
    fields: [stockLevels.tenantId],
    references: [tenants.id],
  }),
  outlet: one(outlets, {
    fields: [stockLevels.outletId],
    references: [outlets.id],
  }),
  item: one(items, {
    fields: [stockLevels.itemId],
    references: [items.id],
  }),
}));

export const stockLedgerRelations = relations(stockLedger, ({ one }) => ({
  tenant: one(tenants, {
    fields: [stockLedger.tenantId],
    references: [tenants.id],
  }),
  outlet: one(outlets, {
    fields: [stockLedger.outletId],
    references: [outlets.id],
  }),
  item: one(items, {
    fields: [stockLedger.itemId],
    references: [items.id],
  }),
  createdByUser: one(users, {
    fields: [stockLedger.createdBy],
    references: [users.id],
  }),
}));

export const auditLogsRelations = relations(auditLogs, ({ one }) => ({
  tenant: one(tenants, {
    fields: [auditLogs.tenantId],
    references: [tenants.id],
  }),
  actor: one(users, {
    fields: [auditLogs.actorId],
    references: [users.id],
  }),
}));

export const analyticsEventsRelations = relations(
  analyticsEvents,
  ({ one }) => ({
    tenant: one(tenants, {
      fields: [analyticsEvents.tenantId],
      references: [tenants.id],
    }),
  }),
);
