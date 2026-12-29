/**
 * Skema Database MySQL (Drizzle ORM) untuk Aplikasi POS UMKM.
 *
 * File ini mendefinisikan seluruh model relasional yang terdiri dari 20 tabel:
 * - Inti tenant & akses (6): `tenants`, `outlets`, `users`, `user_outlets`,
 *   `user_sessions`, `login_attempts`.
 * - Katalog & harga (4): `units`, `categories`, `items`, `price_history`.
 * - Pembayaran & shift (2): `payment_methods`, `shifts`.
 * - Transaksi penjualan (4): `sale_counters`, `sales`, `sale_items`, `payments`.
 * - Persediaan (2): `stock_levels`, `stock_ledger`.
 * - Audit & analitik (2): `audit_logs`, `analytics_events`.
 *
 * Prinsip arsitektur utama yang dipakai secara konsisten di seluruh tabel:
 * 1. Isolasi multi-tenant: hampir semua tabel operasional dan master menyimpan
 *    `tenant_id` (kecuali `tenants` sebagai induk dan `login_attempts` yang
 *    bersifat global per email dan IP) agar query selalu bisa dibatasi per usaha.
 * 2. Primary key UUIDv7 (`CHAR(36)`): diurutkan berdasarkan waktu pembuatan
 *    sehingga ramah indeks B-Tree InnoDB sekaligus aman dibuat di sisi klien.
 * 3. Timestamp UTC `DATETIME(3)`: semua kolom waktu memakai presisi milidetik
 *    (`fsp: 3`) dengan default `UTC_TIMESTAMP(3)` dan mode default `"date"` di
 *    Drizzle (mengembalikan objek `Date` JS), sehingga konsisten walau zona waktu
 *    sesi server MySQL berbeda.
 * 4. Uang dalam bilangan bulat Rupiah: kolom harga/total memakai
 *    `BIGINT` (`mode: "number"`) tanpa pecahan float agar bebas galat pembulatan.
 * 5. Kuantitas berskala milis (3 angka desimal): kolom qty memakai
 *    `DECIMAL(12, 3)` agar mendukung satuan curah (misalnya kg/liter) secara presisi.
 * 6. Aturan penghapusan foreign key (FK):
 *    - Tanpa opsi `onDelete` -> default MySQL `RESTRICT` / `NO ACTION` untuk
 *      mencegah penghapusan induk yang masih dipakai data anak.
 *    - `onDelete: "set null"` -> mempertahankan riwayat transaksi/audit/harga
 *      meski referensi opsional (kategori, user, shift, item, metode bayar) dihapus.
 *    - `onDelete: "cascade"` -> hanya dipakai pada `user_sessions` agar sesi
 *      otomatis terhapus bila tenant atau user dihapus.
 */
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

/** Daftar jenis usaha yang dipilih tenant saat pendaftaran atau onboarding. */
export const BUSINESS_TYPES = [
  "retail",
  "fnb",
  "fashion",
  "service",
  "fresh_goods",
  "other",
] as const;

/** Zona waktu resmi Indonesia yang didukung untuk tanggal bisnis dan laporan. */
export const TENANT_TIMEZONES = [
  "Asia/Jakarta",
  "Asia/Makassar",
  "Asia/Jayapura",
] as const;

/** Peran pengguna dalam satu tenant: `owner` (akses penuh) dan `cashier` (operasional kasir). */
export const USER_ROLES = ["owner", "cashier"] as const;
/** Klasifikasi item katalog: `barang` (dapat dilacak stoknya) atau `jasa` (non-stok). */
export const ITEM_TYPES = ["barang", "jasa"] as const;
/** Kelompok metode pembayaran untuk rekap kas vs non-tunai pada shift dan laporan. */
export const PAYMENT_METHOD_TYPES = ["cash", "non_cash"] as const;
/** Status siklus hidup shift kasir: masih berjalan (`open`) atau sudah ditutup (`closed`). */
export const SHIFT_STATUSES = ["open", "closed"] as const;
/** Status transaksi penjualan: sah (`completed`) atau dibatalkan (`voided`). */
export const SALE_STATUSES = ["completed", "voided"] as const;
/** Jenis pergerakan stok yang dicatat pada buku besar (`stock_ledger`). */
export const STOCK_LEDGER_TYPES = [
  "sale",
  "purchase_in",
  "adjustment",
  "void_return",
] as const;
/** Sumber referensi yang memicu entri pergerakan stok di `stock_ledger`. */
export const STOCK_REFERENCE_TYPES = ["sale", "manual", "void"] as const;

