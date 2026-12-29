import { and, asc, desc, eq, like, ne, or, sql, type SQL } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import {
  analyticsEvents,
  categories,
  items,
  priceHistory,
  stockLevels,
  tenants,
  units,
  users,
  type ItemType,
} from "@/db/schema.mysql";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import { isMysqlDuplicateEntryError } from "@/lib/db/errors";
import {
  deriveCategorySkuPrefix,
  formatSequentialSku,
  getNextSkuSequenceFromList,
} from "@/lib/sku-generator";
import { escapeLikePattern } from "@/lib/sql-utils";
import {
  isSafeItemImageUrl,
  type CreateCategoryInput,
  type CreateItemInput,
  type CreateUnitInput,
  type UpdateCategoryInput,
  type UpdateItemInput,
  type UpdateUnitInput,
} from "@/lib/validators/catalog";
import { recordAuditLog, type DbExecutor } from "./audit.service";
import { assertSameTenant, type TenantContext } from "./tenant-context";

export interface UnitDto {
  id: string;
  tenantId: string;
  name: string;
  symbol: string;
  allowDecimal: boolean;
  createdAt: Date;
}

export interface CategoryDto {
  id: string;
  tenantId: string;
  name: string;
  sortOrder: number;
  createdAt: Date;
}

export interface ItemSummaryDto {
  id: string;
  tenantId: string;
  categoryId: string | null;
  categoryName: string | null;
  unitId: string;
  unitName: string;
  unitSymbol: string;
  unitAllowDecimal: boolean;
  type: ItemType;
  name: string;
  sku: string | null;
  barcode: string | null;
  imageUrl: string | null;
  price: number;
  trackStock: boolean;
  isFavorite: boolean;
  isActive: boolean;
  stockTotal: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface PriceHistoryEntryDto {
  id: string;
  itemId: string;
  oldPrice: number;
  newPrice: number;
  changedBy: string | null;
  changedByName: string | null;
  createdAt: Date;
}

export interface ItemDetailDto extends ItemSummaryDto {
  unit: {
    id: string;
    name: string;
    symbol: string;
    allowDecimal: boolean;
  };
  category: {
    id: string;
    name: string;
  } | null;
  priceHistory: PriceHistoryEntryDto[];
}

export interface ListItemsOptions {
  search?: string;
  categoryId?: string;
  includeInactive?: boolean;
  favoriteOnly?: boolean;
}

function assertCanViewCatalog(ctx: TenantContext): void {
  if (!canAccess(ctx.role, "items:view")) {
    throw new ForbiddenError();
  }
}

function assertCanManageCatalog(ctx: TenantContext): void {
  if (ctx.role !== "owner") {
    throw new ForbiddenError();
  }
}

async function resolveActorName(
  txOrDb: DbExecutor,
  ctx: TenantContext,
): Promise<string> {
  const rows = await txOrDb
    .select({ name: users.name })
    .from(users)
    .where(and(eq(users.id, ctx.userId), eq(users.tenantId, ctx.tenantId)))
    .limit(1);

  return rows[0]?.name ?? "Pemilik";
}

function normalizeOptionalCode(
  value: string | null | undefined,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeOptionalImageUrl(
  value: string | null | undefined,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (!isSafeItemImageUrl(trimmed)) {
    throw new ValidationError(
      "URL foto harus berupa path /images/menu/<nama>.(jpg|jpeg|png|webp), path foto item internal, atau tautan https:// yang valid.",
      {
        imageUrl: [
          "URL foto harus berupa path /images/menu/<nama>.(jpg|jpeg|png|webp), path foto item internal, atau tautan https:// yang valid.",
        ],
      },
    );
  }
  return trimmed;
}

function mapItemRow(row: {
  id: string;
  tenantId: string;
  categoryId: string | null;
  categoryName: string | null;
  unitId: string;
  unitName: string;
  unitSymbol: string;
  unitAllowDecimal: boolean;
  type: ItemType;
  name: string;
  sku: string | null;
  barcode: string | null;
  imageUrl: string | null;
  price: number;
  trackStock: boolean;
  isFavorite: boolean;
  isActive: boolean;
  stockTotal: string | null;
  createdAt: Date;
  updatedAt: Date;
}): ItemSummaryDto {
  return {
    id: row.id,
    tenantId: row.tenantId,
    categoryId: row.categoryId,
    categoryName: row.categoryName ?? null,
    unitId: row.unitId,
    unitName: row.unitName,
    unitSymbol: row.unitSymbol,
    unitAllowDecimal: row.unitAllowDecimal,
    type: row.type,
    name: row.name,
    sku: row.sku,
    barcode: row.barcode,
    imageUrl: row.imageUrl ?? null,
    price: row.price,
    trackStock: row.trackStock,
    isFavorite: row.isFavorite,
    isActive: row.isActive,
    stockTotal: Number(row.stockTotal ?? 0),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

async function queryItemSummaries(
  executor: DbExecutor,
  tenantId: string,
  extraConditions: Array<SQL<unknown> | undefined>,
  limitOne = false,
): Promise<ItemSummaryDto[]> {
  // Aggregate stock per item in a derived subquery so ONLY_FULL_GROUP_BY stays valid.
  const stockTotals = executor
    .select({
      itemId: stockLevels.itemId,
      totalStock: sql<string>`COALESCE(SUM(${stockLevels.quantity}), 0)`.as(
        "total_stock",
      ),
    })
    .from(stockLevels)
    .where(eq(stockLevels.tenantId, tenantId))
    .groupBy(stockLevels.itemId)
    .as("stock_totals");

  const baseQuery = executor
    .select({
      id: items.id,
      tenantId: items.tenantId,
      categoryId: items.categoryId,
      categoryName: categories.name,
      unitId: items.unitId,
      unitName: units.name,
      unitSymbol: units.symbol,
      unitAllowDecimal: units.allowDecimal,
      type: items.type,
      name: items.name,
      sku: items.sku,
      barcode: items.barcode,
      imageUrl: items.imageUrl,
      price: items.price,
      trackStock: items.trackStock,
      isFavorite: items.isFavorite,
      isActive: items.isActive,
      stockTotal: stockTotals.totalStock,
      createdAt: items.createdAt,
      updatedAt: items.updatedAt,
    })
    .from(items)
    .innerJoin(
      units,
      and(eq(items.unitId, units.id), eq(units.tenantId, tenantId)),
    )
    .leftJoin(
      categories,
      and(eq(items.categoryId, categories.id), eq(categories.tenantId, tenantId)),
    )
    .leftJoin(stockTotals, eq(items.id, stockTotals.itemId))
    .where(and(eq(items.tenantId, tenantId), ...extraConditions))
    .orderBy(desc(items.isFavorite), asc(items.name));

  const rows = limitOne ? await baseQuery.limit(1) : await baseQuery;
  return rows.map(mapItemRow);
}

async function getItemSummaryOrThrow(
  ctx: TenantContext,
  itemId: string,
): Promise<ItemSummaryDto> {
  const rows = await queryItemSummaries(
    db,
    ctx.tenantId,
    [eq(items.id, itemId)],
    true,
  );
  const item = rows[0];
  if (!item) {
    throw new NotFoundError("Item tidak ditemukan.");
  }
  assertSameTenant(item.tenantId, ctx);
  return item;
}

async function assertUnitBelongsToTenant(
  executor: DbExecutor,
  tenantId: string,
  unitId: string,
): Promise<void> {
  const rows = await executor
    .select({ id: units.id })
    .from(units)
    .where(and(eq(units.id, unitId), eq(units.tenantId, tenantId)))
    .limit(1);

  if (rows.length === 0) {
    throw new ValidationError(
      "Satuan tidak ditemukan atau bukan milik usaha Anda.",
      { unitId: ["Satuan tidak ditemukan atau bukan milik usaha Anda."] },
    );
  }
}

async function assertCategoryBelongsToTenant(
  executor: DbExecutor,
  tenantId: string,
  categoryId: string,
): Promise<{ id: string; name: string }> {
  const rows = await executor
    .select({ id: categories.id, name: categories.name })
    .from(categories)
    .where(and(eq(categories.id, categoryId), eq(categories.tenantId, tenantId)))
    .limit(1);

  const category = rows[0];
  if (!category) {
    throw new ValidationError(
      "Kategori tidak ditemukan atau bukan milik usaha Anda.",
      { categoryId: ["Kategori tidak ditemukan atau bukan milik usaha Anda."] },
    );
  }

  return category;
}

async function lockTenantForCatalogWrite(
  tx: DbExecutor,
  tenantId: string,
): Promise<void> {
  // Serialize SKU sequence generation and code uniqueness checks per tenant
  // because items.(tenant_id, sku) is a non-unique index.
  await tx
    .select({ id: tenants.id })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .for("update")
    .limit(1);
}

async function generateNextAutoSku(
  tx: DbExecutor,
  tenantId: string,
  categoryName: string | null,
): Promise<string> {
  // Prefix is strictly [A-Z0-9]{3}, so LIKE contains no wildcard characters.
  const prefix = deriveCategorySkuPrefix(categoryName);
  const rows = await tx
    .select({ sku: items.sku })
    .from(items)
    .where(and(eq(items.tenantId, tenantId), like(items.sku, `${prefix}-%`)));

  const existingLower = new Set<string>();
  for (const row of rows) {
    if (row.sku) {
      existingLower.add(row.sku.trim().toLowerCase());
    }
  }

  let nextSeq = getNextSkuSequenceFromList(
    rows.map((row) => row.sku),
    prefix,
  );
  let candidate = formatSequentialSku(prefix, nextSeq);
  while (existingLower.has(candidate.toLowerCase())) {
    nextSeq += 1;
    candidate = formatSequentialSku(prefix, nextSeq);
  }

  return candidate;
}

async function assertUniqueItemCodes(
  executor: DbExecutor,
  tenantId: string,
  sku: string | null,
  barcode: string | null,
  excludeItemId?: string,
): Promise<void> {
  if (sku !== null) {
    const conditions = [
      eq(items.tenantId, tenantId),
      sql`LOWER(${items.sku}) = ${sku.toLowerCase()}`,
    ];
    if (excludeItemId) {
      conditions.push(ne(items.id, excludeItemId));
    }
    const existingSku = await executor
      .select({ id: items.id })
      .from(items)
      .where(and(...conditions))
      .limit(1);

    if (existingSku.length > 0) {
      throw new ConflictError(`SKU "${sku}" sudah digunakan oleh item lain.`);
    }
  }

  if (barcode !== null) {
    const conditions = [
      eq(items.tenantId, tenantId),
      sql`LOWER(${items.barcode}) = ${barcode.toLowerCase()}`,
    ];
    if (excludeItemId) {
      conditions.push(ne(items.id, excludeItemId));
    }
    const existingBarcode = await executor
      .select({ id: items.id })
      .from(items)
      .where(and(...conditions))
      .limit(1);

    if (existingBarcode.length > 0) {
      throw new ConflictError(
        `Barcode "${barcode}" sudah digunakan oleh item lain.`,
      );
    }
  }
}

export async function listUnits(ctx: TenantContext): Promise<UnitDto[]> {
  assertCanViewCatalog(ctx);

  return db
    .select({
      id: units.id,
      tenantId: units.tenantId,
      name: units.name,
      symbol: units.symbol,
      allowDecimal: units.allowDecimal,
      createdAt: units.createdAt,
    })
    .from(units)
    .where(eq(units.tenantId, ctx.tenantId))
    .orderBy(asc(units.name));
}

export async function createUnit(
  ctx: TenantContext,
  input: CreateUnitInput,
): Promise<UnitDto> {
  assertCanManageCatalog(ctx);

  const name = input.name.trim();
  const symbol = input.symbol.trim();
  const unitId = uuidv7();

  try {
    await db.transaction(async (tx) => {
      const duplicate = await tx
        .select({ id: units.id })
        .from(units)
        .where(
          and(
            eq(units.tenantId, ctx.tenantId),
            sql`LOWER(${units.name}) = ${name.toLowerCase()}`,
          ),
        )
        .limit(1);

      if (duplicate.length > 0) {
        throw new ConflictError("Nama satuan sudah terdaftar.");
      }

      await tx.insert(units).values({
        id: unitId,
        tenantId: ctx.tenantId,
        name,
        symbol,
        allowDecimal: input.allowDecimal,
      });

      const actorName = await resolveActorName(tx, ctx);
      await recordAuditLog(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        actorNameSnapshot: actorName,
        action: "unit_created",
        entityType: "unit",
        entityId: unitId,
        beforeValue: null,
        afterValue: {
          name,
          symbol,
          allowDecimal: input.allowDecimal,
        },
      });
    });
  } catch (error) {
    if (isMysqlDuplicateEntryError(error)) {
      throw new ConflictError("Nama satuan sudah terdaftar.");
    }
    throw error;
  }

  const rows = await db
    .select({
      id: units.id,
      tenantId: units.tenantId,
      name: units.name,
      symbol: units.symbol,
      allowDecimal: units.allowDecimal,
      createdAt: units.createdAt,
    })
    .from(units)
    .where(and(eq(units.id, unitId), eq(units.tenantId, ctx.tenantId)))
    .limit(1);

  const created = rows[0];
  if (!created) {
    throw new NotFoundError("Satuan gagal dimuat setelah dibuat.");
  }

  return created;
}

export async function updateUnit(
  ctx: TenantContext,
  unitId: string,
  input: UpdateUnitInput,
): Promise<UnitDto> {
  assertCanManageCatalog(ctx);

  try {
    await db.transaction(async (tx) => {
      const existingRows = await tx
        .select({
          id: units.id,
          tenantId: units.tenantId,
          name: units.name,
          symbol: units.symbol,
          allowDecimal: units.allowDecimal,
        })
        .from(units)
        .where(and(eq(units.id, unitId), eq(units.tenantId, ctx.tenantId)))
        .for("update")
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        throw new NotFoundError("Satuan tidak ditemukan.");
      }
      assertSameTenant(existing.tenantId, ctx);

      const nextName =
        input.name !== undefined ? input.name.trim() : existing.name;
      const nextSymbol =
        input.symbol !== undefined ? input.symbol.trim() : existing.symbol;
      const nextAllowDecimal =
        input.allowDecimal !== undefined
          ? input.allowDecimal
          : existing.allowDecimal;

      const duplicate = await tx
        .select({ id: units.id })
        .from(units)
        .where(
          and(
            eq(units.tenantId, ctx.tenantId),
            ne(units.id, existing.id),
            sql`LOWER(${units.name}) = ${nextName.toLowerCase()}`,
          ),
        )
        .limit(1);

      if (duplicate.length > 0) {
        throw new ConflictError("Nama satuan sudah terdaftar.");
      }

      await tx
        .update(units)
        .set({
          name: nextName,
          symbol: nextSymbol,
          allowDecimal: nextAllowDecimal,
        })
        .where(and(eq(units.id, existing.id), eq(units.tenantId, ctx.tenantId)));

      const actorName = await resolveActorName(tx, ctx);
      await recordAuditLog(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        actorNameSnapshot: actorName,
        action: "unit_updated",
        entityType: "unit",
        entityId: existing.id,
        beforeValue: {
          name: existing.name,
          symbol: existing.symbol,
          allowDecimal: existing.allowDecimal,
        },
        afterValue: {
          name: nextName,
          symbol: nextSymbol,
          allowDecimal: nextAllowDecimal,
        },
      });
    });
  } catch (error) {
    if (isMysqlDuplicateEntryError(error)) {
      throw new ConflictError("Nama satuan sudah terdaftar.");
    }
    throw error;
  }

  const rows = await db
    .select({
      id: units.id,
      tenantId: units.tenantId,
      name: units.name,
      symbol: units.symbol,
      allowDecimal: units.allowDecimal,
      createdAt: units.createdAt,
    })
    .from(units)
    .where(and(eq(units.id, unitId), eq(units.tenantId, ctx.tenantId)))
    .limit(1);

  const updated = rows[0];
  if (!updated) {
    throw new NotFoundError("Satuan tidak ditemukan.");
  }

  return updated;
}

export async function listCategories(
  ctx: TenantContext,
): Promise<CategoryDto[]> {
  assertCanViewCatalog(ctx);

  return db
    .select({
      id: categories.id,
      tenantId: categories.tenantId,
      name: categories.name,
      sortOrder: categories.sortOrder,
      createdAt: categories.createdAt,
    })
    .from(categories)
    .where(eq(categories.tenantId, ctx.tenantId))
    .orderBy(asc(categories.sortOrder), asc(categories.name));
}

export async function createCategory(
  ctx: TenantContext,
  input: CreateCategoryInput,
): Promise<CategoryDto> {
  assertCanManageCatalog(ctx);

  const name = input.name.trim();
  const sortOrder = input.sortOrder ?? 0;
  const categoryId = uuidv7();

  try {
    await db.transaction(async (tx) => {
      const duplicate = await tx
        .select({ id: categories.id })
        .from(categories)
        .where(
          and(
            eq(categories.tenantId, ctx.tenantId),
            sql`LOWER(${categories.name}) = ${name.toLowerCase()}`,
          ),
        )
        .limit(1);

      if (duplicate.length > 0) {
        throw new ConflictError("Nama kategori sudah terdaftar.");
      }

      await tx.insert(categories).values({
        id: categoryId,
        tenantId: ctx.tenantId,
        name,
        sortOrder,
      });

      const actorName = await resolveActorName(tx, ctx);
      await recordAuditLog(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        actorNameSnapshot: actorName,
        action: "category_created",
        entityType: "category",
        entityId: categoryId,
        beforeValue: null,
        afterValue: {
          name,
          sortOrder,
        },
      });
    });
  } catch (error) {
    if (isMysqlDuplicateEntryError(error)) {
      throw new ConflictError("Nama kategori sudah terdaftar.");
    }
    throw error;
  }

