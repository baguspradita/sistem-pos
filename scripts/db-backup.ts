/**
 * @file scripts/db-backup.ts
 * Utilitas backup database MySQL lintas platform menggunakan `mysqldump`.
 *
 * Prinsip keamanan yang diterapkan:
 * - Password database TIDAK pernah diteruskan lewat argumen CLI `mysqldump`;
 *   hanya diteruskan melalui variabel lingkungan `MYSQL_PWD` pada proses anak.
 * - Nilai `DATABASE_URL` dan password tidak pernah dicetak ke log maupun stderr.
 * - Flag `--single-transaction --routines --triggers` menghasilkan dump InnoDB
 *   yang konsisten tanpa mengunci tabel selama proses backup berlangsung.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/** Direktori default penyimpanan file SQL backup (diabaikan oleh `.gitignore`). */
const DEFAULT_BACKUP_DIR = "backups";
/** Pola ketat nama database MySQL untuk mencegah karakter berbahaya pada argumen. */
const DB_NAME_PATTERN = /^[a-zA-Z0-9_]{1,64}$/;
/** Faktor konversi byte ke KB dan MB untuk ringkasan ukuran file. */
const BYTES_PER_KB = 1024;
const BYTES_PER_MB = 1024 * 1024;

/** Hasil parsing argumen CLI backup database. */
interface ParsedCliArgs {
  outDir: string;
  help: boolean;
}

/** Konfigurasi koneksi MySQL hasil parsing `DATABASE_URL`. */
interface ParsedBackupDbConfig {
  host: string;
  port: string;
  user: string;
  password: string;
  dbName: string;
}

/**
 * Memuat file `.env` dari root proyek bila tersedia agar `DATABASE_URL` terbaca.
 */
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

/** Menampilkan panduan penggunaan CLI backup database. */
function printUsage(): void {
  console.log("Penggunaan: npm run db:backup -- [opsi]");
  console.log("");
  console.log("Opsi:");
  console.log(
    `  --out-dir <path>   Direktori tujuan file backup (default: ${DEFAULT_BACKUP_DIR}/)`,
  );
  console.log("  --help, -h         Tampilkan panduan ini");
}

/**
 * Mem-parsing argumen CLI, mendukung `--out-dir <path>` maupun `--out-dir=<path>`.
 *
 * @param argv Daftar argumen setelah nama script (`process.argv.slice(2)`).
 */
function parseCliArgs(argv: string[]): ParsedCliArgs {
  let outDir = DEFAULT_BACKUP_DIR;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--out-dir") {
      const nextValue = argv[i + 1]?.trim();
      if (!nextValue || nextValue.startsWith("-")) {
        throw new Error("Opsi --out-dir membutuhkan nilai path direktori.");
      }
      outDir = nextValue;
      i += 1;
      continue;
    }
    if (arg.startsWith("--out-dir=")) {
      const rawValue = arg.slice("--out-dir=".length).trim();
      if (!rawValue) {
        throw new Error("Opsi --out-dir membutuhkan nilai path direktori.");
      }
      outDir = rawValue;
      continue;
    }
    throw new Error(`Opsi tidak dikenal: ${arg}`);
  }

  return { outDir, help };
}

/**
 * Mengurai `DATABASE_URL` menjadi komponen koneksi yang aman tanpa pernah mencetak
 * password atau URL mentah pada pesan error.
 *
 * @param rawUrl Nilai mentah `process.env.DATABASE_URL`.
 */
function parseBackupDatabaseConfig(rawUrl?: string): ParsedBackupDbConfig {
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

  const host = parsedUrl.hostname.trim();
  if (!host || host.startsWith("-") || /\s/.test(host)) {
    throw new Error("Host pada DATABASE_URL tidak valid.");
  }

  let dbName: string;
  let user: string;
  let password: string;
  try {
    dbName = decodeURIComponent(parsedUrl.pathname.replace(/^\/+/, ""));
    user = decodeURIComponent(parsedUrl.username);
    password = decodeURIComponent(parsedUrl.password);
  } catch {
    throw new Error("Komponen kredensial atau nama database pada DATABASE_URL tidak valid.");
  }

  if (!DB_NAME_PATTERN.test(dbName)) {
    throw new Error(
      "Nama database tidak valid. Hanya huruf, angka, dan garis bawah (1-64 karakter) yang diizinkan.",
    );
  }

  const port = parsedUrl.port || "3306";
  if (!/^\d+$/.test(port)) {
    throw new Error("Port pada DATABASE_URL tidak valid.");
  }

  return { host, port, user, password, dbName };
}

/** Mengubah angka menjadi string dua digit dengan nol di depan. */
function padTwoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * Menghasilkan stempel waktu UTC berformat `YYYYMMDD-HHmmss` untuk nama file backup.
 *
 * @param date Objek waktu acuan.
 */