// Kumpulan tipe union yang diturunkan langsung dari konstanta tuple di atas
// agar validasi runtime dan tipe TypeScript selalu bersumber dari satu definisi.
export type BusinessType = (typeof BUSINESS_TYPES)[number];
export type TenantTimezone = (typeof TENANT_TIMEZONES)[number];
export type UserRole = (typeof USER_ROLES)[number];
export type ItemType = (typeof ITEM_TYPES)[number];
export type PaymentMethodType = (typeof PAYMENT_METHOD_TYPES)[number];
export type ShiftStatus = (typeof SHIFT_STATUSES)[number];
export type SaleStatus = (typeof SALE_STATUSES)[number];
export type StockLedgerType = (typeof STOCK_LEDGER_TYPES)[number];
export type StockReferenceType = (typeof STOCK_REFERENCE_TYPES)[number];
/** Lebar kertas printer thermal struk dalam milimeter (58 mm atau 80 mm). */
export type ReceiptWidth = 58 | 80;

// Gunakan UTC_TIMESTAMP(3) pada default DATETIME(3) agar seluruh stempel waktu
// selalu tersimpan dalam UTC tanpa terpengaruh pengaturan time_zone sesi MySQL.
const utcNowSql = sql`(UTC_TIMESTAMP(3))`;

/**
 * Helper kolom primary key `id` bertipe `CHAR(36)` berisi UUIDv7.
 * UUIDv7 dibuat di sisi aplikasi (`$defaultFn`) agar urut waktu dan aman untuk insert paralel.
 */
const uuidPrimaryKey = () =>
  char("id", { length: 36 })
    .primaryKey()
    .$defaultFn(() => uuidv7());

/**
 * Helper kolom `created_at` bertipe `DATETIME(3)` UTC (mode default `"date"` di Drizzle).
 * Terisi otomatis oleh MySQL melalui `UTC_TIMESTAMP(3)` saat baris dibuat.
 */
const createdAtColumn = () =>
  datetime("created_at", { fsp: 3 }).notNull().default(utcNowSql);

/**
 * Helper kolom `updated_at` bertipe `DATETIME(3)` UTC (mode default `"date"` di Drizzle).
 * Default memakai `UTC_TIMESTAMP(3)` saat insert dan diperbarui Drizzle (`new Date()`) saat update.
 */
const updatedAtColumn = () =>
  datetime("updated_at", { fsp: 3 })
    .notNull()
    .default(utcNowSql)
    .$onUpdateFn(() => new Date());

/**
 * Tabel 1: `tenants` (Akar isolasi multi-tenant).
 *
 * Menyimpan profil usaha, paket langganan (`single` / `multi_outlet`), batas
 * outlet (`maxOutlets`), konfigurasi tampilan struk dan QRIS, serta feature
 * flag modul opsional (`moduleStock`, `moduleShift`, `moduleCustomer`, `moduleTax`).
 *
 * Kolom kunci:
 * - `id`: UUIDv7 sebagai acuan `tenant_id` di tabel lain.
 * - `timezone`: zona waktu bisnis (default `Asia/Jakarta`) untuk tanggal laporan
 *   dan penomoran struk harian.
 * - `receiptWidth`: lebar kertas thermal (`58` atau `80` mm).
 * - `onboardingCompleted`: penanda apakah setup awal usaha sudah selesai.
 *
 * Tabel ini tidak memiliki FK keluar; hampir semua tabel lain merujuk ke sini
 * dengan aturan default `RESTRICT` (kecuali `user_sessions` yang `cascade`).
 */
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
  // Payload string QRIS EMVCo statis hasil baca gambar QR untuk membuat QRIS dinamis per transaksi.
  qrisPayload: varchar("qris_payload", { length: 1024 }),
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

/**
 * Tabel 2: `outlets` (Cabang atau lokasi toko milik tenant).
 *
 * Setiap shift, transaksi penjualan, penomoran struk, serta stok dicatat per outlet
 * agar usaha multi-cabang dapat memisahkan operasional dan laporan per lokasi.
 *
 * Aturan FK: `tenantId -> tenants.id` memakai default `RESTRICT` agar tenant
 * yang masih memiliki outlet tidak terhapus secara tidak sengaja.
 * Indeks: `outlets_tenant_active_idx` mempercepat daftar outlet aktif per tenant.
 */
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

