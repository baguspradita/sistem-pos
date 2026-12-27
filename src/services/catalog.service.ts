import { and, asc, desc, eq, like, ne, or, sql, type SQL } from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { db } from "@/db";
import {
  analyticsEvents,
  categories,
  items,
  priceHistory,
  stockLevels,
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
import { parseCsvRows } from "@/lib/csv/catalog-csv";
import { isMysqlDuplicateEntryError } from "@/lib/db/errors";
import { escapeLikePattern } from "@/lib/sql-utils";
import {
  isSafeItemImageUrl,
  MAX_ITEM_PRICE,
  type CreateCategoryInput,
  type CreateItemInput,
  type CreateUnitInput,
  type ImportItemsCsvInput,
  type UpdateCategoryInput,
  type UpdateItemInput,
  type UpdateUnitInput,
} from "@/lib/validators/catalog";
import { recordAuditLog, type DbExecutor } from "./audit.service";
import { assertSameTenant, type TenantContext } from "./tenant-context";

const MAX_IMPORT_ROWS = 5000;
const IMPORT_BATCH_SIZE = 500;
const MAX_PREVIEW_ROWS = 100;
const MAX_CATEGORY_NAME_LENGTH = 80;
const MAX_ITEM_NAME_LENGTH = 160;
const MAX_CODE_LENGTH = 64;

const REQUIRED_CSV_HEADERS = ["nama", "tipe", "satuan", "harga_jual"] as const;
const CSV_TRUTHY_VALUES = new Set(["ya", "y", "true", "1"]);
const CSV_FALSY_VALUES = new Set(["tidak", "t", "false", "0"]);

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

export interface CsvImportError {
  row: number;
  field?: string;
  message: string;
}

export interface CsvImportPreviewRow {
  row: number;
  name: string;
  type: ItemType;
  unitId: string;
  unitName: string;
  categoryName: string | null;
  sku: string | null;
  barcode: string | null;
  price: number;
  trackStock: boolean;
  isFavorite: boolean;
}

export interface CsvImportResult {
  dryRun: boolean;
  totalRows: number;
  validCount: number;
  errorCount: number;
  importedCount: number;
  createdCategoriesCount: number;
  errors: CsvImportError[];
  preview: CsvImportPreviewRow[];
}

export class CsvImportValidationError extends ValidationError {
  public readonly importResult: CsvImportResult;

  constructor(importResult: CsvImportResult) {
    super(
      `Impor CSV gagal: ditemukan ${importResult.errorCount} kesalahan validasi.`,
      buildCsvValidationDetails(importResult.errors),
    );
    this.importResult = importResult;
  }
}

interface StagedCsvItemRow extends CsvImportPreviewRow {
  categoryKey: string | null;
}

type HeaderIndexMap = Record<
  | "nama"
  | "tipe"
  | "satuan"
  | "kategori"
  | "sku"
  | "barcode"
  | "harga_jual"
  | "lacak_stok"
  | "favorit",
  number | undefined
>;

function buildCsvValidationDetails(
  errors: readonly CsvImportError[],
): Record<string, string[]> {
  const details: Record<string, string[]> = {};
  for (const err of errors) {
    const key = err.field ? `baris_${err.row}.${err.field}` : `baris_${err.row}`;
    if (!details[key]) {
      details[key] = [];
    }
    details[key].push(err.message);
  }
  return details;
}

function assertCanViewCatalog(ctx: TenantContext): void {
  if (!canAccess(ctx.role, "items:view")) {
    throw new ForbiddenError();
  }
}

function assertCanManageCatalog(ctx: TenantContext): void {
  if (ctx.role !== "owner" && ctx.role !== "manager") {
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

  return rows[0]?.name ?? (ctx.role === "owner" ? "Pemilik" : "Manajer");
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
): Promise<void> {
  const rows = await executor
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.id, categoryId), eq(categories.tenantId, tenantId)))
    .limit(1);

  if (rows.length === 0) {
    throw new ValidationError(
      "Kategori tidak ditemukan atau bukan milik usaha Anda.",
      { categoryId: ["Kategori tidak ditemukan atau bukan milik usaha Anda."] },
    );
  }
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
      await assertUnitBelongsToTenant(tx, ctx.tenantId, input.unitId);

      if (categoryId !== null) {
        await assertCategoryBelongsToTenant(tx, ctx.tenantId, categoryId);
      }

      await assertUniqueItemCodes(tx, ctx.tenantId, sku, barcode);

      await tx.insert(items).values({
        id: itemId,
        tenantId: ctx.tenantId,
        categoryId,
        unitId: input.unitId,
        type: input.type,
        name,
        sku,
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
          sku,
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

      if (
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
        input.sku !== undefined ? normalizeOptionalCode(input.sku) : existing.sku;
      const nextBarcode =
        input.barcode !== undefined
          ? normalizeOptionalCode(input.barcode)
          : existing.barcode;
      const nextImageUrl =
        input.imageUrl !== undefined
          ? normalizeOptionalImageUrl(input.imageUrl)
          : existing.imageUrl;
      const nextCategoryId =
        input.categoryId !== undefined ? input.categoryId : existing.categoryId;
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

function parseCsvBooleanCell(
  raw: string,
  defaultValue: boolean,
  fieldLabel: string,
): { ok: true; value: boolean } | { ok: false; message: string } {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "") {
    return { ok: true, value: defaultValue };
  }
  if (CSV_TRUTHY_VALUES.has(normalized)) {
    return { ok: true, value: true };
  }
  if (CSV_FALSY_VALUES.has(normalized)) {
    return { ok: true, value: false };
  }
  return {
    ok: false,
    message: `Nilai ${fieldLabel} tidak valid ("${raw}"). Gunakan ya/tidak atau true/false.`,
  };
}

function parseCsvPriceCell(
  raw: string,
): { ok: true; value: number } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, message: "Harga jual wajib diisi." };
  }
  if (!/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      message: `Harga jual "${trimmed}" harus berupa bilangan bulat tanpa titik/koma.`,
    };
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_ITEM_PRICE) {
    return {
      ok: false,
      message: "Harga jual harus antara Rp 0 hingga Rp 1.000.000.000.",
    };
  }
  return { ok: true, value: parsed };
}