  const rows = await db
    .select({
      id: categories.id,
      tenantId: categories.tenantId,
      name: categories.name,
      sortOrder: categories.sortOrder,
      createdAt: categories.createdAt,
    })
    .from(categories)
    .where(
      and(eq(categories.id, categoryId), eq(categories.tenantId, ctx.tenantId)),
    )
    .limit(1);

  const created = rows[0];
  if (!created) {
    throw new NotFoundError("Kategori gagal dimuat setelah dibuat.");
  }

  return created;
}

export async function updateCategory(
  ctx: TenantContext,
  categoryId: string,
  input: UpdateCategoryInput,
): Promise<CategoryDto> {
  assertCanManageCatalog(ctx);

  try {
    await db.transaction(async (tx) => {
      const existingRows = await tx
        .select({
          id: categories.id,
          tenantId: categories.tenantId,
          name: categories.name,
          sortOrder: categories.sortOrder,
        })
        .from(categories)
        .where(
          and(
            eq(categories.id, categoryId),
            eq(categories.tenantId, ctx.tenantId),
          ),
        )
        .for("update")
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        throw new NotFoundError("Kategori tidak ditemukan.");
      }
      assertSameTenant(existing.tenantId, ctx);

      const nextName =
        input.name !== undefined ? input.name.trim() : existing.name;
      const nextSortOrder =
        input.sortOrder !== undefined ? input.sortOrder : existing.sortOrder;

      const duplicate = await tx
        .select({ id: categories.id })
        .from(categories)
        .where(
          and(
            eq(categories.tenantId, ctx.tenantId),
            ne(categories.id, existing.id),
            sql`LOWER(${categories.name}) = ${nextName.toLowerCase()}`,
          ),
        )
        .limit(1);

      if (duplicate.length > 0) {
        throw new ConflictError("Nama kategori sudah terdaftar.");
      }

      await tx
        .update(categories)
        .set({
          name: nextName,
          sortOrder: nextSortOrder,
        })
        .where(
          and(
            eq(categories.id, existing.id),
            eq(categories.tenantId, ctx.tenantId),
          ),
        );

      const actorName = await resolveActorName(tx, ctx);
      await recordAuditLog(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        actorNameSnapshot: actorName,
        action: "category_updated",
        entityType: "category",
        entityId: existing.id,
        beforeValue: {
          name: existing.name,
          sortOrder: existing.sortOrder,
        },
        afterValue: {
          name: nextName,
          sortOrder: nextSortOrder,
        },
      });
    });
  } catch (error) {
    if (isMysqlDuplicateEntryError(error)) {
      throw new ConflictError("Nama kategori sudah terdaftar.");
    }
    throw error;
  }

  const rows = await db
    .select({
      id: categories.id,
      tenantId: categories.tenantId,
      name: categories.name,
      sortOrder: categories.sortOrder,
      createdAt: categories.createdAt,
    })
    .from(categories)
    .where(
      and(eq(categories.id, categoryId), eq(categories.tenantId, ctx.tenantId)),
    )
    .limit(1);

  const updated = rows[0];
  if (!updated) {
    throw new NotFoundError("Kategori tidak ditemukan.");
  }

  return updated;
}