/**
 * Tabel 3: `users` (Akun pengguna pemilik dan kasir).
 *
 * Menyimpan kredensial login (`email`, `passwordHash`), opsi PIN cepat (`pinHash`),
 * peran (`role`), dan status aktif (`isActive`). Penonaktifan dilakukan lewat
 * `isActive = false` agar riwayat transaksi dan audit tetap utuh.
 *
 * Aturan FK: `tenantId -> tenants.id` memakai default `RESTRICT`.
 * Indeks & unik:
 * - `users_email_unique`: email bersifat unik secara global untuk proses login.
 * - `users_tenant_active_idx` & `users_tenant_role_idx`: mempercepat filter daftar
 *   pengguna aktif dan pengecekan jumlah pemilik/kasir di dalam tenant.
 */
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

/**
 * Tabel 4: `user_outlets` (Tabel penghubung banyak-ke-banyak user dan outlet).
 *
 * Menentukan outlet mana saja yang boleh diakses oleh seorang pengguna.
 * `tenantId` turut disimpan untuk konsistensi filter dan isolasi multi-tenant.
 *
 * Aturan FK: `tenantId`, `userId`, dan `outletId` semuanya memakai default
 * `RESTRICT` sehingga penugasan harus dicabut eksplisit sebelum data induk dihapus.
 * Indeks & unik:
 * - `user_outlets_tenant_user_outlet_unique`: mencegah duplikasi penugasan yang sama.
 * - `user_outlets_tenant_outlet_idx`: mempercepat pencarian seluruh staf per outlet.
 */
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

/**
 * Tabel 5: `user_sessions` (Sesi autentikasi aktif di server).
 *
 * `id` berupa token/UUID sesi yang dibuat saat login (tidak memakai `$defaultFn`)
 * sehingga sesi dapat dicabut (`revokedAt`) atau kedaluwarsa (`expiresAt`) kapan saja.
 *
 * Aturan FK: `tenantId -> tenants.id` dan `userId -> users.id` memakai
 * `onDelete: "cascade"`. Sesi bersifat sementara sehingga aman ikut terhapus
 * secara otomatis ketika akun user atau tenant dihapus.
 * Indeks:
 * - `user_sessions_tenant_user_idx`: mempercepat pencabutan seluruh sesi
 *   milik satu pengguna (misalnya saat ganti password atau nonaktifkan akun).
 * - `user_sessions_expires_at_idx` & `user_sessions_revoked_at_idx`:
 *   mempercepat pembersihan sesi kedaluwarsa atau yang sudah dicabut.
 */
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
  (t) => [
    index("user_sessions_tenant_user_idx").on(t.tenantId, t.userId),
    // Indeks pembersihan sesi kedaluwarsa dan sesi yang sudah dicabut.
    index("user_sessions_expires_at_idx").on(t.expiresAt),
    index("user_sessions_revoked_at_idx").on(t.revokedAt),
  ],
);

/**
 * Tabel 6: `login_attempts` (Pembatas laju / rate limit percobaan login).
 *
 * Mencatat jumlah gagal login (`attempts`), waktu penguncian sementara
 * (`lockedUntil`), dan percobaan terakhir (`lastAttemptAt`) per pasangan email
 * dan alamat IP. Tabel ini sengaja tanpa `tenantId` karena pengguna belum
 * terautentikasi saat mencoba masuk.
 *
 * Indeks & unik:
 * - `login_attempts_email_ip_unique`: memastikan satu penghitung per kombinasi
 *   email + IP untuk mencegah brute-force sekaligus mendukung upsert atomik.
 * - `login_attempts_email_idx`: mempercepat audit/reset percobaan per email.
 * - `login_attempts_last_attempt_locked_idx`: mempercepat pembersihan catatan
 *   percobaan login lama dan pengecekan masa penguncian.
 */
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
    // Indeks pembersihan percobaan login lama dan pengecekan status kunci.
    index("login_attempts_last_attempt_locked_idx").on(
      t.lastAttemptAt,
      t.lockedUntil,
    ),
  ],
);

/**
 * Tabel 7: `units` (Master satuan item, misalnya Pcs, Kg, Porsi, Liter).
 *
 * Kolom `allowDecimal` menentukan apakah kuantitas penjualan dan stok boleh
 * memakai pecahan desimal (misalnya 0.500 kg) atau harus bilangan bulat.
 *
 * Aturan FK: `tenantId -> tenants.id` memakai default `RESTRICT`.
 * Unik: `units_tenant_name_unique` mencegah nama satuan ganda dalam satu tenant.
 */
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