function resolveCsvHeaderIndices(headerRow: string[]): {
  indices: HeaderIndexMap;
  errors: CsvImportError[];
} {
  const indexByHeader = new Map<string, number>();
  const errors: CsvImportError[] = [];

  headerRow.forEach((rawHeader, idx) => {
    const normalized = rawHeader.trim().toLowerCase();
    if (normalized && !indexByHeader.has(normalized)) {
      indexByHeader.set(normalized, idx);
    }
  });

  for (const requiredHeader of REQUIRED_CSV_HEADERS) {
    if (!indexByHeader.has(requiredHeader)) {
      errors.push({
        row: 1,
        field: requiredHeader,
        message: `Kolom wajib "${requiredHeader}" tidak ditemukan di header CSV.`,
      });
    }
  }

  return {
    indices: {
      nama: indexByHeader.get("nama"),
      tipe: indexByHeader.get("tipe"),
      satuan: indexByHeader.get("satuan"),
      kategori: indexByHeader.get("kategori"),
      sku: indexByHeader.get("sku"),
      barcode: indexByHeader.get("barcode"),
      harga_jual: indexByHeader.get("harga_jual"),
      lacak_stok: indexByHeader.get("lacak_stok"),
      favorit: indexByHeader.get("favorit"),
    },
    errors,
  };
}

function readCsvCell(row: string[], index: number | undefined): string {
  if (index === undefined) {
    return "";
  }
  return (row[index] ?? "").trim();
}

function validateCsvCodeField(
  rawCode: string,
  field: "sku" | "barcode",
  label: string,
  rowNumber: number,
  existingSet: Set<string>,
  seenInFile: Map<string, number>,
  pushError: (field: string | undefined, message: string) => void,
): string | null {
  if (!rawCode) {
    return null;
  }
  if (rawCode.length > MAX_CODE_LENGTH) {
    pushError(field, `${label} maksimal ${MAX_CODE_LENGTH} karakter.`);
    return null;
  }

  const key = rawCode.toLowerCase();
  if (existingSet.has(key)) {
    pushError(field, `${label} "${rawCode}" sudah terdaftar di katalog.`);
    return rawCode;
  }

  const firstRow = seenInFile.get(key);
  if (firstRow !== undefined) {
    pushError(field, `${label} "${rawCode}" duplikat dengan baris ${firstRow}.`);
    return rawCode;
  }

  seenInFile.set(key, rowNumber);
  return rawCode;
}