export async function listItems(
  ctx: TenantContext,
  options: ListItemsOptions = {},
): Promise<ItemSummaryDto[]> {
  assertCanViewCatalog(ctx);

  const conditions: Array<SQL<unknown> | undefined> = [];

  if (!options.includeInactive) {
    conditions.push(eq(items.isActive, true));
  }

  if (options.favoriteOnly) {
    conditions.push(eq(items.isFavorite, true));
  }

  if (options.categoryId) {
    conditions.push(eq(items.categoryId, options.categoryId));
  }

  const trimmedSearch = options.search?.trim();
  if (trimmedSearch) {
    const pattern = `%${escapeLikePattern(trimmedSearch)}%`;
    conditions.push(
      or(
        like(items.name, pattern),
        like(items.sku, pattern),
        like(items.barcode, pattern),
      ),
    );
  }

  return queryItemSummaries(db, ctx.tenantId, conditions);
}

export async function getItemDetail(
  ctx: TenantContext,
  itemId: string,
): Promise<ItemDetailDto> {
  assertCanViewCatalog(ctx);

  const item = await getItemSummaryOrThrow(ctx, itemId);

  const historyRows = await db
    .select({
      id: priceHistory.id,
      itemId: priceHistory.itemId,
      oldPrice: priceHistory.oldPrice,
      newPrice: priceHistory.newPrice,
      changedBy: priceHistory.changedBy,
      changedByName: users.name,
      createdAt: priceHistory.createdAt,
    })
    .from(priceHistory)
    .leftJoin(
      users,
      and(
        eq(priceHistory.changedBy, users.id),
        eq(users.tenantId, ctx.tenantId),
      ),
    )
    .where(
      and(
        eq(priceHistory.tenantId, ctx.tenantId),
        eq(priceHistory.itemId, itemId),
      ),
    )
    .orderBy(desc(priceHistory.createdAt), desc(priceHistory.id));

  return {
    ...item,
    unit: {
      id: item.unitId,
      name: item.unitName,
      symbol: item.unitSymbol,
      allowDecimal: item.unitAllowDecimal,
    },
    category:
      item.categoryId && item.categoryName
        ? { id: item.categoryId, name: item.categoryName }
        : null,
    priceHistory: historyRows.map((row) => ({
      id: row.id,
      itemId: row.itemId,
      oldPrice: row.oldPrice,
      newPrice: row.newPrice,
      changedBy: row.changedBy,
      changedByName: row.changedByName ?? null,
      createdAt: row.createdAt,
    })),
  };
}