/**
 * Tabel 8: `categories` (Master kategori produk untuk pengelompokan katalog & POS).
 *
 * Kolom `sortOrder` mengatur urutan tampil tab kategori di layar kasir.
 *
 * Aturan FK: `tenantId -> tenants.id` memakai default `RESTRICT`.
 * Indeks & unik:
 * - `categories_tenant_name_unique`: mencegah nama kategori duplikat per tenant.
 * - `categories_tenant_sort_idx`: mempercepat pengurutan kategori di POS/katalog.
 */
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

/**
 * Tabel 9: `items` (Master katalog barang dan jasa yang dijual).
 *
 * Kolom kunci:
 * - `type`: `barang` atau `jasa`; bila `jasa`, pelacakan stok (`trackStock`) dimatikan.
 * - `price`: harga jual saat ini dalam bilangan bulat Rupiah (`BIGINT`).
 * - `sku` & `barcode`: kode opsional untuk pencarian cepat dan pemindaian barcode.
 * - `isActive`: soft-delete agar riwayat penjualan lama tetap merujuk item yang valid.
 *
 * Aturan FK:
 * - `tenantId -> tenants.id` dan `unitId -> units.id`: default `RESTRICT` agar
 *   satuan yang masih digunakan item tidak bisa terhapus.
 * - `categoryId -> categories.id`: `onDelete: "set null"` sehingga menghapus
 *   kategori tidak ikut menghapus item, hanya mengosongkan kolom kategorinya.
 *
 * Indeks:
 * - `items_tenant_active_idx`, `items_tenant_category_idx`, `items_tenant_name_idx`:
 *   mempercepat filter katalog aktif, filter per kategori, dan pengurutan nama.
 * - `items_tenant_sku_idx` & `items_tenant_barcode_idx`: mempercepat pencarian
 *   kode (sengaja non-unik di level DB karena null/case-insensitive dicek di
 *   service sambil mengunci baris tenant).
 */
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

/**
 * Tabel 10: `price_history` (Riwayat perubahan harga jual item).
 *
 * Baris baru ditambahkan saat item dibuat (harga awal dicatat sebagai `oldPrice`
 * dan `newPrice`) serta setiap kali harga jual diubah. Nominal `oldPrice` dan
 * `newPrice` disimpan sebagai bilangan bulat Rupiah (`BIGINT`).
 *
 * Aturan FK:
 * - `tenantId -> tenants.id` dan `itemId -> items.id`: default `RESTRICT` demi
 *   menjaga keutuhan jejak harga item.
 * - `changedBy -> users.id`: `onDelete: "set null"` agar riwayat perubahan harga
 *   tetap tersimpan meskipun akun pengubah sudah dihapus.
 *
 * Indeks: `price_history_tenant_item_created_idx` mempercepat tampilan riwayat
 * harga terbaru per item secara kronologis.
 */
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

/**
 * Tabel 11: `payment_methods` (Master metode pembayaran per tenant).
 *
 * Contoh: Tunai (`cash`), QRIS, Transfer Bank, Debit (`non_cash`).
 * Kolom `requiresReference` menandai metode yang wajib mengisi nomor referensi
 * (misalnya kode approval EDC atau ID transaksi QRIS) saat checkout.
 *
 * Aturan FK: `tenantId -> tenants.id` memakai default `RESTRICT`.
 * Indeks & unik:
 * - `payment_methods_tenant_name_unique`: mencegah nama metode duplikat per tenant.
 * - `payment_methods_tenant_active_sort_idx`: mempercepat daftar metode aktif
 *   sesuai urutan tampilan di kasir.
 */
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

/**
 * Tabel 12: `shifts` (Sesi kerja kasir dan rekonsiliasi laci kas).
 *
 * Mencatat modal awal (`openingCash`), saldo kas teoritis sistem (`expectedCash`),
 * hitungan fisik saat tutup shift (`actualCash`), serta selisihnya (`cashDifference`).
 * Seluruh nilai uang berupa bilangan bulat Rupiah (`BIGINT`).
 *
 * Aturan FK: `tenantId`, `outletId`, dan `cashierId` memakai default `RESTRICT`
 * agar riwayat pertanggungjawaban kas tidak kehilangan referensi induknya.
 * Indeks:
 * - `shifts_tenant_cashier_status_idx`: mempercepat pengecekan shift `open`
 *   milik kasir tertentu.
 * - `shifts_tenant_outlet_opened_idx`: mempercepat laporan shift per outlet dan tanggal.
 */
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