interface CsvValidationLookup {
  unitByName: Map<string, { id: string; name: string }>;
  unitBySymbol: Map<string, { id: string; name: string }>;
  existingSkus: Set<string>;
  existingBarcodes: Set<string>;
  seenSkusInFile: Map<string, number>;
  seenBarcodesInFile: Map<string, number>;
}

function validateSingleCsvRow(
  rowNumber: number,
  cells: string[],
  headerLength: number,
  indices: HeaderIndexMap,
  lookup: CsvValidationLookup,
  errors: CsvImportError[],
): StagedCsvItemRow | null {
  let rowHasError = false;
  const pushRowError = (field: string | undefined, message: string) => {
    rowHasError = true;
    errors.push({ row: rowNumber, field, message });
  };

  if (cells.length > headerLength) {
    pushRowError(
      undefined,
      "Jumlah kolom melebihi header CSV. Periksa apakah terdapat koma yang tidak diapit tanda kutip.",
    );
    return null;
  }

  const name = readCsvCell(cells, indices.nama);
  if (!name) {
    pushRowError("nama", "Nama item wajib diisi.");
  } else if (name.length > MAX_ITEM_NAME_LENGTH) {
    pushRowError(
      "nama",
      `Nama item maksimal ${MAX_ITEM_NAME_LENGTH} karakter.`,
    );
  }

  const rawType = readCsvCell(cells, indices.tipe).toLowerCase();
  let type: ItemType = "barang";
  if (rawType === "barang" || rawType === "jasa") {
    type = rawType;
  } else {
    pushRowError("tipe", 'Tipe item harus "barang" atau "jasa".');
  }

  const rawUnit = readCsvCell(cells, indices.satuan);
  const unitKey = rawUnit.toLowerCase();
  const matchedUnit =
    lookup.unitByName.get(unitKey) ?? lookup.unitBySymbol.get(unitKey);
  if (!rawUnit) {
    pushRowError("satuan", "Satuan item wajib diisi.");
  } else if (!matchedUnit) {
    pushRowError(
      "satuan",
      `Satuan "${rawUnit}" tidak ditemukan pada daftar satuan usaha Anda.`,
    );
  }

  const rawCategory = readCsvCell(cells, indices.kategori);
  let categoryName: string | null = null;
  let categoryKey: string | null = null;
  if (rawCategory) {
    if (rawCategory.length > MAX_CATEGORY_NAME_LENGTH) {
      pushRowError(
        "kategori",
        `Nama kategori maksimal ${MAX_CATEGORY_NAME_LENGTH} karakter.`,
      );
    } else {
      categoryName = rawCategory;
      categoryKey = rawCategory.toLowerCase();
    }
  }

  const sku = validateCsvCodeField(
    readCsvCell(cells, indices.sku),
    "sku",
    "SKU",
    rowNumber,
    lookup.existingSkus,
    lookup.seenSkusInFile,
    pushRowError,
  );
  const barcode = validateCsvCodeField(
    readCsvCell(cells, indices.barcode),
    "barcode",
    "Barcode",
    rowNumber,
    lookup.existingBarcodes,
    lookup.seenBarcodesInFile,
    pushRowError,
  );

  const priceResult = parseCsvPriceCell(readCsvCell(cells, indices.harga_jual));
  if (!priceResult.ok) {
    pushRowError("harga_jual", priceResult.message);
  }

  const defaultTrackStock = type === "jasa" ? false : true;
  const trackStockResult = parseCsvBooleanCell(
    readCsvCell(cells, indices.lacak_stok),
    defaultTrackStock,
    "lacak_stok",
  );
  if (!trackStockResult.ok) {
    pushRowError("lacak_stok", trackStockResult.message);
  }

  const favoriteResult = parseCsvBooleanCell(
    readCsvCell(cells, indices.favorit),
    false,
    "favorit",
  );
  if (!favoriteResult.ok) {
    pushRowError("favorit", favoriteResult.message);
  }

  if (
    rowHasError ||
    !matchedUnit ||
    !priceResult.ok ||
    !trackStockResult.ok ||
    !favoriteResult.ok
  ) {
    return null;
  }

  return {
    row: rowNumber,
    name,
    type,
    unitId: matchedUnit.id,
    unitName: matchedUnit.name,
    categoryName,
    categoryKey,
    sku,
    barcode,
    price: priceResult.value,
    trackStock: type === "jasa" ? false : trackStockResult.value,
    isFavorite: favoriteResult.value,
  };
}

