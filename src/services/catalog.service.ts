/**
 * @file catalog.service.ts
 * Layanan manajemen katalog produk dan jasa: satuan (`units`), kategori (`categories`),
 * item barang/jasa (`items`), riwayat harga (`price_history`), dan URL foto item.
 *
 * Arsitektur berlapis:
 * Route/Action -> Validator Zod (`@/lib/validators/catalog`) -> `catalog.service.ts`
 *   -> Drizzle ORM (`db` atau `tx`) -> MySQL, disertai pencatatan `audit_logs`
 *   dan `analytics_events` untuk setiap mutasi penting.
 *
 * Jaminan keamanan dan integritas data:
 * 1. RBAC: baca katalog memakai izin `items:view` (`owner` dan `cashier`),
 *    sedangkan seluruh mutasi dan pratinjau SKU otomatis khusus role `owner`.
 * 2. Isolasi multi-tenant: setiap query wajib memfilter `tenantId`, ditambah validasi
 *    `assertSameTenant` serta pengecekan kepemilikan FK (`unitId`, `categoryId`).
 * 3. Transaksi atomik (`db.transaction`): semua mutasi master, riwayat harga, audit log,
 *    dan analytics berhasil atau gagal secara bersamaan.
 * 4. Concurrency dan anti-deadlock: `createItem` dan `updateItem` (saat `autoGenerateSku`)
 *    mengunci baris `tenants` terlebih dahulu sebelum `items` (`tenants -> items`)
 *    guna menserialisasi urutan SKU otomatis dan mencegah deadlock lintas transaksi.
 * 5. Penanganan error DB: error duplikat MySQL (`isMysqlDuplicateEntryError`,
 *    `ER_DUP_ENTRY` / errno `1062`) diterjemahkan menjadi `ConflictError` yang ramah pengguna.
 */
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

/**
 * Data transfer object untuk satuan ukur item (mis. Pcs, Kg, Liter).
 */
export interface UnitDto {
  /** ID unik satuan (UUIDv7). */
  id: string;
  /** ID tenant pemilik satuan. */
  tenantId: string;
  /** Nama lengkap satuan (unik per tenant, case-insensitive). */
  name: string;
  /** Singkatan/simbol satuan yang tampil pada struk dan UI kasir. */
  symbol: string;
  /** Menentukan apakah item bersatuan ini boleh dijual dalam kuantitas pecahan/desimal. */
  allowDecimal: boolean;
  /** Waktu pembuatan satuan. */
  createdAt: Date;
}

/**
 * Data transfer object untuk kategori pengelompokan item katalog.
 */
export interface CategoryDto {
  /** ID unik kategori (UUIDv7). */
  id: string;
  /** ID tenant pemilik kategori. */
  tenantId: string;
  /** Nama kategori (unik per tenant, case-insensitive). */
  name: string;
  /** Urutan tampilan kategori di kasir dan katalog (angka kecil tampil lebih awal). */
  sortOrder: number;
  /** Waktu pembuatan kategori. */
  createdAt: Date;
}

/**
 * Ringkasan item katalog hasil join dengan satuan, kategori, dan total stok gabungan.
 */
export interface ItemSummaryDto {
  /** ID unik item (UUIDv7). */
  id: string;
  /** ID tenant pemilik item. */
  tenantId: string;
  /** ID kategori item, atau `null` bila belum dikelompokkan. */
  categoryId: string | null;
  /** Nama kategori hasil left join, atau `null` bila tidak berkategori. */
  categoryName: string | null;
  /** ID satuan item. */
  unitId: string;
  /** Nama satuan item hasil inner join. */
  unitName: string;
  /** Simbol satuan item hasil inner join. */
  unitSymbol: string;
  /** Penanda apakah satuan item mengizinkan kuantitas desimal. */
  unitAllowDecimal: boolean;
  /** Jenis item: barang fisik (`barang`) atau layanan (`jasa`). */
  type: ItemType;
  /** Nama item yang tampil di katalog dan struk. */
  name: string;
  /** Kode SKU unik per tenant (otomatis atau manual), atau `null`. */
  sku: string | null;
  /** Kode barcode unik per tenant, atau `null`. */
  barcode: string | null;
  /** URL foto item yang sudah tervalidasi aman, atau `null`. */
  imageUrl: string | null;
  /** Harga jual aktif item (dalam rupiah bulat). */
  price: number;
  /** Apakah perubahan stok item ini dilacak (selalu `false` untuk tipe `jasa`). */
  trackStock: boolean;
  /** Penanda item favorit agar diprioritaskan di bagian atas daftar kasir. */
  isFavorite: boolean;
  /** Status aktif item; item nonaktif disembunyikan dari daftar default. */
  isActive: boolean;
  /** Akumulasi saldo stok item di seluruh outlet milik tenant. */
  stockTotal: number;
  /** Waktu pembuatan item. */
  createdAt: Date;
  /** Waktu pembaruan terakhir item. */
  updatedAt: Date;
}