function formatBackupTimestampUtc(date: Date): string {
  const year = date.getUTCFullYear();
  const month = padTwoDigits(date.getUTCMonth() + 1);
  const day = padTwoDigits(date.getUTCDate());
  const hour = padTwoDigits(date.getUTCHours());
  const minute = padTwoDigits(date.getUTCMinutes());
  const second = padTwoDigits(date.getUTCSeconds());
  return `${year}${month}${day}-${hour}${minute}${second}`;
}

/** Memformat ukuran file backup agar mudah dibaca manusia. */
function formatFileSize(bytes: number): string {
  if (bytes >= BYTES_PER_MB) {
    return `${(bytes / BYTES_PER_MB).toFixed(2)} MB (${bytes} bytes)`;
  }
  if (bytes >= BYTES_PER_KB) {
    return `${(bytes / BYTES_PER_KB).toFixed(2)} KB (${bytes} bytes)`;
  }
  return `${bytes} bytes`;
}

/**
 * Menyensor kemungkinan URL koneksi atau password dari output stderr `mysqldump`
 * sebelum ditampilkan ke operator.
 *
 * @param rawStderr Pesan stderr mentah dari proses `mysqldump`.
 * @param password Password database yang sedang dipakai agar tidak bocor.
 */
function sanitizeDumpErrorOutput(rawStderr: string, password: string): string {
  let sanitized = rawStderr.replace(/\bmysql2?:\/\/\S+/gi, "[REDACTED_URL]");
  if (password) {
    sanitized = sanitized.split(password).join("[REDACTED]");
  }
  return sanitized.trim();
}

/** Menghapus file backup parsial bila eksekusi `mysqldump` gagal. */
function removePartialFileQuietly(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch {
    // Abaikan jika file memang belum sempat dibuat atau sudah tidak ada.
  }
}

/**
 * Menjalankan `mysqldump` untuk membuat file backup `.sql` yang konsisten.
 *
 * @param config Parameter koneksi hasil parsing `DATABASE_URL`.
 * @param outputPath Path absolut file `.sql` tujuan.
 */
function runMysqlDump(config: ParsedBackupDbConfig, outputPath: string): void {
  const dumpArgs = [
    `--host=${config.host}`,
    `--port=${config.port}`,
    ...(config.user ? [`--user=${config.user}`] : []),
    "--single-transaction",
    "--routines",
    "--triggers",
    `--result-file=${outputPath}`,
    config.dbName,
  ];

  // Teruskan password hanya melalui env `MYSQL_PWD` agar tidak terlihat di daftar argumen proses.
  const childEnv: NodeJS.ProcessEnv = { ...process.env };
  if (config.password) {
    childEnv.MYSQL_PWD = config.password;
  }

  const result = spawnSync("mysqldump", dumpArgs, {
    env: childEnv,
    encoding: "utf8",
    stdio: ["ignore", "ignore", "pipe"],
  });

  if (result.error) {
    removePartialFileQuietly(outputPath);
    const errCode = (result.error as NodeJS.ErrnoException).code;
    if (errCode === "ENOENT") {
      throw new Error(
        'Perintah "mysqldump" tidak ditemukan di sistem. Pastikan MySQL Client sudah terpasang dan tersedia pada PATH.',
      );
    }
    throw new Error(
      `Gagal menjalankan mysqldump (${errCode ?? "unknown error"}).`,
    );
  }

  if (result.status !== 0) {
    removePartialFileQuietly(outputPath);
    const reason =
      result.signal !== null
        ? `signal ${result.signal}`
        : `exit code ${String(result.status)}`;
    const safeStderr = sanitizeDumpErrorOutput(
      result.stderr ?? "",
      config.password,
    );
    const detailSuffix = safeStderr ? `\nDetail: ${safeStderr}` : "";
    throw new Error(`Backup mysqldump gagal (${reason}).${detailSuffix}`);
  }
}

/** Titik masuk eksekusi CLI untuk `npm run db:backup`. */
function main(): void {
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

  const config = parseBackupDatabaseConfig(process.env.DATABASE_URL);
  const outDirPath = path.resolve(process.cwd(), args.outDir);
  mkdirSync(outDirPath, { recursive: true });

  const fileName = `pos-umkm-${formatBackupTimestampUtc(new Date())}.sql`;
  const outputPath = path.join(outDirPath, fileName);

  console.log(
    `Memulai backup database "${config.dbName}" dari ${config.host}:${config.port}...`,
  );
  runMysqlDump(config, outputPath);

  const fileSizeBytes = statSync(outputPath).size;
  console.log("Backup database berhasil dibuat (timestamp UTC).");
  console.log(`Lokasi file: ${outputPath}`);
  console.log(`Ukuran file: ${formatFileSize(fileSizeBytes)}`);
}

/** Menentukan apakah file ini dijalankan langsung sebagai script utama. */
function isMainModule(): boolean {
  const entryPath = process.argv[1];
  if (!entryPath) {
    return false;
  }
  return import.meta.url === pathToFileURL(path.resolve(entryPath)).href;
}

if (isMainModule()) {
  try {
    main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Gagal menjalankan backup database: ${message}`);
    process.exitCode = 1;
  }
}