async function validateCsvDataRows(
  tenantId: string,
  headerLength: number,
  indices: HeaderIndexMap,
  nonEmptyDataRows: Array<{ rowNumber: number; cells: string[] }>,
  errors: CsvImportError[],
): Promise<StagedCsvItemRow[]> {
  const [tenantUnits, existingItemCodes] = await Promise.all([
    db
      .select({
        id: units.id,
        name: units.name,
        symbol: units.symbol,
      })
      .from(units)
      .where(eq(units.tenantId, tenantId)),
    db
      .select({
        sku: items.sku,
        barcode: items.barcode,
      })
      .from(items)
      .where(eq(items.tenantId, tenantId)),
  ]);

  const unitByName = new Map<string, { id: string; name: string }>();
  const unitBySymbol = new Map<string, { id: string; name: string }>();
  for (const unit of tenantUnits) {
    unitByName.set(unit.name.trim().toLowerCase(), {
      id: unit.id,
      name: unit.name,
    });
    unitBySymbol.set(unit.symbol.trim().toLowerCase(), {
      id: unit.id,
      name: unit.name,
    });
  }

  const existingSkus = new Set<string>();
  const existingBarcodes = new Set<string>();
  for (const row of existingItemCodes) {
    if (row.sku) {
      existingSkus.add(row.sku.trim().toLowerCase());
    }
    if (row.barcode) {
      existingBarcodes.add(row.barcode.trim().toLowerCase());
    }
  }

  const lookup: CsvValidationLookup = {
    unitByName,
    unitBySymbol,
    existingSkus,
    existingBarcodes,
    seenSkusInFile: new Map<string, number>(),
    seenBarcodesInFile: new Map<string, number>(),
  };

  const stagedRows: StagedCsvItemRow[] = [];
  for (const { rowNumber, cells } of nonEmptyDataRows) {
    const staged = validateSingleCsvRow(
      rowNumber,
      cells,
      headerLength,
      indices,
      lookup,
      errors,
    );
    if (staged) {
      stagedRows.push(staged);
    }
  }

  return stagedRows;
}

