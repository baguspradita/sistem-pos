import { existsSync, promises as fs } from "node:fs";
import path from "node:path";

const BYTES_PER_KB = 1024;
const STATIC_MENU_IMAGE_PATTERN =
  /^\/images\/menu\/([a-z0-9-]+\.(?:jpg|jpeg|png|webp))$/i;

type ParsedCliArgs = {
  dryRun: boolean;
  help: boolean;
};

type MigrationRow = {
  id: string;
  tenantId: string;
  sku: string | null;
  name: string;
  imageUrl: string | null;
};

type MigrationError = {
  itemId: string;
  label: string;
  message: string;
};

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

function formatKb(bytes: number): string {
  return `${(bytes / BYTES_PER_KB).toFixed(1)} KB`;
}

function formatItemLabel(row: MigrationRow): string {
  return row.sku ? `${row.sku} / ${row.name}` : `${row.id} / ${row.name}`;
}

function normalizePathForCompare(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function printUsage(): void {
  console.log("Usage: npm run migrate:item-images -- [options]");
  console.log("");
  console.log("Options:");
  console.log(
    "  --dry-run   Preview matching items and optimized sizes without uploading or updating DB",
  );
  console.log("  --help, -h  Show this help message");
}

function parseCliArgs(argv: string[]): ParsedCliArgs {
  let dryRun = false;
  let help = false;

  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  return { dryRun, help };
}

function extractMenuFileName(imageUrl: string): string {
  const match = STATIC_MENU_IMAGE_PATTERN.exec(imageUrl);
  if (!match) {
    throw new Error(`Path gambar menu tidak valid: "${imageUrl}".`);
  }
  return match[1];
}

async function readStaticMenuImage(
  menuRealDir: string,
  fileName: string,
): Promise<Buffer> {
  const candidatePath = path.resolve(menuRealDir, fileName);
  const realTarget = await fs.realpath(/*turbopackIgnore: true*/ candidatePath);
  const baseNormalized = normalizePathForCompare(menuRealDir);
  const prefix = baseNormalized.endsWith(path.sep)
    ? baseNormalized
    : `${baseNormalized}${path.sep}`;
  if (!normalizePathForCompare(realTarget).startsWith(prefix)) {
    throw new Error(
      `File sumber berada di luar direktori public/images/menu: "${fileName}".`,
    );
  }
  const stat = await fs.stat(realTarget);
  if (!stat.isFile()) {
    throw new Error(`Path sumber bukan file reguler: "${fileName}".`);
  }
  return fs.readFile(realTarget);
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();

  let args: ParsedCliArgs;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Error: ${message}\n`);
    printUsage();
    process.exitCode = 1;
    return;
  }

  if (args.help) {
    printUsage();
    return;
  }

  // Dynamic imports ensure .env is loaded before src/db/index.ts reads DATABASE_URL.
  const [
    { and, asc, eq, like },
    { db, pool },
    { items },
    { optimizeItemImage },
    { deleteItemImage, saveItemImage },
    {
      buildPublicObjectUrl,
      getStorageDriver,
      resolveStorageKey,
    },
    { MAX_ITEM_IMAGE_URL_LENGTH },
  ] = await Promise.all([
    import("drizzle-orm"),
    import("@/db"),
    import("@/db/schema.mysql"),
    import("@/lib/storage/image-optimizer"),
    import("@/lib/storage/item-image"),
    import("@/lib/storage/object-storage"),
    import("@/lib/validators/catalog"),
  ]);

  try {
    const driver = getStorageDriver();
    const modeLabel = args.dryRun
      ? "DRY-RUN (no uploads or DB updates)"
      : "APPLY (upload and update DB)";

    console.log("=== Migrate Static Menu Item Images ===");
    console.log(`Mode:           ${modeLabel}`);
    console.log(`STORAGE_DRIVER: ${driver}`);

    const rows: MigrationRow[] = await db
      .select({
        id: items.id,
        tenantId: items.tenantId,
        sku: items.sku,
        name: items.name,
        imageUrl: items.imageUrl,
      })
      .from(items)
      .where(like(items.imageUrl, "/images/menu/%"))
      .orderBy(asc(items.tenantId), asc(items.sku), asc(items.name));

    console.log(`Matched items:  ${rows.length}`);

    if (rows.length === 0) {
      console.log("No static /images/menu/ item images to migrate.");
      return;
    }

    const menuDir = path.resolve(process.cwd(), "public", "images", "menu");
    const menuRealDir = await fs.realpath(/*turbopackIgnore: true*/ menuDir);

    let processedCount = 0;
    let totalOriginalBytes = 0;
    let totalOptimizedBytes = 0;
    const errors: MigrationError[] = [];

    for (const row of rows) {
      const label = formatItemLabel(row);
      try {
        if (!row.imageUrl) {
          throw new Error("image_url kosong.");
        }
        const fileName = extractMenuFileName(row.imageUrl);
        const rawBuffer = await readStaticMenuImage(menuRealDir, fileName);
        const optimized = await optimizeItemImage(rawBuffer);
        const relativeKey = `tenants/${row.tenantId}/items/${row.id}.${optimized.ext}`;
        const plannedStorageKey = resolveStorageKey(relativeKey);
        const version = Date.now();

        if (args.dryRun) {
          const previewPublicUrl = buildPublicObjectUrl(relativeKey);
          if (previewPublicUrl !== null) {
            const versioned = `${previewPublicUrl}?v=${version}`;
            if (versioned.length > MAX_ITEM_IMAGE_URL_LENGTH) {
              throw new Error(
                `URL publik melebihi batas maksimal ${MAX_ITEM_IMAGE_URL_LENGTH} karakter.`,
              );
            }
          }
          processedCount += 1;
          totalOriginalBytes += optimized.originalSize;
          totalOptimizedBytes += optimized.optimizedSize;
          console.log(
            `[DRY-RUN] ${label}: ${formatKb(optimized.originalSize)} -> ${formatKb(optimized.optimizedSize)} (${optimized.ext}) | key=${plannedStorageKey}`,
          );
          continue;
        }

        const saved = await saveItemImage(
          row.tenantId,
          row.id,
          optimized.buffer,
        );
        let imageUrl: string;
        if (saved.publicUrl !== null) {
          const versioned = `${saved.publicUrl}?v=${version}`;
          if (versioned.length > MAX_ITEM_IMAGE_URL_LENGTH) {
            await deleteItemImage(row.tenantId, row.id).catch(() => undefined);
            throw new Error(
              `URL publik melebihi batas maksimal ${MAX_ITEM_IMAGE_URL_LENGTH} karakter.`,
            );
          }
          imageUrl = versioned;
        } else {
          imageUrl = `/api/items/${row.id}/image?v=${version}`;
        }

        try {
          await db
            .update(items)
            .set({ imageUrl })
            .where(
              and(
                eq(items.id, row.id),
                eq(items.tenantId, row.tenantId),
                eq(items.imageUrl, row.imageUrl),
              ),
            );
        } catch (error) {
          await deleteItemImage(row.tenantId, row.id).catch(() => undefined);
          throw error;
        }

        processedCount += 1;
        totalOriginalBytes += optimized.originalSize;
        totalOptimizedBytes += optimized.optimizedSize;
        console.log(
          `[MIGRATED] ${label}: ${formatKb(optimized.originalSize)} -> ${formatKb(optimized.optimizedSize)} (${saved.ext}) | key=${saved.key}`,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push({ itemId: row.id, label, message });
        console.error(`[FAIL] ${label}: ${message}`);
      }
    }

    const savedBytes = totalOriginalBytes - totalOptimizedBytes;
    const savedPct =
      totalOriginalBytes > 0
        ? ((savedBytes / totalOriginalBytes) * 100).toFixed(1)
        : "0.0";

    console.log("\n=== Migration Summary ===");
    console.log(`Processed:  ${processedCount}/${rows.length}`);
    console.log(`Errors:     ${errors.length}`);
    console.log(
      `Total size: ${formatKb(totalOriginalBytes)} -> ${formatKb(totalOptimizedBytes)} (saved ${formatKb(savedBytes)}, ${savedPct}%)`,
    );

    if (errors.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    await pool.end().catch(() => undefined);
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Error: ${message}`);
  process.exitCode = 1;
});