export async function previewNextAutoSku(
  ctx: TenantContext,
  categoryId?: string | null,
): Promise<{ sku: string; prefix: string }> {
  assertCanManageCatalog(ctx);

  let categoryName: string | null = null;
  const normalizedCategoryId = categoryId?.trim() || null;
  if (normalizedCategoryId !== null) {
    const category = await assertCategoryBelongsToTenant(
      db,
      ctx.tenantId,
      normalizedCategoryId,
    );
    categoryName = category.name;
  }

  const prefix = deriveCategorySkuPrefix(categoryName);
  const sku = await generateNextAutoSku(db, ctx.tenantId, categoryName);
  return { sku, prefix };
}

export async function createItem(
  ctx: TenantContext,
  input: CreateItemInput,
): Promise<ItemSummaryDto> {
  assertCanManageCatalog(ctx);

  const name = input.name.trim();
  const sku = normalizeOptionalCode(input.sku);
  const barcode = normalizeOptionalCode(input.barcode);
  const imageUrl = normalizeOptionalImageUrl(input.imageUrl);
  const categoryId = input.categoryId ?? null;
  const trackStock = input.type === "jasa" ? false : (input.trackStock ?? true);
  const isFavorite = input.isFavorite ?? false;
  const itemId = uuidv7();

  try {
    await db.transaction(async (tx) => {
      await lockTenantForCatalogWrite(tx, ctx.tenantId);

      await assertUnitBelongsToTenant(tx, ctx.tenantId, input.unitId);

      let categoryName: string | null = null;
      if (categoryId !== null) {
        const category = await assertCategoryBelongsToTenant(
          tx,
          ctx.tenantId,
          categoryId,
        );
        categoryName = category.name;
      }

      const resolvedSku =
        sku === null
          ? await generateNextAutoSku(tx, ctx.tenantId, categoryName)
          : sku;

      await assertUniqueItemCodes(tx, ctx.tenantId, resolvedSku, barcode);

      await tx.insert(items).values({
        id: itemId,
        tenantId: ctx.tenantId,
        categoryId,
        unitId: input.unitId,
        type: input.type,
        name,
        sku: resolvedSku,
        barcode,
        imageUrl,
        price: input.price,
        trackStock,
        isFavorite,
        isActive: true,
      });

      await tx.insert(priceHistory).values({
        id: uuidv7(),
        tenantId: ctx.tenantId,
        itemId,
        oldPrice: input.price,
        newPrice: input.price,
        changedBy: ctx.userId,
      });

      const actorName = await resolveActorName(tx, ctx);
      await recordAuditLog(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        actorNameSnapshot: actorName,
        action: "item_created",
        entityType: "item",
        entityId: itemId,
        beforeValue: null,
        afterValue: {
          type: input.type,
          name,
          sku: resolvedSku,
          barcode,
          imageUrl,
          categoryId,
          unitId: input.unitId,
          price: input.price,
          trackStock,
          isFavorite,
          isActive: true,
        },
      });

      await tx.insert(analyticsEvents).values({
        id: uuidv7(),
        tenantId: ctx.tenantId,
        eventName: "item_created",
        properties: {
          type: input.type,
          source: "manual",
        },
      });
    });
  } catch (error) {
    if (isMysqlDuplicateEntryError(error)) {
      throw new ConflictError("SKU atau barcode sudah digunakan oleh item lain.");
    }
    throw error;
  }

  return getItemSummaryOrThrow(ctx, itemId);
}