/**
 * Satu entri riwayat perubahan harga jual suatu item.
 */
export interface PriceHistoryEntryDto {
  /** ID unik entri riwayat harga (UUIDv7). */
  id: string;
  /** ID item yang harganya dicatat. */
  itemId: string;
  /** Harga sebelum perubahan (pada saat pembuatan item, sama dengan `newPrice`). */
  oldPrice: number;
  /** Harga setelah perubahan. */
  newPrice: number;
  /** ID pengguna yang mengubah harga, atau `null` bila akun sudah dihapus. */
  changedBy: string | null;
  /** Nama pengguna pengubah harga hasil left join, atau `null`. */
  changedByName: string | null;
  /** Waktu perubahan harga dicatat. */
  createdAt: Date;
}

/**
 * Detail lengkap satu item katalog beserta objek satuan, kategori, dan riwayat harga.
 */
export interface ItemDetailDto extends ItemSummaryDto {
  /** Objek ringkas satuan agar konsumen detail tidak perlu memetakan field datar. */
  unit: {
    id: string;
    name: string;
    symbol: string;
    allowDecimal: boolean;
  };
  /** Objek ringkas kategori, atau `null` bila item tidak berkategori. */
  category: {
    id: string;
    name: string;
  } | null;
  /** Daftar riwayat harga terurut dari yang paling baru. */
  priceHistory: PriceHistoryEntryDto[];
}

/**
 * Opsi filter pencarian untuk fungsi `listItems`.
 */
export interface ListItemsOptions {
  /** Kata kunci pencarian parsial pada nama, SKU, atau barcode. */
  search?: string;
  /** Filter berdasarkan ID kategori tertentu. */
  categoryId?: string;
  /** Bila `true`, item nonaktif (`isActive = false`) ikut ditampilkan. */
  includeInactive?: boolean;
  /** Bila `true`, hanya mengembalikan item yang ditandai favorit. */
  favoriteOnly?: boolean;
}

/**
 * Memastikan role pengguna memiliki izin baca katalog (`items:view`).
 *
 * @param ctx Konteks tenant dan role pengguna aktif.
 * @throws {ForbiddenError} Jika role tidak diizinkan melihat katalog.
 */
function assertCanViewCatalog(ctx: TenantContext): void {
  if (!canAccess(ctx.role, "items:view")) {
    throw new ForbiddenError();
  }
}

/**
 * Memastikan hanya `owner` yang boleh melakukan operasi tulis katalog atau pratinjau SKU.
 *
 * @param ctx Konteks tenant dan role pengguna aktif.
 * @throws {ForbiddenError} Jika role bukan `owner`.
 */
function assertCanManageCatalog(ctx: TenantContext): void {
  if (ctx.role !== "owner") {
    throw new ForbiddenError();
  }
}

/**
 * Mengambil nama pengguna pelaku aksi sebagai snapshot untuk `audit_logs`.
 * Query tetap difilter `tenantId` agar isolasi multi-tenant terjaga.
 *
 * @param txOrDb Executor Drizzle (`db` atau `tx`).
 * @param ctx Konteks tenant pengguna aktif.
 * @returns Nama pengguna, atau fallback `"Pemilik"` jika baris tidak ditemukan.
 */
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