/**
 * Tabel 13: `sale_counters` (Penghitung urut nomor struk harian per outlet).
 *
 * Menyimpan angka urut terakhir (`lastNumber`) untuk setiap kombinasi tenant,
 * outlet, dan tanggal bisnis (`dateKey`) agar nomor struk berurutan dan bebas
 * bentrok saat dua transaksi masuk bersamaan (dikunci saat transaksi checkout).
 *
 * Aturan FK: `tenantId` dan `outletId` memakai default `RESTRICT`.
 * Unik: `sale_counters_tenant_outlet_date_unique` menjamin tepat satu baris
 * penghitung per outlet per hari bisnis.
 */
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

/**
 * Tabel 14: `sales` (Header transaksi penjualan).
 *
 * Kolom kunci:
 * - `id`: UUIDv7 buatan klien sehingga retry/sinkronisasi offline memakai PK yang sama.
 * - `idempotencyKey`: kunci unik klien untuk mencegah transaksi ganda saat jaringan ulang.
 * - `receiptNumber`: nomor struk unik per outlet hasil dari `sale_counters`.
 * - `subtotal`, `total`, `clientTotal`: nominal bulat Rupiah (`BIGINT`);
 *   `hasPriceDiscrepancy` menandai bila total hitungan klien berbeda dengan harga server.
 * - `status`: `completed` atau `voided` (disertai `voidReason`, `voidedBy`, `voidedAt`).
 * - `soldAt`: waktu transaksi sebenarnya (UTC `DATETIME(3)`), bisa berbeda dari
 *   `createdAt` saat transaksi disinkronkan dari mode offline.
 *
 * Aturan FK:
 * - `tenantId`, `outletId`, dan `cashierId`: default `RESTRICT`.
 * - `shiftId -> shifts.id` dan `voidedBy -> users.id`: `onDelete: "set null"`
 *   agar riwayat penjualan tetap utuh walau referensi opsional tersebut dihapus.
 *
 * Indeks & unik:
 * - `sales_tenant_idempotency_unique`: jaminan idempotensi per tenant.
 * - `sales_tenant_outlet_receipt_unique`: mencegah duplikasi nomor struk di satu outlet.
 * - `sales_tenant_sold_at_idx`, `sales_tenant_outlet_sold_at_idx`,
 *   `sales_tenant_outlet_status_sold_idx`, `sales_tenant_shift_idx`,
 *   `sales_tenant_shift_status_idx`, `sales_tenant_status_idx`: mempercepat
 *   laporan rentang tanggal, filter outlet, rekap shift, dan penyaringan status.
 */
export const sales = mysqlTable(
  "sales",
  {
    // UUIDv7 dibuat di sisi klien agar pengiriman ulang/offline tetap merujuk satu PK yang sama.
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
    // Indeks komposit filter outlet, status, dan rentang tanggal penjualan.
    index("sales_tenant_outlet_status_sold_idx").on(
      t.tenantId,
      t.outletId,
      t.status,
      t.soldAt,
    ),
    index("sales_tenant_shift_idx").on(t.tenantId, t.shiftId),
    // Indeks komposit rekap transaksi per shift berdasarkan status.
    index("sales_tenant_shift_status_idx").on(t.tenantId, t.shiftId, t.status),
    index("sales_tenant_status_idx").on(t.tenantId, t.status),
    uniqueIndex("sales_tenant_outlet_receipt_unique").on(
      t.tenantId,
      t.outletId,
      t.receiptNumber,
    ),
  ],
);

/**
 * Tabel 15: `sale_items` (Rincian baris item di dalam satu transaksi penjualan).
 *
 * Menyimpan snapshot data saat transaksi terjadi (`itemNameSnapshot`,
 * `unitNameSnapshot`, `unitAllowDecimalSnapshot`, `priceSnapshot`) agar struk
 * dan laporan historis tidak berubah ketika nama, satuan, atau harga item diedit
 * di kemudian hari. `quantity` memakai `DECIMAL(12, 3)` (skala milis) dan
 * `subtotal` memakai `BIGINT` Rupiah.
 *
 * Aturan FK:
 * - `tenantId -> tenants.id` dan `saleId -> sales.id`: default `RESTRICT`.
 * - `itemId -> items.id`: `onDelete: "set null"` agar baris struk lama tetap
 *   aman karena seluruh atribut tampilan sudah di-snapshot.
 *
 * Indeks: `sale_items_tenant_sale_idx` mempercepat muat detail struk, dan
 * `sale_items_tenant_item_idx` mempercepat laporan penjualan per produk.
 */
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