async function commitCsvImportTransaction(
  ctx: TenantContext,
  totalRows: number,
  stagedRows: StagedCsvItemRow[],
  preview: CsvImportPreviewRow[],
): Promise<number> {
  let createdCategoriesCount = 0;

  try {
    await db.transaction(async (tx) => {
      // Re-verify codes inside the transaction to prevent concurrent duplicates.
      const currentCodes = await tx
        .select({ sku: items.sku, barcode: items.barcode })
        .from(items)
        .where(eq(items.tenantId, ctx.tenantId));

      const txExistingSkus = new Set<string>();
      const txExistingBarcodes = new Set<string>();
      for (const row of currentCodes) {
        if (row.sku) {
          txExistingSkus.add(row.sku.trim().toLowerCase());
        }
        if (row.barcode) {
          txExistingBarcodes.add(row.barcode.trim().toLowerCase());
        }
      }

      const concurrentErrors: CsvImportError[] = [];
      for (const staged of stagedRows) {
        if (staged.sku && txExistingSkus.has(staged.sku.toLowerCase())) {
          concurrentErrors.push({
            row: staged.row,
            field: "sku",
            message: `SKU "${staged.sku}" sudah terdaftar di katalog.`,
          });
        }
        if (
          staged.barcode &&
          txExistingBarcodes.has(staged.barcode.toLowerCase())
        ) {
          concurrentErrors.push({
            row: staged.row,
            field: "barcode",
            message: `Barcode "${staged.barcode}" sudah terdaftar di katalog.`,
          });
        }
      }

      if (concurrentErrors.length > 0) {
        throw new CsvImportValidationError({
          dryRun: false,
          totalRows,
          validCount: stagedRows.length - concurrentErrors.length,
          errorCount: concurrentErrors.length,
          importedCount: 0,
          createdCategoriesCount: 0,
          errors: concurrentErrors,
          preview,
        });
      }

      const existingCategories = await tx
        .select({
          id: categories.id,
          name: categories.name,
          sortOrder: categories.sortOrder,
        })
        .from(categories)
        .where(eq(categories.tenantId, ctx.tenantId));

      const categoryIdByLower = new Map<string, string>();
      let maxSortOrder = 0;
      for (const cat of existingCategories) {
        categoryIdByLower.set(cat.name.trim().toLowerCase(), cat.id);
        if (cat.sortOrder > maxSortOrder) {
          maxSortOrder = cat.sortOrder;
        }
      }

      const newCategoriesToInsert: Array<{
        id: string;
        tenantId: string;
        name: string;
        sortOrder: number;
      }> = [];

      for (const staged of stagedRows) {
        if (
          staged.categoryKey &&
          staged.categoryName &&
          !categoryIdByLower.has(staged.categoryKey)
        ) {
          const newCatId = uuidv7();
          maxSortOrder += 1;
          categoryIdByLower.set(staged.categoryKey, newCatId);
          newCategoriesToInsert.push({
            id: newCatId,
            tenantId: ctx.tenantId,
            name: staged.categoryName.slice(0, MAX_CATEGORY_NAME_LENGTH),
            sortOrder: maxSortOrder,
          });
        }
      }

      if (newCategoriesToInsert.length > 0) {
        await tx.insert(categories).values(newCategoriesToInsert);
        createdCategoriesCount = newCategoriesToInsert.length;
      }

      const itemIds: string[] = [];
      const itemsToInsert = stagedRows.map((staged) => {
        const id = uuidv7();
        itemIds.push(id);
        return {
          id,
          tenantId: ctx.tenantId,
          categoryId: staged.categoryKey
            ? (categoryIdByLower.get(staged.categoryKey) ?? null)
            : null,
          unitId: staged.unitId,
          type: staged.type,
          name: staged.name,
          sku: staged.sku,
          barcode: staged.barcode,
          price: staged.price,
          trackStock: staged.trackStock,
          isFavorite: staged.isFavorite,
          isActive: true,
        };
      });

      const priceHistoryToInsert = stagedRows.map((staged, index) => ({
        id: uuidv7(),
        tenantId: ctx.tenantId,
        itemId: itemIds[index]!,
        oldPrice: staged.price,
        newPrice: staged.price,
        changedBy: ctx.userId,
      }));

      for (
        let offset = 0;
        offset < itemsToInsert.length;
        offset += IMPORT_BATCH_SIZE
      ) {
        await tx
          .insert(items)
          .values(itemsToInsert.slice(offset, offset + IMPORT_BATCH_SIZE));
        await tx
          .insert(priceHistory)
          .values(
            priceHistoryToInsert.slice(offset, offset + IMPORT_BATCH_SIZE),
          );
      }

      const importBatchId = uuidv7();
      const actorName = await resolveActorName(tx, ctx);

      await recordAuditLog(tx, {
        tenantId: ctx.tenantId,
        actorId: ctx.userId,
        actorNameSnapshot: actorName,
        action: "items_imported",
        entityType: "item",
        entityId: importBatchId,
        beforeValue: null,
        afterValue: {
          importedCount: stagedRows.length,
          createdCategoriesCount,
          itemIds: itemIds.slice(0, 50),
        },
      });

      await tx.insert(analyticsEvents).values({
        id: uuidv7(),
        tenantId: ctx.tenantId,
        eventName: "item_created",
        properties: {
          source: "import",
          count: stagedRows.length,
        },
      });
    });
  } catch (error) {
    if (isMysqlDuplicateEntryError(error)) {
      throw new ConflictError(
        "Terjadi duplikasi data (kategori/SKU/barcode) saat impor CSV.",
      );
    }
    throw error;
  }

  return createdCategoriesCount;
}