/**
 * Menormalisasi kode opsional (SKU atau barcode).
 * String kosong atau hanya spasi diubah menjadi `null` agar beberapa item tanpa kode
 * tidak saling bentrok pada validasi keunikan.
 *
 * @param value Nilai mentah dari input pengguna.
 * @returns String ter-trim jika berisi karakter, atau `null`.
 */
function normalizeOptionalCode(
  value: string | null | undefined,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Menormalisasi dan memvalidasi URL foto item terhadap allowlist keamanan (`isSafeItemImageUrl`).
 * Mencegah penyimpanan skema berbahaya (mis. `javascript:`) atau path lokal tidak sah.
 *
 * @param value URL foto opsional dari input pengguna.
 * @returns URL ter-trim yang aman, atau `null` jika kosong.
 * @throws {ValidationError} Jika format atau sumber URL foto tidak termasuk allowlist.
 */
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

/**
 * Memetakan satu baris mentah hasil join Drizzle menjadi `ItemSummaryDto`.
 * Mengonversi agregat `SUM` stok (dikembalikan driver MySQL sebagai string) ke tipe `number`.
 *
 * @param row Baris hasil query dari `queryItemSummaries`.
 * @returns Objek DTO ringkasan item yang siap dikonsumsi lapisan atas.
 */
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

/**
 * Menjalankan query ringkasan item katalog beserta satuan, kategori, dan total stok gabungan.
 * Menggunakan derived subquery untuk agregasi stok agar kompatibel dengan mode SQL
 * `ONLY_FULL_GROUP_BY` di MySQL tanpa perlu mendaftarkan semua kolom non-agregat.
 *
 * @param executor Executor Drizzle (`db` atau `tx`).
 * @param tenantId ID tenant untuk mengisolasi item, satuan, kategori, dan stok.
 * @param extraConditions Kondisi filter tambahan (pencarian, kategori, status aktif, dll.).
 * @param limitOne Bila `true`, tambahkan `LIMIT 1` untuk lookup satu item.
 * @returns Daftar ringkasan item terurut favorit terlebih dahulu lalu alfabetis nama.
 */
async function queryItemSummaries(
  executor: DbExecutor,
  tenantId: string,
  extraConditions: Array<SQL<unknown> | undefined>,
  limitOne = false,
): Promise<ItemSummaryDto[]> {
  // Agregasi stok per item dalam subquery turunan agar mode ONLY_FULL_GROUP_BY tetap valid.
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

/**
 * Mengambil ringkasan satu item milik tenant atau melempar `NotFoundError`.
 * Melakukan verifikasi ulang `assertSameTenant` sebagai pertahanan berlapis.
 *
 * @param ctx Konteks tenant pengguna aktif.
 * @param itemId ID item yang dicari.
 * @returns DTO ringkasan item.
 * @throws {NotFoundError} Jika item tidak ada untuk tenant tersebut.
 * @throws {ForbiddenError} Jika tenant pemilik item tidak sesuai konteks.
 */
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

/**
 * Memastikan FK `unitId` benar-benar ada dan dimiliki oleh tenant aktif.
 * Mencegah referensi lintas tenant pada saat pembuatan atau pembaruan item.
 *
 * @param executor Executor Drizzle (`db` atau `tx`).
 * @param tenantId ID tenant yang diharapkan sebagai pemilik satuan.
 * @param unitId ID satuan yang akan divalidasi.
 * @throws {ValidationError} Jika satuan tidak ditemukan atau milik tenant lain.
 */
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

/**
 * Memastikan FK `categoryId` benar-benar ada dan dimiliki oleh tenant aktif.
 * Mengembalikan nama kategori agar dapat dipakai membentuk prefix SKU otomatis.
 *
 * @param executor Executor Drizzle (`db` atau `tx`).
 * @param tenantId ID tenant yang diharapkan sebagai pemilik kategori.
 * @param categoryId ID kategori yang akan divalidasi.
 * @returns Pasangan `{ id, name }` kategori tervalidasi.
 * @throws {ValidationError} Jika kategori tidak ditemukan atau milik tenant lain.
 */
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

/**
 * Mengunci baris `tenants` dengan `SELECT ... FOR UPDATE` untuk menserialisasi operasi
 * tulis katalog yang menghasilkan SKU otomatis atau memeriksa keunikan kode per tenant.
 *
 * Diperlukan karena indeks `items.(tenant_id, sku)` bersifat non-unik, sehingga tanpa
 * lock tingkat tenant, dua `createItem` paralel dapat menghasilkan nomor SKU yang sama.
 *
 * @param tx Executor transaksi aktif (`db.transaction`).
 * @param tenantId ID tenant yang barisnya dikunci hingga transaksi selesai.
 */
async function lockTenantForCatalogWrite(
  tx: DbExecutor,
  tenantId: string,
): Promise<void> {
  // Serialisasi urutan SKU otomatis dan cek keunikan kode per tenant
  // karena indeks items.(tenant_id, sku) bersifat non-unik.
  await tx
    .select({ id: tenants.id })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .for("update")
    .limit(1);
}

/**
 * Menghasilkan SKU otomatis berurutan berikutnya untuk kategori dan tenant tertentu.
 * Saat dipakai dalam jalur tulis, fungsi ini harus dipanggil sesudah
 * `lockTenantForCatalogWrite` agar sequence bebas race condition.
 *
 * @param tx Executor Drizzle (`tx` saat tulis, atau `db` saat pratinjau read-only).
 * @param tenantId ID tenant pemilik katalog.
 * @param categoryName Nama kategori untuk derivasi prefix 3 karakter, atau `null`.
 * @returns Kandidat SKU unik berformat `PREFIX-NNN` (mis. `MKN-001`).
 */
async function generateNextAutoSku(
  tx: DbExecutor,
  tenantId: string,
  categoryName: string | null,
): Promise<string> {
  // Prefix selalu berpola ketat [A-Z0-9]{3}, sehingga LIKE tidak mengandung wildcard liar.
  const prefix = deriveCategorySkuPrefix(categoryName);
  const rows = await tx
    .select({ sku: items.sku })
    .from(items)
    .where(and(eq(items.tenantId, tenantId), like(items.sku, `${prefix}-%`)));

  // Simpan SKU eksisting dalam Set huruf kecil untuk deteksi tabrakan O(1).
  const existingLower = new Set<string>();
  for (const row of rows) {
    if (row.sku) {
      existingLower.add(row.sku.trim().toLowerCase());
    }
  }

  // Mulai dari sequence numerik tertinggi + 1, lalu lompati bila ada kode bentrok.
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

/**
 * Memastikan nilai `sku` dan `barcode` (bila diisi) unik per tenant tanpa membedakan huruf besar/kecil.
 *
 * @param executor Executor Drizzle (`tx` atau `db`).
 * @param tenantId ID tenant pemilik katalog.
 * @param sku Nilai SKU yang akan dicek, atau `null` untuk dilewati.
 * @param barcode Nilai barcode yang akan dicek, atau `null` untuk dilewati.
 * @param excludeItemId ID item yang sedang diedit agar tidak dianggap bentrok dengan dirinya sendiri.
 * @throws {ConflictError} Jika SKU atau barcode sudah dipakai item lain pada tenant yang sama.
 */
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

/**
 * Mengambil seluruh daftar satuan milik tenant aktif, terurut alfabetis berdasarkan nama.
 *
 * @param ctx Konteks tenant dan role pengguna aktif.
 * @returns Daftar `UnitDto`.
 * @throws {ForbiddenError} Jika role tidak memiliki izin `items:view`.
 */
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

/**
 * Membuat satuan baru untuk tenant aktif secara atomik beserta pencatatan audit log.
 * Menjamin keunikan nama satuan secara case-insensitive serta menerjemahkan error
 * `ER_DUP_ENTRY` (1062) akibat insert paralel menjadi `ConflictError`.
 *
 * @param ctx Konteks tenant pengguna aktif (wajib `owner`).
 * @param input Payload satuan baru hasil validasi Zod.
 * @returns Data satuan yang baru dibuat.
 * @throws {ForbiddenError} Jika role bukan `owner`.
 * @throws {ConflictError} Jika nama satuan sudah terdaftar pada tenant ini.
 * @throws {NotFoundError} Jika data gagal dimuat kembali setelah insert.
 */
export async function createUnit(
  ctx: TenantContext,
  input: CreateUnitInput,
): Promise<UnitDto> {
  assertCanManageCatalog(ctx);

  const name = input.name.trim();
  const symbol = input.symbol.trim();
  const unitId = uuidv7();

  try {
    // Bungkus pengecekan duplikat, insert satuan, dan audit log dalam satu transaksi.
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
        actorRole: ctx.role,
        ipAddress: ctx.auditMeta?.ipAddress,
        userAgent: ctx.auditMeta?.userAgent,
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
    // Jaring pengaman bila dua request paralel melewati cek duplikat secara bersamaan.
    if (isMysqlDuplicateEntryError(error)) {
      throw new ConflictError("Nama satuan sudah terdaftar.");
    }
    throw error;
  }

  // Baca ulang dari database agar timestamp `createdAt` server ikut dikembalikan.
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

/**
 * Memperbarui satuan milik tenant aktif dengan penguncian baris (`FOR UPDATE`) dan audit log.
 * Field opsional yang bernilai `undefined` mempertahankan nilai lama di database.
 *
 * @param ctx Konteks tenant pengguna aktif (wajib `owner`).
 * @param unitId ID satuan yang akan diperbarui.
 * @param input Perubahan parsial satuan hasil validasi Zod.
 * @returns Data satuan terbaru setelah pembaruan.
 * @throws {ForbiddenError} Jika role bukan `owner` atau satuan bukan milik tenant.
 * @throws {NotFoundError} Jika satuan tidak ditemukan.
 * @throws {ConflictError} Jika nama baru bentrok dengan satuan lain di tenant yang sama.
 */
export async function updateUnit(
  ctx: TenantContext,
  unitId: string,
  input: UpdateUnitInput,
): Promise<UnitDto> {
  assertCanManageCatalog(ctx);

  try {
    await db.transaction(async (tx) => {
      // Kunci baris target terlebih dahulu agar update paralel tidak saling menimpa (lost update).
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

      // Pertahankan nilai database ketika field opsional tidak dikirim oleh klien.
      const nextName =
        input.name !== undefined ? input.name.trim() : existing.name;
      const nextSymbol =
        input.symbol !== undefined ? input.symbol.trim() : existing.symbol;
      const nextAllowDecimal =
        input.allowDecimal !== undefined
          ? input.allowDecimal
          : existing.allowDecimal;

      // Pastikan nama baru tidak bentrok dengan baris satuan lain (`ne`).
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
        actorRole: ctx.role,
        ipAddress: ctx.auditMeta?.ipAddress,
        userAgent: ctx.auditMeta?.userAgent,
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

/**
 * Mengambil daftar kategori milik tenant aktif, terurut `sortOrder` lalu alfabetis nama.
 *
 * @param ctx Konteks tenant dan role pengguna aktif.
 * @returns Daftar `CategoryDto`.
 * @throws {ForbiddenError} Jika role tidak memiliki izin `items:view`.
 */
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

/**
 * Membuat kategori baru untuk tenant aktif secara atomik beserta audit log.
 * Mencegah nama duplikat secara case-insensitive dan menangani balapan `ER_DUP_ENTRY`.
 *
 * @param ctx Konteks tenant pengguna aktif (wajib `owner`).
 * @param input Payload kategori baru hasil validasi Zod.
 * @returns Data kategori yang baru dibuat.
 * @throws {ForbiddenError} Jika role bukan `owner`.
 * @throws {ConflictError} Jika nama kategori sudah terdaftar pada tenant ini.
 * @throws {NotFoundError} Jika data gagal dimuat kembali setelah insert.
 */
export async function createCategory(
  ctx: TenantContext,
  input: CreateCategoryInput,
): Promise<CategoryDto> {
  assertCanManageCatalog(ctx);

  const name = input.name.trim();
  const sortOrder = input.sortOrder ?? 0;
  const categoryId = uuidv7();

  try {
    // Cek duplikat, simpan kategori, dan tulis audit log dalam satu transaksi atomik.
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
        actorRole: ctx.role,
        ipAddress: ctx.auditMeta?.ipAddress,
        userAgent: ctx.auditMeta?.userAgent,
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

/**
 * Memperbarui kategori milik tenant aktif dengan penguncian baris (`FOR UPDATE`) dan audit log.
 *
 * @param ctx Konteks tenant pengguna aktif (wajib `owner`).
 * @param categoryId ID kategori yang akan diperbarui.
 * @param input Perubahan parsial kategori hasil validasi Zod.
 * @returns Data kategori terbaru setelah pembaruan.
 * @throws {ForbiddenError} Jika role bukan `owner` atau kategori bukan milik tenant.
 * @throws {NotFoundError} Jika kategori tidak ditemukan.
 * @throws {ConflictError} Jika nama baru bentrok dengan kategori lain di tenant yang sama.
 */
export async function updateCategory(
  ctx: TenantContext,
  categoryId: string,
  input: UpdateCategoryInput,
): Promise<CategoryDto> {
  assertCanManageCatalog(ctx);

  try {
    await db.transaction(async (tx) => {
      // Kunci baris kategori target selama proses validasi dan update berlangsung.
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

      // Pertahankan nilai lama untuk field opsional yang tidak dikirim klien.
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
        actorRole: ctx.role,
        ipAddress: ctx.auditMeta?.ipAddress,
        userAgent: ctx.auditMeta?.userAgent,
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

/**
 * Mengambil daftar ringkasan item katalog milik tenant dengan filter opsional.
 * Secara default hanya mengembalikan item aktif (`isActive = true`).
 *
 * @param ctx Konteks tenant dan role pengguna aktif.
 * @param options Filter pencarian, kategori, status aktif, dan item favorit.
 * @returns Daftar `ItemSummaryDto` lengkap dengan total stok gabungan.
 * @throws {ForbiddenError} Jika role tidak memiliki izin `items:view`.
 */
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

  // Escape wildcard SQL (% dan _) agar input pencarian diperlakukan sebagai teks literal.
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

/**
 * Mengambil detail lengkap satu item beserta objek satuan, kategori, dan riwayat harganya.
 *
 * @param ctx Konteks tenant dan role pengguna aktif.
 * @param itemId ID item yang ingin dilihat.
 * @returns DTO detail item beserta daftar riwayat harga terurut terbaru.
 * @throws {ForbiddenError} Jika role tidak memiliki izin `items:view` atau tenant tidak cocok.
 * @throws {NotFoundError} Jika item tidak ditemukan.
 */
export async function getItemDetail(
  ctx: TenantContext,
  itemId: string,
): Promise<ItemDetailDto> {
  assertCanViewCatalog(ctx);

  const item = await getItemSummaryOrThrow(ctx, itemId);

  // Left join ke tabel users tetap dibatasi tenantId agar tidak membocorkan nama pengguna lintas tenant.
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

/**
 * Menampilkan pratinjau kandidat SKU otomatis berikutnya tanpa mengunci tenant atau menulis ke DB.
 * Nomor final tetap ditentukan ulang secara atomik di bawah lock saat `createItem` atau `updateItem` disimpan.
 *
 * @param ctx Konteks tenant pengguna aktif (wajib `owner`).
 * @param categoryId ID kategori opsional untuk membentuk prefix SKU.
 * @returns Pasangan `{ sku, prefix }` sebagai pratinjau di formulir katalog.
 * @throws {ForbiddenError} Jika role bukan `owner`.
 * @throws {ValidationError} Jika `categoryId` dikirim namun bukan milik tenant.
 */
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

/**
 * Membuat item katalog baru (barang atau jasa) secara atomik beserta riwayat harga awal,
 * audit log, dan event analytics. Bila SKU dikosongkan, sistem membuat SKU otomatis berurutan
 * di bawah lock baris tenant (`tenants`).
 *
 * @param ctx Konteks tenant pengguna aktif (wajib `owner`).
 * @param input Payload pembuatan item hasil validasi Zod.
 * @returns DTO ringkasan item yang baru dibuat (termasuk total stok awal `0`).
 * @throws {ForbiddenError} Jika role bukan `owner`.
 * @throws {ValidationError} Jika URL foto tidak aman, atau satuan/kategori bukan milik tenant.
 * @throws {ConflictError} Jika SKU atau barcode sudah digunakan item lain.
 */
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
  // Aturan domain: item bertipe "jasa" tidak memiliki inventori fisik sehingga pelacakan stok dipaksa false.
  const trackStock = input.type === "jasa" ? false : (input.trackStock ?? true);
  const isFavorite = input.isFavorite ?? false;
  const itemId = uuidv7();

  try {
    await db.transaction(async (tx) => {
      // Kunci baris tenant lebih awal untuk menserialisasi auto-SKU dan cek keunikan kode.
      await lockTenantForCatalogWrite(tx, ctx.tenantId);

      // Validasi kepemilikan FK satuan dan kategori terhadap tenant aktif.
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

      // Gunakan SKU manual bila disediakan; jika kosong, buat SKU otomatis atomik.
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

      // Catat baseline harga awal (oldPrice = newPrice) agar riwayat harga selalu dimulai sejak hari pertama.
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
        actorRole: ctx.role,
        ipAddress: ctx.auditMeta?.ipAddress,
        userAgent: ctx.auditMeta?.userAgent,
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

      // Rekam event analytics pembuatan item dalam transaksi yang sama.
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

/**
 * Memperbarui item katalog milik tenant secara atomik, termasuk opsi regenerasi SKU otomatis,
 * pencatatan riwayat harga saat harga berubah, serta audit log perubahan harga/status/metadata.
 *
 * Saat `input.autoGenerateSku === true` atau perubahan `sku`/`barcode` dikirim, urutan lock
 * dipaksa `tenants -> items` agar identik dengan `createItem`, terhindar dari potensi deadlock,
 * dan mencegah duplikasi paralel pada indeks non-unik.
 *
 * @param ctx Konteks tenant pengguna aktif (wajib `owner`).
 * @param itemId ID item yang akan diperbarui.
 * @param input Perubahan parsial item hasil validasi Zod.
 * @returns DTO ringkasan item terbaru.
 * @throws {ForbiddenError} Jika role bukan `owner` atau item bukan milik tenant.
 * @throws {NotFoundError} Jika item tidak ditemukan.
 * @throws {ValidationError} Jika URL foto tidak aman, atau satuan/kategori baru bukan milik tenant.
 * @throws {ConflictError} Jika SKU atau barcode baru bentrok dengan item lain.
 */
export async function updateItem(
  ctx: TenantContext,
  itemId: string,
  input: UpdateItemInput,
): Promise<ItemSummaryDto> {
  assertCanManageCatalog(ctx);

  try {
    await db.transaction(async (tx) => {
      const needsTenantLock =
        input.autoGenerateSku === true ||
        input.sku !== undefined ||
        input.barcode !== undefined;
      if (needsTenantLock) {
        // Kunci tenant sebelum baris items agar urutan lock konsisten (tenants -> items)
        // seperti pada createItem, sehingga bebas risiko deadlock dan mencegah perubahan
        // SKU/barcode manual paralel lolos cek duplikasi bersamaan pada indeks non-unik.
        await lockTenantForCatalogWrite(tx, ctx.tenantId);
      }

      // Kunci baris item target agar pembaruan paralel tidak saling menimpa.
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

      // Validasi FK satuan hanya bila diganti ke ID satuan baru.
      if (input.unitId !== undefined && input.unitId !== existing.unitId) {
        await assertUnitBelongsToTenant(tx, ctx.tenantId, input.unitId);
      }

      const nextCategoryId =
        input.categoryId !== undefined ? input.categoryId : existing.categoryId;

      // Saat autoGenerateSku aktif, kategori tetap dimuat walau tidak berubah untuk membentuk prefix SKU.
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

      // Gabungkan perubahan parsial dengan nilai database eksisting.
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
      // Item bertipe jasa selalu dipaksa tidak melacak stok, termasuk saat diubah dari barang ke jasa.
      if (nextType === "jasa") {
        nextTrackStock = false;
      }
      const nextIsFavorite =
        input.isFavorite !== undefined ? input.isFavorite : existing.isFavorite;
      const nextIsActive =
        input.isActive !== undefined ? input.isActive : existing.isActive;

      // Kecualikan ID item ini sendiri saat memeriksa keunikan SKU dan barcode.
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

      // Bila harga berubah, simpan jejak ke price_history sekaligus audit event khusus harga.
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
          actorRole: ctx.role,
          ipAddress: ctx.auditMeta?.ipAddress,
          userAgent: ctx.auditMeta?.userAgent,
          action: "item_price_changed",
          entityType: "item",
          entityId: existing.id,
          beforeValue: { price: existing.price },
          afterValue: { price: nextPrice },
        });
      }

      // Hindari audit ganda bila perubahan hanya pada kolom harga saja.
      // Jika item dinonaktifkan, gunakan action "item_deactivated" agar mudah disaring saat audit.
      // Kondisi `!priceChanged` memastikan aksi simpan tanpa perubahan tetap tercatat sebagai "item_updated".
      if (deactivated || nonPriceChanged || !priceChanged) {
        await recordAuditLog(tx, {
          tenantId: ctx.tenantId,
          actorId: ctx.userId,
          actorNameSnapshot: actorName,
          actorRole: ctx.role,
          ipAddress: ctx.auditMeta?.ipAddress,
          userAgent: ctx.auditMeta?.userAgent,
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

/**
 * Guard ringan untuk memeriksa keberadaan item milik tenant (dipakai modul lain seperti upload foto).
 *
 * @param ctx Konteks tenant dan role pengguna aktif.
 * @param itemId ID item yang diverifikasi.
 * @param options Opsi tambahan; set `requireActive: true` untuk menolak item nonaktif.
 * @returns Ringkasan minimal `{ id, isActive, imageUrl }`.
 * @throws {ForbiddenError} Jika role tidak memiliki izin `items:view`.
 * @throws {NotFoundError} Jika item tidak ditemukan (atau nonaktif saat `requireActive` bernilai `true`).
 */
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

/**
 * Memperbarui kolom `imageUrl` untuk satu item aktif milik tenant secara atomik beserta audit log.
 * URL selalu divalidasi dengan allowlist `normalizeOptionalImageUrl` sebelum transaksi dibuka.
 *
 * @param ctx Konteks tenant pengguna aktif (wajib `owner`).
 * @param itemId ID item aktif yang fotonya akan diperbarui.
 * @param imageUrl URL foto baru yang valid, atau `null` untuk menghapus foto.
 * @returns Objek `{ id, imageUrl }` setelah pembaruan.
 * @throws {ForbiddenError} Jika role bukan `owner` atau item bukan milik tenant.
 * @throws {ValidationError} Jika URL foto tidak memenuhi allowlist keamanan.
 * @throws {NotFoundError} Jika item tidak ditemukan atau sudah dinonaktifkan.
 */
export async function updateItemImageUrl(
  ctx: TenantContext,
  itemId: string,
  imageUrl: string | null,
): Promise<{ id: string; imageUrl: string | null }> {
  assertCanManageCatalog(ctx);
  // Validasi dan normalisasi URL di luar transaksi agar gagal cepat tanpa mengunci baris.
  const nextImageUrl = normalizeOptionalImageUrl(imageUrl);

  await db.transaction(async (tx) => {
    // Kunci baris item target untuk menjaga konsistensi snapshot before/after pada audit log.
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
      actorRole: ctx.role,
      ipAddress: ctx.auditMeta?.ipAddress,
      userAgent: ctx.auditMeta?.userAgent,
      action: "item_updated",
      entityType: "item",
      entityId: existing.id,
      beforeValue: { imageUrl: existing.imageUrl },
      afterValue: { imageUrl: nextImageUrl },
    });
  });

  return { id: itemId, imageUrl: nextImageUrl };
}