export async function updateItem(
  ctx: TenantContext,
  itemId: string,
  input: UpdateItemInput,
): Promise<ItemSummaryDto> {
  assertCanManageCatalog(ctx);

  try {
    await db.transaction(async (tx) => {
      if (input.autoGenerateSku === true) {
        // Lock tenant before items to match the tenants -> items lock order
        // used in createItem.
        await lockTenantForCatalogWrite(tx, ctx.tenantId);
      }

      const existingRows = await tx
        .select()
        .from(items)
        .where(and(eq(items.id, itemId), eq(items.tenantId, ctx.tenantId)))
        .for("update")
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        throw new NotFoundError("Item tidak ditemukan.");
      }
      assertSameTenant(existing.tenantId, ctx);

      if (input.unitId !== undefined && input.unitId !== existing.unitId) {
        await assertUnitBelongsToTenant(tx, ctx.tenantId, input.unitId);
      }

      const nextCategoryId =
        input.categoryId !== undefined ? input.categoryId : existing.categoryId;

      let resolvedCategoryName: string | null = null;
      if (input.autoGenerateSku === true) {
        if (nextCategoryId !== null) {
          const category = await assertCategoryBelongsToTenant(
            tx,
            ctx.tenantId,
            nextCategoryId,
          );
          resolvedCategoryName = category.name;
        }
      } else if (
        input.categoryId !== undefined &&
        input.categoryId !== null &&
        input.categoryId !== existing.categoryId
      ) {
        await assertCategoryBelongsToTenant(tx, ctx.tenantId, input.categoryId);
      }

      const nextType = input.type !== undefined ? input.type : existing.type;
      const nextName =
        input.name !== undefined ? input.name.trim() : existing.name;
      const nextSku =
        input.autoGenerateSku === true
          ? await generateNextAutoSku(tx, ctx.tenantId, resolvedCategoryName)
          : input.sku !== undefined
            ? normalizeOptionalCode(input.sku)
            : existing.sku;
      const nextBarcode =
        input.barcode !== undefined
          ? normalizeOptionalCode(input.barcode)
          : existing.barcode;
      const nextImageUrl =
        input.imageUrl !== undefined
          ? normalizeOptionalImageUrl(input.imageUrl)
          : existing.imageUrl;
      const nextUnitId =
        input.unitId !== undefined ? input.unitId : existing.unitId;
      const nextPrice =
        input.price !== undefined ? input.price : existing.price;
      let nextTrackStock =
        input.trackStock !== undefined ? input.trackStock : existing.trackStock;
      if (nextType === "jasa") {
        nextTrackStock = false;
      }
      const nextIsFavorite =
        input.isFavorite !== undefined ? input.isFavorite : existing.isFavorite;
      const nextIsActive =
        input.isActive !== undefined ? input.isActive : existing.isActive;

      await assertUniqueItemCodes(
        tx,
        ctx.tenantId,
        nextSku,
        nextBarcode,
        existing.id,
      );

      await tx
        .update(items)
        .set({
          type: nextType,
          name: nextName,
          sku: nextSku,
          barcode: nextBarcode,
          imageUrl: nextImageUrl,
          categoryId: nextCategoryId,
          unitId: nextUnitId,
          price: nextPrice,
          trackStock: nextTrackStock,
          isFavorite: nextIsFavorite,
          isActive: nextIsActive,
        })
        .where(and(eq(items.id, existing.id), eq(items.tenantId, ctx.tenantId)));

      const actorName = await resolveActorName(tx, ctx);
      const priceChanged = nextPrice !== existing.price;
      const deactivated = existing.isActive && !nextIsActive;
      const nonPriceChanged =
        nextType !== existing.type ||
        nextName !== existing.name ||
        nextSku !== existing.sku ||
        nextBarcode !== existing.barcode ||
        nextImageUrl !== existing.imageUrl ||
        nextCategoryId !== existing.categoryId ||
        nextUnitId !== existing.unitId ||
        nextTrackStock !== existing.trackStock ||
        nextIsFavorite !== existing.isFavorite ||
        nextIsActive !== existing.isActive;

      if (priceChanged) {
        await tx.insert(priceHistory).values({
          id: uuidv7(),
          tenantId: ctx.tenantId,
          itemId: existing.id,
          oldPrice: existing.price,
          newPrice: nextPrice,
          changedBy: ctx.userId,
        });

        await recordAuditLog(tx, {
          tenantId: ctx.tenantId,
          actorId: ctx.userId,
          actorNameSnapshot: actorName,
          action: "item_price_changed",
          entityType: "item",
          entityId: existing.id,
          beforeValue: { price: existing.price },
          afterValue: { price: nextPrice },
        });
      }

      if (deactivated || nonPriceChanged || !priceChanged) {
        await recordAuditLog(tx, {
          tenantId: ctx.tenantId,
          actorId: ctx.userId,
          actorNameSnapshot: actorName,
          action: deactivated ? "item_deactivated" : "item_updated",
          entityType: "item",
          entityId: existing.id,
          beforeValue: {
            type: existing.type,
            name: existing.name,
            sku: existing.sku,
            barcode: existing.barcode,
            imageUrl: existing.imageUrl,
            categoryId: existing.categoryId,
            unitId: existing.unitId,
            trackStock: existing.trackStock,
            isFavorite: existing.isFavorite,
            isActive: existing.isActive,
          },
          afterValue: {
            type: nextType,
            name: nextName,
            sku: nextSku,
            barcode: nextBarcode,
            imageUrl: nextImageUrl,
            categoryId: nextCategoryId,
            unitId: nextUnitId,
            trackStock: nextTrackStock,
            isFavorite: nextIsFavorite,
            isActive: nextIsActive,
          },
        });
      }
    });
  } catch (error) {
    if (isMysqlDuplicateEntryError(error)) {
      throw new ConflictError("SKU atau barcode sudah digunakan oleh item lain.");
    }
    throw error;
  }

  return getItemSummaryOrThrow(ctx, itemId);
}