/**
 * Tabel 16: `payments` (Rincian pembayaran untuk satu transaksi penjualan).
 *
 * Mendukung pembayaran tunggal maupun split payment (beberapa baris per `saleId`).
 * Nama dan tipe metode di-snapshot (`methodNameSnapshot`, `methodType`) agar
 * laporan historis tetap akurat walau master metode pembayaran diubah.
 * `amount`, `cashReceived`, dan `changeAmount` memakai `BIGINT` Rupiah.
 *
 * Aturan FK:
 * - `tenantId -> tenants.id` dan `saleId -> sales.id`: default `RESTRICT`.
 * - `paymentMethodId -> paymentMethods.id`: `onDelete: "set null"` agar arsip
 *   pembayaran tetap valid bila master metode pembayaran dihapus.
 *
 * Indeks: `payments_tenant_sale_idx` (muat pembayaran per transaksi) dan
 * `payments_tenant_method_type_idx` (agregasi kas vs non-tunai pada shift/laporan).
 */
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

/**
 * Tabel 17: `stock_levels` (Saldo stok terkini per outlet dan item).
 *
 * Berfungsi sebagai read-model/saldo berjalan agar pengecekan dan penjumlahan
 * stok tidak perlu memindai seluruh riwayat `stock_ledger` setiap saat.
 * `quantity` memakai `DECIMAL(12, 3)` (skala milis) dengan default `"0.000"`.
 *
 * Aturan FK: `tenantId`, `outletId`, dan `itemId` memakai default `RESTRICT`.
 * Unik: `stock_levels_tenant_outlet_item_unique` menjamin tepat satu baris
 * saldo stok untuk setiap kombinasi tenant, outlet, dan item.
 */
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

/**
 * Tabel 18: `stock_ledger` (Buku besar mutasi stok yang bersifat append-only).
 *
 * Setiap perubahan stok (penjualan, stok masuk, penyesuaian manual, atau
 * pengembalian akibat void) dicatat sebagai baris baru beserta `quantityDelta`
 * (nilai positif/negatif) dan saldo sesudahnya (`quantityAfter`) dalam
 * `DECIMAL(12, 3)` (skala milis) untuk jejak audit inventori yang dapat ditelusuri.
 *
 * Aturan FK:
 * - `tenantId`, `outletId`, dan `itemId`: default `RESTRICT`.
 * - `createdBy -> users.id`: `onDelete: "set null"` agar buku besar stok tetap
 *   utuh meski akun pembuat catatan dihapus.
 *
 * Indeks:
 * - `stock_ledger_tenant_outlet_item_created_idx`: mempercepat kartu stok per item.
 * - `stock_ledger_tenant_outlet_created_idx`: mempercepat riwayat mutasi stok
 *   per outlet berdasarkan waktu tanpa filter item.
 * - `stock_ledger_tenant_reference_idx`: mempercepat pelacakan mutasi berdasarkan
 *   dokumen sumber (`referenceType` + `referenceId`, misalnya ID penjualan/void).
 */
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
    // Indeks riwayat mutasi stok per outlet urut waktu tanpa filter item.
    index("stock_ledger_tenant_outlet_created_idx").on(
      t.tenantId,
      t.outletId,
      t.createdAt,
    ),
    index("stock_ledger_tenant_reference_idx").on(
      t.tenantId,
      t.referenceType,
      t.referenceId,
    ),
  ],
);