export async function importItemsFromCsv(
  ctx: TenantContext,
  input: ImportItemsCsvInput,
): Promise<CsvImportResult> {
  assertCanManageCatalog(ctx);
  const dryRun = input.dryRun ?? false;

  let parsedRows: string[][];
  try {
    parsedRows = parseCsvRows(input.csvText);
  } catch (error) {
    if (error instanceof ValidationError) {
      const result: CsvImportResult = {
        dryRun,
        totalRows: 0,
        validCount: 0,
        errorCount: 1,
        importedCount: 0,
        createdCategoriesCount: 0,
        errors: [{ row: 1, message: error.message }],
        preview: [],
      };
      if (dryRun) {
        return result;
      }
      throw new CsvImportValidationError(result);
    }
    throw error;
  }

  const headerRowIndex = parsedRows.findIndex((row) =>
    row.some((cell) => cell.trim().length > 0),
  );

  if (headerRowIndex === -1) {
    const result: CsvImportResult = {
      dryRun,
      totalRows: 0,
      validCount: 0,
      errorCount: 1,
      importedCount: 0,
      createdCategoriesCount: 0,
      errors: [{ row: 1, message: "File CSV tidak memiliki baris header." }],
      preview: [],
    };
    if (dryRun) {
      return result;
    }
    throw new CsvImportValidationError(result);
  }

  const headerRow = parsedRows[headerRowIndex]!;
  const { indices, errors } = resolveCsvHeaderIndices(headerRow);

  const nonEmptyDataRows: Array<{ rowNumber: number; cells: string[] }> = [];
  for (let i = headerRowIndex + 1; i < parsedRows.length; i++) {
    const cells = parsedRows[i]!;
    if (cells.every((cell) => cell.trim() === "")) {
      continue;
    }
    nonEmptyDataRows.push({ rowNumber: i + 1, cells });
  }

  if (nonEmptyDataRows.length === 0 && errors.length === 0) {
    errors.push({
      row: headerRowIndex + 1,
      message: "File CSV tidak memiliki baris data item.",
    });
  }

  if (nonEmptyDataRows.length > MAX_IMPORT_ROWS) {
    errors.push({
      row: 1,
      message: `Maksimal ${MAX_IMPORT_ROWS} baris item dalam satu kali impor CSV.`,
    });
  }

  const canValidateRows =
    errors.length === 0 &&
    nonEmptyDataRows.length > 0 &&
    nonEmptyDataRows.length <= MAX_IMPORT_ROWS;

  const stagedRows = canValidateRows
    ? await validateCsvDataRows(
        ctx.tenantId,
        headerRow.length,
        indices,
        nonEmptyDataRows,
        errors,
      )
    : [];

  const preview: CsvImportPreviewRow[] = stagedRows
    .slice(0, MAX_PREVIEW_ROWS)
    .map((row) => ({
      row: row.row,
      name: row.name,
      type: row.type,
      unitId: row.unitId,
      unitName: row.unitName,
      categoryName: row.categoryName,
      sku: row.sku,
      barcode: row.barcode,
      price: row.price,
      trackStock: row.trackStock,
      isFavorite: row.isFavorite,
    }));

  if (dryRun) {
    return {
      dryRun: true,
      totalRows: nonEmptyDataRows.length,
      validCount: stagedRows.length,
      errorCount: errors.length,
      importedCount: 0,
      createdCategoriesCount: 0,
      errors,
      preview,
    };
  }

  if (errors.length > 0) {
    throw new CsvImportValidationError({
      dryRun: false,
      totalRows: nonEmptyDataRows.length,
      validCount: stagedRows.length,
      errorCount: errors.length,
      importedCount: 0,
      createdCategoriesCount: 0,
      errors,
      preview,
    });
  }

  const createdCategoriesCount = await commitCsvImportTransaction(
    ctx,
    nonEmptyDataRows.length,
    stagedRows,
    preview,
  );

  return {
    dryRun: false,
    totalRows: nonEmptyDataRows.length,
    validCount: stagedRows.length,
    errorCount: 0,
    importedCount: stagedRows.length,
    createdCategoriesCount,
    errors: [],
    preview,
  };
}