export async function assertItemExistsForTenant(
  ctx: TenantContext,
  itemId: string,
  options: { requireActive?: boolean } = {},
): Promise<{ id: string; isActive: boolean; imageUrl: string | null }> {
  assertCanViewCatalog(ctx);

  const conditions: Array<SQL<unknown> | undefined> = [
    eq(items.id, itemId),
    eq(items.tenantId, ctx.tenantId),
  ];
  if (options.requireActive) {
    conditions.push(eq(items.isActive, true));
  }

  const rows = await db
    .select({
      id: items.id,
      isActive: items.isActive,
      imageUrl: items.imageUrl,
    })
    .from(items)
    .where(and(...conditions))
    .limit(1);

  const existing = rows[0];
  if (!existing) {
    throw new NotFoundError("Item tidak ditemukan.");
  }
  return existing;
}

export async function updateItemImageUrl(
  ctx: TenantContext,
  itemId: string,
  imageUrl: string | null,
): Promise<{ id: string; imageUrl: string | null }> {
  assertCanManageCatalog(ctx);
  const nextImageUrl = normalizeOptionalImageUrl(imageUrl);

  await db.transaction(async (tx) => {
    const existingRows = await tx
      .select({
        id: items.id,
        tenantId: items.tenantId,
        isActive: items.isActive,
        imageUrl: items.imageUrl,
      })
      .from(items)
      .where(and(eq(items.id, itemId), eq(items.tenantId, ctx.tenantId)))
      .for("update")
      .limit(1);

    const existing = existingRows[0];
    if (!existing || !existing.isActive) {
      throw new NotFoundError("Item tidak ditemukan.");
    }
    assertSameTenant(existing.tenantId, ctx);

    await tx
      .update(items)
      .set({ imageUrl: nextImageUrl })
      .where(and(eq(items.id, existing.id), eq(items.tenantId, ctx.tenantId)));

    const actorName = await resolveActorName(tx, ctx);
    await recordAuditLog(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorNameSnapshot: actorName,
      action: "item_updated",
      entityType: "item",
      entityId: existing.id,
      beforeValue: { imageUrl: existing.imageUrl },
      afterValue: { imageUrl: nextImageUrl },
    });
  });

  return { id: itemId, imageUrl: nextImageUrl };
}
