import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import mysql from "mysql2/promise";

const DB_NAME_PATTERN = /^[a-zA-Z0-9_]{1,64}$/;

interface ParsedCliArgs {
  confirm: boolean;
  seed: boolean;
  help: boolean;
}

interface ParsedDatabaseConfig {
  adminUri: string;
  dbName: string;
  hostLabel: string;
}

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

function printUsage(): void {
  console.log("Penggunaan: npm run db:fresh -- --confirm [--seed]");
  console.log("");
  console.log("Opsi:");
  console.log(
    "  --confirm    Wajib untuk konfirmasi penghapusan dan pembuatan ulang database",
  );
  console.log(
    "  --seed       Jalankan data demo lokal setelah migrasi selesai",
  );
  console.log("  --help, -h   Tampilkan panduan ini");
}

function parseCliArgs(argv: string[]): ParsedCliArgs {
  let confirm = false;
  let seed = false;
  let help = false;

  for (const arg of argv) {
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--confirm") {
      confirm = true;
      continue;
    }
    if (arg === "--seed") {
      seed = true;
      continue;
    }
    throw new Error(`Opsi tidak dikenal: ${arg}`);
  }

  return { confirm, seed, help };
}

function assertNotProduction(): void {
  if (process.env.NODE_ENV?.trim().toLowerCase() === "production") {
    throw new Error(
      "Reset database ditolak karena NODE_ENV=production. Script ini hanya untuk development lokal.",
    );
  }
}

function parseMysqlDatabaseConfig(rawUrl?: string): ParsedDatabaseConfig {
  const trimmed = rawUrl?.trim();
  if (!trimmed) {
    throw new Error("Variabel lingkungan DATABASE_URL belum diatur.");
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmed);
  } catch {
    throw new Error("Format DATABASE_URL tidak valid.");
  }

  if (parsedUrl.protocol !== "mysql:" && parsedUrl.protocol !== "mysql2:") {
    throw new Error(
      "DATABASE_URL harus menggunakan protokol mysql:// atau mysql2://.",
    );
  }

  if (!parsedUrl.hostname) {
    throw new Error("Host pada DATABASE_URL tidak boleh kosong.");
  }

  let dbName: string;
  try {
    dbName = decodeURIComponent(parsedUrl.pathname.replace(/^\/+/, ""));
  } catch {
    throw new Error("Nama database pada DATABASE_URL tidak valid.");
  }

  if (!DB_NAME_PATTERN.test(dbName)) {
    throw new Error(
      `Nama database "${dbName}" tidak valid. Hanya huruf, angka, dan garis bawah (1-64 karakter) yang diizinkan.`,
    );
  }

  const adminUrl = new URL(parsedUrl.toString());
  adminUrl.pathname = "/";

  const port = parsedUrl.port || "3306";
  return {
    adminUri: adminUrl.toString(),
    dbName,
    hostLabel: `${parsedUrl.hostname}:${port}`,
  };
}

async function recreateDatabase(config: ParsedDatabaseConfig): Promise<void> {
  console.log(
    `Menghapus dan membuat ulang database "${config.dbName}" di ${config.hostLabel}...`,
  );

  const connection = await mysql.createConnection({
    uri: config.adminUri,
  });

  try {
    // Identifier is validated strictly against /^[a-zA-Z0-9_]{1,64}$/.
    await connection.query(`DROP DATABASE IF EXISTS \`${config.dbName}\``);
    await connection.query(
      `CREATE DATABASE \`${config.dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
    );
  } finally {
    await connection.end();
  }

  console.log(
    `Database "${config.dbName}" berhasil dibuat ulang (utf8mb4_unicode_ci).`,
  );
}

function runDrizzleMigrations(): void {
  console.log("\nMenjalankan migrasi Drizzle...");

  // Invoke drizzle-kit's local bin directly with Node to avoid DEP0190 and
  // shell concatenation while keeping Windows execution clean.
  const drizzleKitBin = path.resolve(
    process.cwd(),
    "node_modules",
    "drizzle-kit",
    "bin.cjs",
  );
  if (!existsSync(drizzleKitBin)) {
    throw new Error(
      `Binary drizzle-kit tidak ditemukan di "${drizzleKitBin}". Jalankan "npm install" terlebih dahulu.`,
    );
  }

  const result = spawnSync(process.execPath, [drizzleKitBin, "migrate"], {
    stdio: "inherit",
    env: process.env,
  });

  if (result.error) {
    throw new Error(`Gagal menjalankan migrasi Drizzle: ${result.error.message}`);
  }

  if (result.status !== 0) {
    const reason =
      result.signal !== null
        ? `signal ${result.signal}`
        : `exit code ${String(result.status)}`;
    throw new Error(`Migrasi Drizzle gagal (${reason}).`);
  }

  console.log("\nMigrasi Drizzle selesai.");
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

  assertNotProduction();

  if (!args.confirm) {
    console.error(
      "PERINGATAN: Perintah ini akan menghapus seluruh tabel dan data pada database lokal.",
    );
    console.error(
      "Untuk melanjutkan, jalankan salah satu perintah berikut secara eksplisit:",
    );
    console.error("  npm run db:fresh -- --confirm");
    console.error("  npm run db:fresh -- --confirm --seed");
    process.exitCode = 1;
    return;
  }

  const dbConfig = parseMysqlDatabaseConfig(process.env.DATABASE_URL);
  await recreateDatabase(dbConfig);
  runDrizzleMigrations();

  if (args.seed) {
    console.log("");
    const seedModule = await import("./db-seed");
    try {
      await seedModule.runDemoSeed();
    } finally {
      await seedModule.closeSeedPool();
    }
  }

  console.log("\nReset database selesai.");
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`Gagal menjalankan db:fresh: ${message}`);
  process.exitCode = 1;
});
