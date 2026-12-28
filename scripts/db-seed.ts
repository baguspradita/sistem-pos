import { existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { PaymentMethodType, UserRole } from "@/db/schema.mysql";
import type { PaymentMethodDto } from "@/services/payment-method.service";
import type { TenantContext } from "@/services/tenant-context";

const DEMO_BUSINESS_NAME = "Warung Nusantara Demo";
const DEMO_BUSINESS_TYPE = "fnb" as const;
const DEMO_TIMEZONE = "Asia/Jakarta" as const;
const DEMO_PHONE = "0812-3456-7890";
const DEMO_ADDRESS = "Jl. Malioboro No. 88, Yogyakarta";
const DEMO_RECEIPT_HEADER = "Warung Nusantara Demo - Masakan Rumahan & Kopi";
const DEMO_RECEIPT_FOOTER = "Terima kasih telah berkunjung! Selamat menikmati.";
const DEMO_PASSWORD = "Demo1234!";

const OWNER_NAME = "Budi Santoso";
const OWNER_EMAIL = "pemilik@demo.id";
const MANAGER_NAME = "Rina Wijaya";
const MANAGER_EMAIL = "manajer@demo.id";
const CASHIER_NAME = "Dina Putri";
const CASHIER_EMAIL = "kasir@demo.id";

const OPENING_CASH = 200_000;
const VOID_REASON = "Salah input pesanan pelanggan";
const STOCK_IN_REASON = "Stok awal data demo";
const BYTES_PER_KB = 1024;
const MENU_IMAGE_FILE_NAME_PATTERN = /^[a-z0-9-]+\.(?:jpg|jpeg|png|webp)$/i;

interface DemoCategorySeed {
  name: string;
  sortOrder: number;
}

interface DemoPaymentMethodSeed {
  name: string;
  type: PaymentMethodType;
  requiresReference: boolean;
  sortOrder: number;
}

interface DemoItemSeed {
  sku: string;
  name: string;
  categoryName: string;
  unitName: string;
  price: number;
  isFavorite: boolean;
  imageFileName: string;
  initialStock: number;
}

interface DemoSaleLineSeed {
  sku: string;
  quantity: number;
}

interface DemoSaleSeed {
  idempotencyKey: string;
  paymentMethodName: string;
  cashReceived?: number;
  referenceNumber?: string;
  lines: readonly DemoSaleLineSeed[];
  voided: boolean;
}

interface SeededSaleSummary {
  receiptNumber: string;
  status: "completed" | "voided";
  paymentMethodName: string;
  total: number;
  itemCount: number;
}

const DEMO_CATEGORIES: readonly DemoCategorySeed[] = [
  { name: "Makanan", sortOrder: 1 },
  { name: "Minuman", sortOrder: 2 },
  { name: "Cemilan", sortOrder: 3 },
];

const DEMO_PAYMENT_METHODS: readonly DemoPaymentMethodSeed[] = [
  { name: "Tunai", type: "cash", requiresReference: false, sortOrder: 1 },
  { name: "QRIS", type: "non_cash", requiresReference: true, sortOrder: 2 },
  {
    name: "Transfer Bank",
    type: "non_cash",
    requiresReference: true,
    sortOrder: 3,
  },
  {
    name: "Debit / EDC",
    type: "non_cash",
    requiresReference: true,
    sortOrder: 4,
  },
];

// Initial stock is calibrated so after the 5 completed sales (and 1 voided
// sale whose stock is restored), Ayam Bakar Madu ends at 4 and Brownies
// Panggang ends at 3 (both <= LOW_STOCK_THRESHOLD_UNITS = 5).
const DEMO_ITEMS: readonly DemoItemSeed[] = [
  {
    sku: "MKN-001",
    name: "Nasi Goreng Spesial",
    categoryName: "Makanan",
    unitName: "porsi",
    price: 28_000,
    isFavorite: true,
    imageFileName: "nasi-goreng.jpg",
    initialStock: 34,
  },
  {
    sku: "MKN-002",
    name: "Ayam Bakar Madu",
    categoryName: "Makanan",
    unitName: "porsi",
    price: 32_000,
    isFavorite: true,
    imageFileName: "ayam-bakar.jpg",
    initialStock: 6,
  },
  {
    sku: "MKN-003",
    name: "Mie Tek-Tek Jawa",
    categoryName: "Makanan",
    unitName: "porsi",
    price: 24_000,
    isFavorite: false,
    imageFileName: "mie-tek-tek.jpg",
    initialStock: 27,
  },
  {
    sku: "MNM-001",
    name: "Es Kopi Susu Aren",
    categoryName: "Minuman",
    unitName: "pcs",
    price: 17_000,
    isFavorite: true,
    imageFileName: "kopi-susu.jpg",
    initialStock: 38,
  },
  {
    sku: "MNM-002",
    name: "Es Teh Manis",
    categoryName: "Minuman",
    unitName: "pcs",
    price: 8_000,
    isFavorite: true,
    imageFileName: "es-teh.jpg",
    initialStock: 43,
  },
  {
    sku: "MNM-003",
    name: "Teh Tarik Hangat",
    categoryName: "Minuman",
    unitName: "pcs",
    price: 14_000,
    isFavorite: false,
    imageFileName: "teh-tarik.jpg",
    initialStock: 30,
  },
  {
    sku: "CML-001",
    name: "Kentang Goreng",
    categoryName: "Cemilan",
    unitName: "pcs",
    price: 16_000,
    isFavorite: false,
    imageFileName: "kentang-goreng.jpg",
    initialStock: 24,
  },
  {
    sku: "CML-002",
    name: "Roti Bakar Coklat",
    categoryName: "Cemilan",
    unitName: "pcs",
    price: 18_000,
    isFavorite: false,
    imageFileName: "roti-bakar.jpg",
    initialStock: 21,
  },
  {
    sku: "CML-003",
    name: "Brownies Panggang",
    categoryName: "Cemilan",
    unitName: "pcs",
    price: 18_000,
    isFavorite: false,
    imageFileName: "brownies.jpg",
    initialStock: 5,
  },
];

const DEMO_SALES: readonly DemoSaleSeed[] = [
  {
    idempotencyKey: "seed-sale-000001-tunai-change",
    paymentMethodName: "Tunai",
    cashReceived: 100_000,
    lines: [
      { sku: "MKN-001", quantity: 2 },
      { sku: "MNM-002", quantity: 2 },
    ],
    voided: false,
  },
  {
    idempotencyKey: "seed-sale-000002-qris-order",
    paymentMethodName: "QRIS",
    referenceNumber: "QRIS-DEMO-0001",
    lines: [
      { sku: "MKN-002", quantity: 1 },
      { sku: "MNM-001", quantity: 2 },
      { sku: "CML-001", quantity: 1 },
    ],
    voided: false,
  },
  {
    idempotencyKey: "seed-sale-000003-tunai-exact",
    paymentMethodName: "Tunai",
    cashReceived: 76_000,
    lines: [
      { sku: "MKN-003", quantity: 2 },
      { sku: "MNM-003", quantity: 2 },
    ],
    voided: false,
  },
  {
    idempotencyKey: "seed-sale-000004-transfer-order",
    paymentMethodName: "Transfer Bank",
    referenceNumber: "TRF-DEMO-0001",
    lines: [
      { sku: "MKN-001", quantity: 2 },
      { sku: "CML-002", quantity: 1 },
      { sku: "CML-003", quantity: 2 },
    ],
    voided: false,
  },
  {
    idempotencyKey: "seed-sale-000005-qris-order",
    paymentMethodName: "QRIS",
    referenceNumber: "QRIS-DEMO-0002",
    lines: [
      { sku: "MKN-002", quantity: 1 },
      { sku: "MNM-001", quantity: 1 },
      { sku: "MNM-002", quantity: 1 },
      { sku: "CML-001", quantity: 1 },
    ],
    voided: false,
  },
  {
    idempotencyKey: "seed-sale-000006-tunai-voided",
    paymentMethodName: "Tunai",
    cashReceived: 50_000,
    lines: [
      { sku: "MKN-002", quantity: 1 },
      { sku: "CML-003", quantity: 1 },
    ],
    voided: true,
  },
];

let loadedPool: { end: () => Promise<void> } | null = null;

function loadDotEnvIfPresent(): void {
  const envPath = path.resolve(process.cwd(), ".env");
  if (!existsSync(envPath) || typeof process.loadEnvFile !== "function") {
    return;
  }
  try {
    process.loadEnvFile(envPath);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code !== "ENOENT") {
      throw error;
    }
  }
}