/**
 * Tabel 19: `audit_logs` (Jejak audit tindakan penting di dalam tenant).
 *
 * Merekam pelaku (`actorNameSnapshot`, `actorRole`), konteks permintaan
 * (`ipAddress`, `userAgent`), jenis aksi (`action`), entitas target
 * (`entityType`, `entityId`), serta snapshot JSON `beforeValue` dan `afterValue`
 * untuk kebutuhan pengawasan pemilik dan investigasi perubahan data.
 *
 * Aturan FK:
 * - `tenantId -> tenants.id`: default `RESTRICT`.
 * - `actorId -> users.id`: `onDelete: "set null"` agar riwayat audit tidak ikut
 *   hilang jika akun pengguna dihapus (nama pelaku sudah di-snapshot).
 *
 * Indeks: `audit_logs_tenant_created_idx` (linimasa terbaru),
 * `audit_logs_tenant_action_idx` (filter jenis aksi per tenant),
 * `audit_logs_tenant_entity_idx` (riwayat satu record tertentu), dan
 * `audit_logs_tenant_actor_idx` (filter aktivitas per pengguna).
 */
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
    // Indeks filter jejak audit berdasarkan jenis aksi per tenant.
    index("audit_logs_tenant_action_idx").on(t.tenantId, t.action),
    index("audit_logs_tenant_entity_idx").on(
      t.tenantId,
      t.entityType,
      t.entityId,
    ),
    index("audit_logs_tenant_actor_idx").on(t.tenantId, t.actorId),
  ],
);

/**
 * Tabel 20: `analytics_events` (Catatan event analitik ringan per tenant).
 *
 * Menyimpan kejadian penggunaan fitur (misalnya `item_created`) beserta metadata
 * JSON fleksibel (`properties`) tanpa menambah beban join ke tabel transaksi.
 *
 * Aturan FK: `tenantId -> tenants.id` memakai default `RESTRICT`.
 * Indeks: `analytics_events_tenant_event_created_idx` mempercepat agregasi
 * jumlah event berdasarkan nama event dan rentang waktu.
 */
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

// ============================================================================
// Definisi relasi Drizzle untuk query relasional (`db.query.*`).
// Catatan: bagian ini tidak mengubah skema SQL maupun constraint FK di database,
// melainkan memberi tahu Drizzle cara menghubungkan tabel saat melakukan eager load.
// Dua tabel tidak memiliki definisi relasi (`login_attempts` yang global tanpa
// tenant dan `sale_counters` yang hanya diakses langsung lewat query atomik).
// ============================================================================

/** Relasi `tenants` sebagai induk satu-ke-banyak ke seluruh tabel domain utama. */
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

/** Relasi `outlets` ke tenant induk serta data operasional per cabang. */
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

/** Relasi `users` ke tenant, sesi, penugasan outlet, serta dua relasi penjualan (kasir dan pem-void). */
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

/** Relasi `user_sessions` ke tenant dan pengguna pemilik sesi. */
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

/** Relasi `user_outlets` sebagai penghubung antara tenant, user, dan outlet. */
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

/** Relasi `units` ke tenant induk dan daftar item yang memakai satuan tersebut. */
export const unitsRelations = relations(units, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [units.tenantId],
    references: [tenants.id],
  }),
  items: many(items),
}));

/** Relasi `categories` ke tenant induk dan daftar item di dalam kategori. */
export const categoriesRelations = relations(categories, ({ one, many }) => ({
  tenant: one(tenants, {
    fields: [categories.tenantId],
    references: [tenants.id],
  }),
  items: many(items),
}));

/** Relasi `items` ke tenant, kategori, satuan, riwayat harga, detail jual, dan stok. */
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

/** Relasi `price_history` ke tenant, item terkait, dan user pengubah harga. */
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

/** Relasi `payment_methods` ke tenant induk dan catatan pembayaran yang memakainya. */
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

/** Relasi `shifts` ke tenant, outlet, kasir penanggung jawab, dan daftar penjualan. */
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

/** Relasi `sales` ke tenant, outlet, shift, kasir, pem-void, baris item, dan pembayaran. */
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

/** Relasi `sale_items` ke tenant, header penjualan, dan item katalog asal. */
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

/** Relasi `payments` ke tenant, header penjualan, dan master metode pembayaran. */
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

/** Relasi `stock_levels` ke tenant, outlet, dan item terkait saldo stok. */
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

/** Relasi `stock_ledger` ke tenant, outlet, item, dan user pembuat mutasi stok. */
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

/** Relasi `audit_logs` ke tenant dan user pelaku aksi (nullable). */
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

/** Relasi `analytics_events` ke tenant pemilik event. */
export const analyticsEventsRelations = relations(
  analyticsEvents,
  ({ one }) => ({
    tenant: one(tenants, {
      fields: [analyticsEvents.tenantId],
      references: [tenants.id],
    }),
  }),
);