function assertNotProduction(): void {
  if (process.env.NODE_ENV?.trim().toLowerCase() === "production") {
    throw new Error(
      "Seeding demo ditolak karena NODE_ENV=production. Script ini hanya untuk development lokal.",
    );
  }
}

function formatRupiahPlain(amount: number): string {
  return `Rp ${amount.toLocaleString("id-ID")}`;
}

function formatQuantityDecimal(quantity: number): string {
  return `${quantity}.000`;
}

function normalizePathForCompare(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

async function readDemoMenuImage(
  menuRealDir: string,
  fileName: string,
): Promise<Buffer> {
  if (!MENU_IMAGE_FILE_NAME_PATTERN.test(fileName)) {
    throw new Error(`Nama file gambar menu demo tidak valid: "${fileName}".`);
  }
  const candidatePath = path.resolve(menuRealDir, fileName);
  const realTarget = await fs.realpath(/*turbopackIgnore: true*/ candidatePath);
  const baseNormalized = normalizePathForCompare(menuRealDir);
  const prefix = baseNormalized.endsWith(path.sep)
    ? baseNormalized
    : `${baseNormalized}${path.sep}`;
  if (!normalizePathForCompare(realTarget).startsWith(prefix)) {
    throw new Error(
      `File gambar menu demo berada di luar direktori sumber: "${fileName}".`,
    );
  }
  const stat = await fs.stat(realTarget);
  if (!stat.isFile()) {
    throw new Error(`Sumber gambar menu demo bukan file: "${fileName}".`);
  }
  return fs.readFile(realTarget);
}

function toTenantContext(
  tenantId: string,
  userId: string,
  role: UserRole,
): TenantContext {
  return { tenantId, userId, role };
}

function printSummary(params: {
  lowStockThreshold: number;
  stockItems: Array<{ name: string; sku: string | null; quantity: string; unitSymbol: string }>;
  sales: SeededSaleSummary[];
  openingCash: number;
  completedCashSales: number;
  expectedCash: number;
  cashDifference: number;
}): void {
  const completedSales = params.sales.filter((sale) => sale.status === "completed");
  const voidedSales = params.sales.filter((sale) => sale.status === "voided");
  const completedTotal = completedSales.reduce((sum, sale) => sum + sale.total, 0);
  const lowStockItems = params.stockItems.filter(
    (item) => Number(item.quantity) <= params.lowStockThreshold,
  );

  console.log("\n=== Ringkasan Akun Demo (Kata Sandi: Demo1234!) ===");
  console.table([
    { Peran: "Pemilik (owner)", Nama: OWNER_NAME, Email: OWNER_EMAIL },
    { Peran: "Manajer (manager)", Nama: MANAGER_NAME, Email: MANAGER_EMAIL },
    { Peran: "Kasir (cashier)", Nama: CASHIER_NAME, Email: CASHIER_EMAIL },
  ]);

  console.log("\n=== Ringkasan Menu & Stok Akhir ===");
  console.table(
    params.stockItems.map((item) => {
      const qty = Number(item.quantity);
      return {
        SKU: item.sku ?? "-",
        Menu: item.name,
        StokAkhir: `${qty} ${item.unitSymbol}`,
        Status: qty <= params.lowStockThreshold ? "Menipis" : "Aman",
      };
    }),
  );

  console.log(
    `Stok menipis (<= ${params.lowStockThreshold}): ${lowStockItems.length} menu (${lowStockItems
      .map((item) => `${item.name}: ${Number(item.quantity)} ${item.unitSymbol}`)
      .join(", ")})`,
  );

  console.log("\n=== Ringkasan Transaksi Demo ===");
  console.table(
    params.sales.map((sale) => ({
      NoStruk: sale.receiptNumber,
      Status: sale.status,
      Metode: sale.paymentMethodName,
      JumlahItem: sale.itemCount,
      Total: formatRupiahPlain(sale.total),
    })),
  );

  console.log(
    `Transaksi selesai: ${completedSales.length} (${formatRupiahPlain(completedTotal)}), dibatalkan: ${voidedSales.length}.`,
  );
  console.log(
    `Shift ditutup: modal awal ${formatRupiahPlain(params.openingCash)}, tunai bersih ${formatRupiahPlain(params.completedCashSales)}, kas akhir ${formatRupiahPlain(params.expectedCash)}, selisih ${formatRupiahPlain(params.cashDifference)}.`,
  );
}

/**
 * Closes the shared MySQL pool only if runDemoSeed() loaded "@/db" during this process.
 */
export async function closeSeedPool(): Promise<void> {
  if (!loadedPool) {
    return;
  }
  const poolToClose = loadedPool;
  loadedPool = null;
  await poolToClose.end();
}

export async function runDemoSeed(): Promise<void> {
  loadDotEnvIfPresent();
  assertNotProduction();

  // Dynamic imports ensure .env is loaded before src/db/index.ts reads DATABASE_URL.
  const [
    { eq },
    { db, pool },
    { users },
    { isSingleTenantMode },
    { LOW_STOCK_THRESHOLD_UNITS },
    { hasAnyTenant },
    { registerOwnerAndTenant },
    { updateTenantSettings },
    { createUser, listTenantOutlets },
    { createPaymentMethod, listPaymentMethods, updatePaymentMethod },
    { createCategory, createItem, listUnits, updateItemImageUrl },
    { optimizeItemImage },
    { deleteItemImage, saveItemImage },
    { getStorageDriver },
    { MAX_ITEM_IMAGE_URL_LENGTH },
    { adjustStock, listStockOverview },
    { closeShift, getCurrentShift, openShift },
    { createSale },
    { voidSale },
  ] = await Promise.all([
    import("drizzle-orm"),
    import("@/db"),
    import("@/db/schema.mysql"),
    import("@/lib/config/app-mode"),
    import("@/lib/constants/limits"),
    import("@/repositories/outlet.repository"),
    import("@/services/auth.service"),
    import("@/services/tenant.service"),
    import("@/services/user.service"),
    import("@/services/payment-method.service"),
    import("@/services/catalog.service"),
    import("@/lib/storage/image-optimizer"),
    import("@/lib/storage/item-image"),
    import("@/lib/storage/object-storage"),
    import("@/lib/validators/catalog"),
    import("@/services/stock.service"),
    import("@/services/shift.service"),
    import("@/services/checkout.service"),
    import("@/services/void.service"),
  ]);

  loadedPool = pool;

  const existingOwner = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, OWNER_EMAIL))
    .limit(1);

  if (existingOwner.length > 0) {
    console.log(
      `Data demo (${OWNER_EMAIL}) sudah ada. Melewati seeding.`,
    );
    return;
  }

  if (isSingleTenantMode() && (await hasAnyTenant(db))) {
    throw new Error(
      "Database sudah memiliki data usaha lain saat SINGLE_TENANT_MODE aktif. Jalankan 'npm run db:fresh -- --confirm --seed' untuk mereset database lokal terlebih dahulu.",
    );
  }

  console.log("Memulai seeding data demo lokal Warung Nusantara Demo...");

  const ownerAuth = await registerOwnerAndTenant({
    businessName: DEMO_BUSINESS_NAME,
    businessType: DEMO_BUSINESS_TYPE,
    timezone: DEMO_TIMEZONE,
    ownerName: OWNER_NAME,
    email: OWNER_EMAIL,
    password: DEMO_PASSWORD,
  });

  const tenantId = ownerAuth.tenant.id;
  const ownerCtx = toTenantContext(tenantId, ownerAuth.user.id, "owner");

  const tenantOutlets = await listTenantOutlets(ownerCtx);
  const mainOutlet = tenantOutlets[0];
  if (!mainOutlet) {
    throw new Error("Outlet Utama gagal ditemukan setelah registrasi usaha.");
  }
  const outletId = mainOutlet.id;

  await updateTenantSettings(ownerCtx, {
    phone: DEMO_PHONE,
    address: DEMO_ADDRESS,
    receiptWidth: 58,
    receiptHeader: DEMO_RECEIPT_HEADER,
    receiptFooter: DEMO_RECEIPT_FOOTER,
    moduleStock: true,
    moduleShift: true,
    onboardingCompleted: true,
  });

  const managerUser = await createUser(ownerCtx, {
    name: MANAGER_NAME,
    email: MANAGER_EMAIL,
    password: DEMO_PASSWORD,
    role: "manager",
    outletIds: [outletId],
  });
  const cashierUser = await createUser(ownerCtx, {
    name: CASHIER_NAME,
    email: CASHIER_EMAIL,
    password: DEMO_PASSWORD,
    role: "cashier",
    outletIds: [outletId],
  });

  const managerCtx = toTenantContext(tenantId, managerUser.id, "manager");
  const cashierCtx = toTenantContext(tenantId, cashierUser.id, "cashier");

  const existingMethods = await listPaymentMethods(ownerCtx, {
    includeInactive: true,
  });
  const methodByKey = new Map<string, PaymentMethodDto>(
    existingMethods.map((method) => [method.name.toLowerCase(), method]),
  );

  for (const desiredMethod of DEMO_PAYMENT_METHODS) {
    const key = desiredMethod.name.toLowerCase();
    const existing = methodByKey.get(key);
    if (!existing) {
      const created = await createPaymentMethod(ownerCtx, desiredMethod);
      methodByKey.set(key, created);
      continue;
    }
    if (!existing.isActive) {
      const reactivated = await updatePaymentMethod(ownerCtx, existing.id, {
        isActive: true,
      });
      methodByKey.set(key, reactivated);
    }
  }

  const categoryIdByKey = new Map<string, string>();
  for (const categorySeed of DEMO_CATEGORIES) {
    const createdCategory = await createCategory(ownerCtx, categorySeed);
    categoryIdByKey.set(createdCategory.name.toLowerCase(), createdCategory.id);
  }

  const tenantUnits = await listUnits(ownerCtx);
  const unitIdByKey = new Map(
    tenantUnits.map((unit) => [unit.name.toLowerCase(), unit.id]),
  );

  const menuImageDir = path.resolve(process.cwd(), "public", "images", "menu");
  const menuRealDir = await fs.realpath(/*turbopackIgnore: true*/ menuImageDir);
  const storageDriver = getStorageDriver();
  let uploadedPhotoCount = 0;
  let totalOriginalBytes = 0;
  let totalOptimizedBytes = 0;

  const itemBySku = new Map<string, { id: string; name: string; price: number }>();
  for (const itemSeed of DEMO_ITEMS) {
    const categoryId = categoryIdByKey.get(itemSeed.categoryName.toLowerCase());
    if (!categoryId) {
      throw new Error(`Kategori "${itemSeed.categoryName}" tidak ditemukan.`);
    }
    const unitId = unitIdByKey.get(itemSeed.unitName.toLowerCase());
    if (!unitId) {
      throw new Error(`Satuan "${itemSeed.unitName}" tidak ditemukan.`);
    }

    const createdItem = await createItem(ownerCtx, {
      type: "barang",
      name: itemSeed.name,
      sku: itemSeed.sku,
      categoryId,
      unitId,
      price: itemSeed.price,
      trackStock: true,
      isFavorite: itemSeed.isFavorite,
      imageUrl: null,
    });

    const rawBuffer = await readDemoMenuImage(menuRealDir, itemSeed.imageFileName);
    const optimized = await optimizeItemImage(rawBuffer);
    const saved = await saveItemImage(tenantId, createdItem.id, optimized.buffer);

    const version = Date.now();
    let imageUrl: string;
    if (saved.publicUrl !== null) {
      const versioned = `${saved.publicUrl}?v=${version}`;
      if (versioned.length > MAX_ITEM_IMAGE_URL_LENGTH) {
        await deleteItemImage(tenantId, createdItem.id).catch(() => undefined);
        throw new Error(
          `URL publik foto item "${itemSeed.name}" melebihi batas maksimal ${MAX_ITEM_IMAGE_URL_LENGTH} karakter.`,
        );
      }
      imageUrl = versioned;
    } else {
      imageUrl = `/api/items/${createdItem.id}/image?v=${version}`;
    }

    try {
      await updateItemImageUrl(ownerCtx, createdItem.id, imageUrl);
    } catch (error) {
      await deleteItemImage(tenantId, createdItem.id).catch(() => undefined);
      throw error;
    }

    uploadedPhotoCount += 1;
    totalOriginalBytes += optimized.originalSize;
    totalOptimizedBytes += optimized.optimizedSize;

    await adjustStock(ownerCtx, {
      outletId,
      itemId: createdItem.id,
      type: "purchase_in",
      quantityDelta: formatQuantityDecimal(itemSeed.initialStock),
      reason: STOCK_IN_REASON,
    });

    itemBySku.set(itemSeed.sku, {
      id: createdItem.id,
      name: createdItem.name,
      price: createdItem.price,
    });
  }

  console.log(
    `Foto menu diunggah: ${uploadedPhotoCount}/${DEMO_ITEMS.length} gambar dioptimasi (${(totalOriginalBytes / BYTES_PER_KB).toFixed(1)} KB -> ${(totalOptimizedBytes / BYTES_PER_KB).toFixed(1)} KB) ke storage "${storageDriver}".`,
  );

  await openShift(cashierCtx, {
    outletId,
    openingCash: OPENING_CASH,
  });

  const seededSales: SeededSaleSummary[] = [];
  let completedCashSales = 0;

  for (const saleSeed of DEMO_SALES) {
    const paymentMethod = methodByKey.get(
      saleSeed.paymentMethodName.toLowerCase(),
    );
    if (!paymentMethod) {
      throw new Error(
        `Metode pembayaran "${saleSeed.paymentMethodName}" tidak ditemukan.`,
      );
    }

    let clientTotal = 0;
    const itemsPayload = saleSeed.lines.map((line) => {
      const item = itemBySku.get(line.sku);
      if (!item) {
        throw new Error(`Item dengan SKU "${line.sku}" tidak ditemukan.`);
      }
      clientTotal += item.price * line.quantity;
      return {
        itemId: item.id,
        quantity: formatQuantityDecimal(line.quantity),
      };
    });

    const createdSale = await createSale(cashierCtx, {
      outletId,
      idempotencyKey: saleSeed.idempotencyKey,
      clientTotal,
      items: itemsPayload,
      payment:
        paymentMethod.type === "cash"
          ? {
              methodId: paymentMethod.id,
              cashReceived: saleSeed.cashReceived,
            }
          : {
              methodId: paymentMethod.id,
              referenceNumber: saleSeed.referenceNumber,
            },
    });

    if (saleSeed.voided) {
      await voidSale(managerCtx, createdSale.id, { reason: VOID_REASON });
    } else if (paymentMethod.type === "cash") {
      completedCashSales += createdSale.total;
    }

    seededSales.push({
      receiptNumber: createdSale.receiptNumber,
      status: saleSeed.voided ? "voided" : "completed",
      paymentMethodName: paymentMethod.name,
      total: createdSale.total,
      itemCount: saleSeed.lines.reduce((sum, line) => sum + line.quantity, 0),
    });
  }

  const activeShiftState = await getCurrentShift(cashierCtx, outletId);
  const expectedCash = OPENING_CASH + completedCashSales;
  if (
    !activeShiftState.shift ||
    activeShiftState.shift.expectedCash !== expectedCash
  ) {
    throw new Error(
      `Perhitungan kas shift tidak cocok: server=${String(activeShiftState.shift?.expectedCash)}, lokal=${expectedCash}.`,
    );
  }

  const closedShift = await closeShift(cashierCtx, {
    outletId,
    actualCash: expectedCash,
  });

  const stockOverview = await listStockOverview(ownerCtx, { outletId });
  printSummary({
    lowStockThreshold: LOW_STOCK_THRESHOLD_UNITS,
    stockItems: stockOverview.items.map((item) => ({
      name: item.name,
      sku: item.sku,
      quantity: item.quantity,
      unitSymbol: item.unitSymbol,
    })),
    sales: seededSales,
    openingCash: OPENING_CASH,
    completedCashSales,
    expectedCash,
    cashDifference: closedShift.cashDifference ?? 0,
  });

  console.log("\nSeeding data demo lokal selesai.");
}

function isMainModule(): boolean {
  const entryPath = process.argv[1];
  if (!entryPath) {
    return false;
  }
  return import.meta.url === pathToFileURL(path.resolve(entryPath)).href;
}

if (isMainModule()) {
  runDemoSeed()
    .catch((error) => {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`Gagal menjalankan seeding demo: ${message}`);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeSeedPool();
    });
}
