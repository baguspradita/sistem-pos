/**
 * @file object-storage.ts
 * Lapisan abstraksi penyimpanan objek hibrida (disk lokal vs S3-compatible).
 *
 * Arsitektur driver:
 * - `local` (default bila `STORAGE_DRIVER` kosong atau `"local"`): menyimpan file di
 *   `STORAGE_LOCAL_DIR` (atau `<cwd>/storage`), maupun override `localBaseDir` per domain.
 * - `s3` (`STORAGE_DRIVER="s3"`): kompatibel dengan Backblaze B2, Cloudflare R2, MinIO,
 *   maupun AWS S3 lewat `@aws-sdk/client-s3`.
 *
 * Jaminan keamanan dan keandalan yang ditegakkan di file ini:
 * 1. Validasi segmen key ketat (`validateSegments`): menolak `/`, `\`, karakter kontrol,
 *    `.`, `..`, dan karakter di luar `[a-zA-Z0-9._-]` untuk mencegah path traversal.
 * 2. Batas direktori disk lokal (`realpath` + `assertWithinBaseDir`): mencegah keluar
 *    dari direktori dasar termasuk melalui symlink.
 * 3. Penulisan lokal atomik: tulis ke file sementara (`flag: "wx"`, mode `0o600`) lalu
 *    `rename` ke target agar pembaca tidak pernah melihat file setengah jadi dan symlink
 *    lama terganti tanpa diikuti.
 * 4. Batas ukuran baca (`maxBytes`): pada S3 mengecek `ContentLength` dan membaca stream
 *    per potongan di `readStreamWithLimit` (langsung membatalkan/menghancurkan stream bila
 *    melebihi batas); pada lokal mengecek `stat.isFile()` dan `stat.size`.
 * 5. Caching `S3Client` berbasis sidik jari SHA-256 konfigurasi agar koneksi dipakai ulang
 *    dan otomatis di-destroy + dibuat ulang saat env kredensial/endpoint berubah.
 * 6. Penghapusan idempoten: error `ENOENT` (lokal) maupun `NoSuchKey`/`NotFound`/404 (S3)
 *    dianggap sukses tanpa melempar exception.
 */
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { AppError, ValidationError } from "@/lib/auth/errors";

/** Driver backend penyimpanan yang didukung. */
export type StorageDriver = "local" | "s3";

/** Konfigurasi lengkap koneksi S3-compatible yang dibaca dari environment variable. */
export interface S3StorageConfig {
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  keyPrefix: string;
  publicBaseUrl: string | null;
}

/** Antarmuka minimal `S3Client` agar implementasi mudah di-mock pada unit test. */
export interface S3ClientLike {
  send(command: unknown): Promise<unknown>;
  destroy?: () => void;
}

/** Parameter penulisan objek ke storage lokal maupun S3. */
export interface PutStorageObjectParams {
  key: string;
  body: Buffer;
  contentType: string;
  cacheControl?: string;
  localBaseDir?: string;
  localRelativePath?: string;
}

/** Hasil penyimpanan objek: key akhir (termasuk prefix S3 bila ada) dan URL publik opsional. */
export interface PutStorageObjectResult {
  key: string;
  publicUrl: string | null;
}

/** Parameter pembacaan objek beserta batas ukuran maksimum untuk mencegah kehabisan memori. */
export interface GetStorageObjectParams {
  key: string;
  maxBytes: number;
  localBaseDir?: string;
  localRelativePath?: string;
}

/** Hasil pembacaan objek: buffer isi file dan MIME type dari S3 (null pada disk lokal). */
export interface GetStorageObjectResult {
  buffer: Buffer;
  contentType: string | null;
}

/** Parameter penghapusan objek dari storage lokal maupun S3. */
export interface DeleteStorageObjectParams {
  key: string;
  localBaseDir?: string;
  localRelativePath?: string;
}

/** Ringkasan satu objek hasil operasi `listStorageObjects`. */
export type StoredObjectEntry = {
  key: string;
  size: number;
  lastModified: Date;
};

/** Parameter pemindaian daftar objek dengan filter prefix dan batas jumlah hasil. */
export interface ListStorageObjectsParams {
  prefix?: string;
  localBaseDir?: string;
  maxKeys?: number;
}

const DEFAULT_S3_REGION = "auto";
const DEFAULT_LIST_MAX_KEYS = 10_000;
const S3_LIST_PAGE_SIZE = 1000;
// Allowlist karakter aman per segmen key untuk mencegah path traversal dan karakter aneh di URL/OS.
const STORAGE_KEY_SEGMENT_PATTERN = /^[a-zA-Z0-9._-]+$/;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const TEMP_FILE_RANDOM_BYTES = 4;
// Permission file lokal dibatasi baca/tulis hanya oleh pemilik proses aplikasi (owner-only).
const LOCAL_FILE_MODE = 0o600;

// Cache instance S3Client tingkat modul beserta hash konfigurasinya untuk reuse koneksi HTTP.
let cachedS3Client: { fingerprint: string; client: S3Client } | null = null;
// Override khusus pengujian agar unit test dapat menyuntikkan mock S3Client tanpa menyentuh jaringan.
let testS3ClientOverride: S3ClientLike | null = null;

/**
 * Membuat error HTTP 500 khusus kesalahan konfigurasi environment storage.
 *
 * @param message Pesan error deskriptif.
 * @returns Instance `AppError` berkode `STORAGE_CONFIG_ERROR`.
 */
function storageConfigError(message: string): AppError {
  return new AppError(message, 500, "STORAGE_CONFIG_ERROR");
}

/**
 * Membuat error HTTP 413 saat ukuran objek melebihi batas `maxBytes`.
 *
 * @param maxBytes Batas ukuran maksimum dalam byte.
 * @returns Instance `AppError` berkode `STORAGE_OBJECT_TOO_LARGE`.
 */
function objectTooLargeError(maxBytes: number): AppError {
  return new AppError(
    `Ukuran objek penyimpanan melebihi batas ${maxBytes} byte.`,
    413,
    "STORAGE_OBJECT_TOO_LARGE",
  );
}

/**
 * Mengecek apakah error Node.js filesystem menandakan file/direktori tidak ditemukan (`ENOENT`).
 *
 * @param error Objek error yang ditangkap dari `fs`.
 * @returns `true` jika kode error adalah `ENOENT`.
 */
function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

/**
 * Mengecek apakah error dari SDK S3 menandakan objek tidak ada (mencakup variasi
 * AWS S3, Backblaze B2, Cloudflare R2, dan MinIO lewat `name`, `Code`, atau HTTP 404).
 *
 * @param error Objek error dari pemanggilan `client.send`.
 * @returns `true` jika objek tidak ditemukan.
 */
function isS3NotFoundError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const candidate = error as {
    name?: unknown;
    Code?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  return (
    candidate.name === "NoSuchKey" ||
    candidate.name === "NotFound" ||
    candidate.Code === "NoSuchKey" ||
    candidate.Code === "NotFound" ||
    candidate.$metadata?.httpStatusCode === 404
  );
}

/**
 * Memvalidasi path relatif per segmen untuk memblokir path traversal (`..`, `.`),
 * backslash Windows, slash ganda/awal/akhir, karakter kontrol, dan karakter ilegal.
 *
 * @param value Nilai key atau prefix mentah.
 * @param label Nama field untuk pesan error.
 * @param makeError Pabrik error (membedakan error input pengguna vs error konfigurasi env).
 * @returns Key ternormalisasi yang dipisahkan `/`.
 */
function validateSegments(
  value: string,
  label: string,
  makeError: (message: string) => AppError,
): string {
  if (
    value.length === 0 ||
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.includes("\\") ||
    CONTROL_CHAR_PATTERN.test(value)
  ) {
    throw makeError(`${label} tidak valid.`);
  }

  const segments = value.split("/");
  for (const segment of segments) {
    if (
      segment.length === 0 ||
      segment === "." ||
      segment === ".." ||
      !STORAGE_KEY_SEGMENT_PATTERN.test(segment)
    ) {
      throw makeError(`${label} tidak valid.`);
    }
  }
  return segments.join("/");
}

/**
 * Menormalkan key relatif objek dan melempar `ValidationError` bila melanggar aturan segmen.
 *
 * @param rawKey Key mentah dari pemanggil.
 * @param label Label deskriptif untuk pesan error.
 * @returns Key relatif yang aman digunakan pada disk maupun S3.
 */
function normalizeRelativeKey(rawKey: string, label: string): string {
  return validateSegments(
    rawKey,
    label,
    (message) => new ValidationError(message),
  );
}

/**
 * Membaca dan memvalidasi prefix opsional `S3_KEY_PREFIX` (mengabaikan `/` di awal/akhir).
 *
 * @returns Prefix aman tanpa trailing slash, atau string kosong bila tidak diatur.
 */
function readS3KeyPrefix(): string {
  const raw = process.env.S3_KEY_PREFIX?.trim();
  if (!raw) {
    return "";
  }
  const trimmed = raw.replace(/^\/+|\/+$/g, "");
  if (trimmed.length === 0) {
    return "";
  }
  return validateSegments(trimmed, "S3_KEY_PREFIX", storageConfigError);
}

/**
 * Membaca dan memvalidasi URL konfigurasi S3 agar bebas query string, fragment,
 * kredensial tertanam (user:pass@host), karakter kontrol, dan protokol terlarang.
 *
 * @param rawValue Nilai environment variable URL.
 * @param envName Nama env untuk pesan error.
 * @param allowedProtocols Daftar protokol URL yang diizinkan (mis. `["https:"]`).
 * @returns URL bersih tanpa trailing slash, atau `null` bila env kosong.
 */
function readValidatedUrl(
  rawValue: string | undefined,
  envName: string,
  allowedProtocols: readonly string[],
): string | null {
  const raw = rawValue?.trim();
  if (!raw) {
    return null;
  }
  if (
    CONTROL_CHAR_PATTERN.test(raw) ||
    raw.includes("?") ||
    raw.includes("#")
  ) {
    throw storageConfigError(`Konfigurasi ${envName} tidak valid.`);
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw storageConfigError(`Konfigurasi ${envName} harus berupa URL valid.`);
  }

  if (
    !allowedProtocols.includes(parsed.protocol) ||
    parsed.hostname.length === 0 ||
    parsed.username.length > 0 ||
    parsed.password.length > 0
  ) {
    throw storageConfigError(`Konfigurasi ${envName} tidak valid.`);
  }

  return parsed.href.replace(/\/+$/, "");
}

/**
 * Membaca URL publik dasar CDN/bucket (`S3_PUBLIC_BASE_URL`). Hanya mengizinkan HTTPS.
 *
 * @returns URL publik HTTPS tanpa trailing slash, atau `null` bila tidak diset.
 */
function readS3PublicBaseUrl(): string | null {
  return readValidatedUrl(
    process.env.S3_PUBLIC_BASE_URL,
    "S3_PUBLIC_BASE_URL",
    ["https:"],
  );
}

/**
 * Membaca endpoint S3-compatible kustom (`S3_ENDPOINT`, mis. R2/B2/MinIO lokal).
 *
 * @returns URL endpoint HTTP/HTTPS tanpa trailing slash, atau `undefined` untuk AWS default.
 */
function readS3Endpoint(): string | undefined {
  return (
    readValidatedUrl(process.env.S3_ENDPOINT, "S3_ENDPOINT", [
      "http:",
      "https:",
    ]) ?? undefined
  );
}

/**
 * Membaca environment variable wajib untuk mode S3 dan gagal cepat bila kosong.
 *
 * @param envName Nama environment variable.
 * @returns Nilai string yang sudah di-trim.
 */
function readRequiredEnv(envName: string): string {
  const value = process.env[envName]?.trim();
  if (!value) {
    throw storageConfigError(`Konfigurasi ${envName} wajib diisi untuk mode S3.`);
  }
  return value;
}

/**
 * Menentukan opsi `forcePathStyle` S3. Bila tidak diset eksplisit, otomatis bernilai `true`
 * saat `S3_ENDPOINT` kustom digunakan (umumnya dibutuhkan MinIO/endpoint S3-compatible).
 *
 * @param endpoint URL endpoint S3 opsional.
 * @returns `true` untuk path-style URL (`endpoint/bucket/key`), `false` untuk virtual-hosted style.
 */
function readForcePathStyle(endpoint: string | undefined): boolean {
  const raw = process.env.S3_FORCE_PATH_STYLE?.trim().toLowerCase();
  if (!raw) {
    return Boolean(endpoint);
  }
  if (raw === "true") {
    return true;
  }
  if (raw === "false") {
    return false;
  }
  throw storageConfigError(
    'Konfigurasi S3_FORCE_PATH_STYLE harus bernilai "true" atau "false".',
  );
}

/**
 * Menentukan driver storage aktif dari env `STORAGE_DRIVER` (`"local"` sebagai default).
 *
 * @returns `"local"` atau `"s3"`.
 * @throws {AppError} Jika nilai env tidak dikenali.
 */
export function getStorageDriver(): StorageDriver {
  const raw = process.env.STORAGE_DRIVER?.trim().toLowerCase();
  if (!raw || raw === "local") {
    return "local";
  }
  if (raw === "s3") {
    return "s3";
  }
  throw storageConfigError(
    'Konfigurasi STORAGE_DRIVER tidak valid. Gunakan "local" atau "s3".',
  );
}

/**
 * Membaca dan memvalidasi seluruh konfigurasi S3 dari environment variables.
 *
 * @returns Objek konfigurasi S3 siap pakai oleh `getS3Client` dan command SDK.
 */
export function getS3StorageConfig(): S3StorageConfig {
  const bucket = readRequiredEnv("S3_BUCKET");
  const region = process.env.S3_REGION?.trim() || DEFAULT_S3_REGION;
  const endpoint = readS3Endpoint();
  const accessKeyId = readRequiredEnv("S3_ACCESS_KEY_ID");
  const secretAccessKey = readRequiredEnv("S3_SECRET_ACCESS_KEY");
  const forcePathStyle = readForcePathStyle(endpoint);
  const keyPrefix = readS3KeyPrefix();
  const publicBaseUrl = readS3PublicBaseUrl();

  return {
    bucket,
    region,
    endpoint,
    accessKeyId,
    secretAccessKey,
    forcePathStyle,
    keyPrefix,
    publicBaseUrl,
  };
}

/**
 * Menormalkan key relatif dan menambahkan `S3_KEY_PREFIX` bila driver aktif adalah S3.
 *
 * @param key Key relatif aplikasi (mis. `tenants/<id>/logo.webp`).
 * @returns Key final untuk driver aktif.
 */
export function resolveStorageKey(key: string): string {
  const normalizedKey = normalizeRelativeKey(key, "Key penyimpanan");
  if (getStorageDriver() === "s3") {
    const prefix = readS3KeyPrefix();
    return prefix ? `${prefix}/${normalizedKey}` : normalizedKey;
  }
  return normalizedKey;
}

/**
 * Membentuk URL publik penuh untuk objek S3 bila `S3_PUBLIC_BASE_URL` dikonfigurasi.
 * Pada mode lokal atau S3 privat, selalu mengembalikan `null`.
 *
 * @param relativeKey Key relatif objek.
 * @returns URL HTTPS publik lengkap, atau `null`.
 */
export function buildPublicObjectUrl(relativeKey: string): string | null {
  if (getStorageDriver() !== "s3") {
    return null;
  }
  const publicBaseUrl = readS3PublicBaseUrl();
  if (!publicBaseUrl) {
    return null;
  }
  return `${publicBaseUrl}/${resolveStorageKey(relativeKey)}`;
}

/**
 * Menentukan direktori akar penyimpanan lokal dari env `STORAGE_LOCAL_DIR`
 * atau default `<cwd>/storage`.
 *
 * @returns Path direktori absolut.
 */
export function resolveLocalStorageRoot(): string {
  const configured = process.env.STORAGE_LOCAL_DIR?.trim();
  return path.resolve(
    configured && configured.length > 0
      ? configured
      : path.join(process.cwd(), "storage"),
  );
}

/**
 * Membuat hash SHA-256 dari parameter koneksi S3 sebagai kunci cache `S3Client`.
 * Menghindari penyimpanan kredensial mentah sebagai string kunci di memori.
 *
 * @param config Konfigurasi S3 aktif.
 * @returns Digest heksadesimal SHA-256.
 */
function buildClientFingerprint(config: S3StorageConfig): string {
  const payload = JSON.stringify([
    config.region,
    config.endpoint ?? "",
    config.accessKeyId,
    config.secretAccessKey,
    config.forcePathStyle,
  ]);
  return createHash("sha256").update(payload).digest("hex");
}

/**
 * Mengambil instance `S3Client` yang di-cache agar koneksi HTTP/TLS dipakai ulang.
 * Jika konfigurasi berubah (fingerprint berbeda), client lama di-destroy lalu diganti baru.
 *
 * @param config Konfigurasi S3 tervalidasi.
 * @returns Client S3 aktif (atau mock override saat unit test).
 */
export function getS3Client(config: S3StorageConfig): S3ClientLike {
  if (testS3ClientOverride) {
    return testS3ClientOverride;
  }

  const fingerprint = buildClientFingerprint(config);
  // Pakai ulang instance selama region, endpoint, kredensial, dan path-style tidak berubah.
  if (cachedS3Client && cachedS3Client.fingerprint === fingerprint) {
    return cachedS3Client.client;
  }

  // Bebaskan pool koneksi lama sebelum membuat client baru agar tidak bocor resource.
  if (cachedS3Client) {
    cachedS3Client.client.destroy();
  }

  const client = new S3Client({
    region: config.region,
    ...(config.endpoint ? { endpoint: config.endpoint } : {}),
    forcePathStyle: config.forcePathStyle,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
  cachedS3Client = { fingerprint, client };
  return client;
}

/**
 * Menyuntikkan mock `S3Client` khusus kebutuhan unit test.
 *
 * @param client Implementasi tiruan `S3ClientLike`, atau `null` untuk mencabut override.
 */
export function setS3ClientForTests(client: S3ClientLike | null): void {
  testS3ClientOverride = client;
}

/**
 * Membersihkan cache `S3Client` dan override test agar setiap suite test terisolasi.
 */
export function resetS3ClientForTests(): void {
  if (cachedS3Client) {
    cachedS3Client.client.destroy();
    cachedS3Client = null;
  }
  testS3ClientOverride = null;
}

/**
 * Memastikan `candidatePath` berada tepat di dalam `baseRealDir` (tidak boleh sama
 * dengan root atau keluar via `../` maupun symlink) sebagai proteksi path traversal.
 *
 * @param baseRealDir Path kanonik direktori dasar.
 * @param candidatePath Path target yang akan divalidasi.
 * @returns Path absolut target yang aman.
 * @throws {ValidationError} Jika target berada di luar direktori dasar.
 */
function assertWithinBaseDir(
  baseRealDir: string,
  candidatePath: string,
): string {
  const resolvedBase = path.resolve(baseRealDir);
  const resolvedCandidate = path.resolve(candidatePath);
  // Tambahkan pemisah direktori agar `/storage-evil` tidak lolos cek prefix `/storage`.
  const prefix = resolvedBase.endsWith(path.sep)
    ? resolvedBase
    : `${resolvedBase}${path.sep}`;
  if (!resolvedCandidate.startsWith(prefix)) {
    throw new ValidationError("Lokasi file penyimpanan tidak valid.");
  }
  return resolvedCandidate;
}

/**
 * Seperti `assertWithinBaseDir`, tetapi mengizinkan `candidatePath` sama persis
 * dengan `baseRealDir` (dipakai saat memvalidasi direktori induk hasil `realpath`).
 *
 * @param baseRealDir Path kanonik direktori dasar.
 * @param candidatePath Path direktori target yang diperiksa.
 * @returns Path absolut yang aman.
 */
function assertSameOrWithinBaseDir(
  baseRealDir: string,
  candidatePath: string,
): string {
  const resolvedBase = path.resolve(baseRealDir);
  const resolvedCandidate = path.resolve(candidatePath);
  if (resolvedCandidate === resolvedBase) {
    return resolvedCandidate;
  }
  return assertWithinBaseDir(resolvedBase, resolvedCandidate);
}

/**
 * Memilih direktori lokal override bila diberikan, atau kembali ke root storage default.
 *
 * @param override Path direktori dasar kustom opsional.
 * @returns Path absolut direktori dasar.
 */
function resolveLocalBaseDir(override?: string): string {
  return override ? path.resolve(override) : resolveLocalStorageRoot();
}

/**
 * Type guard untuk stream bergaya Node.js (`AsyncIterable<Uint8Array>`).
 *
 * @param body Objek body respons dari S3 SDK.
 * @returns `true` jika body dapat dibaca menggunakan `for await`.
 */
function isAsyncIterableBody(
  body: unknown,
): body is AsyncIterable<Uint8Array> & { destroy?: () => void } {
  return (
    typeof body === "object" &&
    body !== null &&
    Symbol.asyncIterator in body &&
    typeof (body as Record<symbol, unknown>)[Symbol.asyncIterator] ===
      "function"
  );
}

/**
 * Type guard untuk Web Standard `ReadableStream<Uint8Array>` (mis. runtime fetch/edge).
 *
 * @param body Objek body respons dari S3 SDK.
 * @returns `true` jika body menyediakan method `getReader()`.
 */
function isWebReadableStream(body: unknown): body is ReadableStream<Uint8Array> {
  return (
    typeof body === "object" &&
    body !== null &&
    "getReader" in body &&
    typeof (body as { getReader?: unknown }).getReader === "function"
  );
}

/**
 * Memanggil `body.destroy()` bila tersedia untuk segera menutup socket/stream yang dibatalkan.
 *
 * @param body Stream respons S3 yang perlu dihentikan.
 */
function destroyStreamSafely(body: unknown): void {
  if (
    typeof body === "object" &&
    body !== null &&
    "destroy" in body &&
    typeof (body as { destroy?: unknown }).destroy === "function"
  ) {
    (body as { destroy: () => void }).destroy();
  }
}

/**
 * Membaca body respons S3 (`Uint8Array`, `AsyncIterable`, atau Web `ReadableStream`)
 * sambil menegakkan batas `maxBytes` secara bertahap agar server tidak kehabisan RAM
 * jika header `Content-Length` tidak tersedia atau dipalsukan.
 *
 * @param body Stream atau array byte dari respons `GetObjectCommand`.
 * @param maxBytes Batas maksimum byte yang diizinkan.
 * @returns Buffer gabungan isi objek.
 * @throws {AppError} HTTP 413 jika ukuran melebihi `maxBytes`, atau HTTP 500 jika tipe stream tidak didukung.
 */
async function readStreamWithLimit(
  body: unknown,
  maxBytes: number,
): Promise<Buffer> {
  if (body instanceof Uint8Array) {
    if (body.byteLength > maxBytes) {
      throw objectTooLargeError(maxBytes);
    }
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;

  if (isAsyncIterableBody(body)) {
    try {
      for await (const rawChunk of body) {
        const chunk = Buffer.isBuffer(rawChunk)
          ? rawChunk
          : Buffer.from(rawChunk);
        totalBytes += chunk.byteLength;
        if (totalBytes > maxBytes) {
          throw objectTooLargeError(maxBytes);
        }
        chunks.push(chunk);
      }
      return Buffer.concat(chunks, totalBytes);
    } catch (error) {
      // Pastikan stream jaringan langsung dihancurkan ketika batas ukuran terlampaui atau error.
      destroyStreamSafely(body);
      throw error;
    }
  }

  if (isWebReadableStream(body)) {
    const reader = body.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        const chunk = Buffer.from(value);
        totalBytes += chunk.byteLength;
        if (totalBytes > maxBytes) {
          // Batalkan pembacaan stream lebih awal tanpa menunggu seluruh payload diunduh.
          await reader.cancel().catch(() => undefined);
          throw objectTooLargeError(maxBytes);
        }
        chunks.push(chunk);
      }
      return Buffer.concat(chunks, totalBytes);
    } finally {
      // Selalu lepaskan lock reader supaya stream dapat dibersihkan oleh runtime.
      reader.releaseLock();
    }
  }

  throw new AppError(
    "Format stream objek penyimpanan tidak didukung.",
    500,
    "STORAGE_READ_ERROR",
  );
}

/**
 * Menyimpan objek biner ke backend aktif (`s3` atau disk lokal).
 * Pada mode lokal, penulisan memakai file sementara atomik + `rename` serta validasi `realpath`.
 *
 * @param params Key, isi buffer, `contentType`, header cache opsional, dan override lokal.
 * @returns Key akhir objek dan URL publik (bila tersedia pada mode S3).
 */
export async function putStorageObject(
  params: PutStorageObjectParams,
): Promise<PutStorageObjectResult> {
  const normalizedKey = normalizeRelativeKey(params.key, "Key penyimpanan");
  const driver = getStorageDriver();

  if (driver === "s3") {
    const config = getS3StorageConfig();
    const resolvedKey = config.keyPrefix
      ? `${config.keyPrefix}/${normalizedKey}`
      : normalizedKey;
    const client = getS3Client(config);

    await client.send(
      new PutObjectCommand({
        Bucket: config.bucket,
        Key: resolvedKey,
        Body: params.body,
        ContentType: params.contentType,
        ...(params.cacheControl ? { CacheControl: params.cacheControl } : {}),
      }),
    );

    return {
      key: resolvedKey,
      publicUrl: config.publicBaseUrl
        ? `${config.publicBaseUrl}/${resolvedKey}`
        : null,
    };
  }

  const localRelPath = normalizeRelativeKey(
    params.localRelativePath ?? normalizedKey,
    "Lokasi file lokal",
  );
  const baseDir = resolveLocalBaseDir(params.localBaseDir);
  await fs.mkdir(baseDir, { recursive: true });
  const baseRealDir = await fs.realpath(/*turbopackIgnore: true*/ baseDir);

  const expectedTargetPath = assertWithinBaseDir(
    baseRealDir,
    path.resolve(baseRealDir, localRelPath),
  );
  const targetDir = path.dirname(expectedTargetPath);
  await fs.mkdir(targetDir, { recursive: true });
  const realTargetDir = await fs.realpath(/*turbopackIgnore: true*/ targetDir);
  assertSameOrWithinBaseDir(baseRealDir, realTargetDir);

  const fileName = path.basename(expectedTargetPath);
  const finalTargetPath = assertWithinBaseDir(
    baseRealDir,
    path.join(realTargetDir, fileName),
  );
  // Tulis ke file sementara secara atomik (`wx` = gagal jika file sudah ada) lalu rename
  // agar pembaca tidak melihat file parsial dan symlink lama terganti tanpa diikuti.
  const tempFileName = `.${fileName}.${process.pid}.${Date.now()}.${randomBytes(TEMP_FILE_RANDOM_BYTES).toString("hex")}.tmp`;
  const tempPath = assertWithinBaseDir(
    baseRealDir,
    path.join(realTargetDir, tempFileName),
  );

  try {
    await fs.writeFile(tempPath, params.body, {
      flag: "wx",
      mode: LOCAL_FILE_MODE,
    });
    await fs.rename(tempPath, finalTargetPath);
  } catch (error) {
    // Hapus file sementara bila penulisan/rename gagal supaya disk tidak penuh sampah .tmp.
    await fs.unlink(tempPath).catch(() => undefined);
    throw error;
  }

  // Verifikasi ulang path nyata hasil rename agar tetap berada di dalam `baseRealDir`.
  const realTarget = await fs.realpath(
    /*turbopackIgnore: true*/ finalTargetPath,
  );
  assertWithinBaseDir(baseRealDir, realTarget);

  return {
    key: normalizedKey,
    publicUrl: null,
  };
}

/**
 * Membaca objek dari storage aktif dengan batas ukuran ketat `maxBytes`.
 * Mengembalikan `null` bila objek atau direktori dasarnya belum ada.
 *
 * @param params Key, batas maksimum byte, dan override path lokal opsional.
 * @returns Buffer dan `contentType` opsional, atau `null` bila tidak ditemukan.
 * @throws {ValidationError} Jika `maxBytes` tidak valid atau path melanggar batas direktori.
 * @throws {AppError} HTTP 413 jika ukuran objek melebihi `maxBytes`.
 */
export async function getStorageObject(
  params: GetStorageObjectParams,
): Promise<GetStorageObjectResult | null> {
  const normalizedKey = normalizeRelativeKey(params.key, "Key penyimpanan");
  if (!Number.isSafeInteger(params.maxBytes) || params.maxBytes < 0) {
    throw new ValidationError("Batas ukuran file penyimpanan tidak valid.");
  }

  const driver = getStorageDriver();
  if (driver === "s3") {
    const config = getS3StorageConfig();
    const resolvedKey = config.keyPrefix
      ? `${config.keyPrefix}/${normalizedKey}`
      : normalizedKey;
    const client = getS3Client(config);

    let response: {
      Body?: unknown;
      ContentType?: string;
      ContentLength?: number;
    };
    try {
      response = (await client.send(
        new GetObjectCommand({
          Bucket: config.bucket,
          Key: resolvedKey,
        }),
      )) as {
        Body?: unknown;
        ContentType?: string;
        ContentLength?: number;
      };
    } catch (error) {
      if (isS3NotFoundError(error)) {
        return null;
      }
      throw error;
    }

    // Tolak lebih awal berdasarkan header Content-Length sebelum mulai membaca body stream.
    if (
      typeof response.ContentLength === "number" &&
      response.ContentLength > params.maxBytes
    ) {
      destroyStreamSafely(response.Body);
      throw objectTooLargeError(params.maxBytes);
    }

    if (!response.Body) {
      return null;
    }

    const buffer = await readStreamWithLimit(response.Body, params.maxBytes);
    return {
      buffer,
      contentType:
        typeof response.ContentType === "string" ? response.ContentType : null,
    };
  }

  const localRelPath = normalizeRelativeKey(
    params.localRelativePath ?? normalizedKey,
    "Lokasi file lokal",
  );
  const baseDir = resolveLocalBaseDir(params.localBaseDir);

  let baseRealDir: string;
  try {
    baseRealDir = await fs.realpath(/*turbopackIgnore: true*/ baseDir);
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  }

  const candidatePath = assertWithinBaseDir(
    baseRealDir,
    path.resolve(baseRealDir, localRelPath),
  );

  let realTarget: string;
  try {
    realTarget = await fs.realpath(/*turbopackIgnore: true*/ candidatePath);
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  }

  // Pastikan target nyata berada di dalam root, berupa file biasa (bukan folder), dan <= maxBytes.
  assertWithinBaseDir(baseRealDir, realTarget);
  const stat = await fs.stat(realTarget);
  if (!stat.isFile()) {
    throw new ValidationError("Lokasi file penyimpanan tidak valid.");
  }
  if (stat.size > params.maxBytes) {
    throw objectTooLargeError(params.maxBytes);
  }

  const buffer = await fs.readFile(realTarget);
  return {
    buffer,
    contentType: null,
  };
}

/**
 * Menghapus objek dari storage aktif secara idempoten (tidak error bila file sudah hilang).
 * Pada mode lokal, memvalidasi `realpath` dan memastikan target adalah file biasa sebelum `unlink`.
 *
 * @param params Key objek dan override path lokal opsional.
 */
export async function deleteStorageObject(
  params: DeleteStorageObjectParams,
): Promise<void> {
  const normalizedKey = normalizeRelativeKey(params.key, "Key penyimpanan");
  const driver = getStorageDriver();

  if (driver === "s3") {
    const config = getS3StorageConfig();
    const resolvedKey = config.keyPrefix
      ? `${config.keyPrefix}/${normalizedKey}`
      : normalizedKey;
    const client = getS3Client(config);

    try {
      await client.send(
        new DeleteObjectCommand({
          Bucket: config.bucket,
          Key: resolvedKey,
        }),
      );
    } catch (error) {
      if (isS3NotFoundError(error)) {
        return;
      }
      throw error;
    }
    return;
  }

  const localRelPath = normalizeRelativeKey(
    params.localRelativePath ?? normalizedKey,
    "Lokasi file lokal",
  );
  const baseDir = resolveLocalBaseDir(params.localBaseDir);

  let baseRealDir: string;
  try {
    baseRealDir = await fs.realpath(/*turbopackIgnore: true*/ baseDir);
  } catch (error) {
    if (isNotFoundError(error)) {
      return;
    }
    throw error;
  }

  const candidatePath = assertWithinBaseDir(
    baseRealDir,
    path.resolve(baseRealDir, localRelPath),
  );

  let realTarget: string;
  try {
    realTarget = await fs.realpath(/*turbopackIgnore: true*/ candidatePath);
  } catch (error) {
    if (isNotFoundError(error)) {
      return;
    }
    throw error;
  }

  assertWithinBaseDir(baseRealDir, realTarget);
  const stat = await fs.stat(realTarget);
  if (!stat.isFile()) {
    throw new ValidationError("Lokasi file penyimpanan tidak valid.");
  }

  try {
    await fs.unlink(realTarget);
  } catch (error) {
    if (isNotFoundError(error)) {
      return;
    }
    throw error;
  }
}

/**
 * Pembanding leksikografis deterministik untuk mengurutkan key dan nama file
 * (konsisten di semua locale OS, berbeda dari `localeCompare`).
 *
 * @param left String pertama.
 * @param right String kedua.
 * @returns `-1`, `0`, atau `1`.
 */
function compareKeys(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

/**
 * Menormalkan prefix filter pencarian objek sambil mempertahankan trailing `/` bila ada.
 *
 * @param rawPrefix Prefix opsional dari pemanggil.
 * @returns Prefix bersih yang lolos validasi segmen, atau string kosong.
 */
function normalizeListPrefix(rawPrefix: string | undefined): string {
  if (!rawPrefix) {
    return "";
  }
  if (
    rawPrefix.startsWith("/") ||
    rawPrefix.includes("\\") ||
    CONTROL_CHAR_PATTERN.test(rawPrefix)
  ) {
    throw new ValidationError("Prefix penyimpanan tidak valid.");
  }

  const hasTrailingSlash = rawPrefix.endsWith("/");
  const withoutTrailing = hasTrailingSlash
    ? rawPrefix.slice(0, -1)
    : rawPrefix;
  if (withoutTrailing.length === 0) {
    throw new ValidationError("Prefix penyimpanan tidak valid.");
  }

  const normalized = normalizeRelativeKey(
    withoutTrailing,
    "Prefix penyimpanan",
  );
  return hasTrailingSlash ? `${normalized}/` : normalized;
}

/**
 * Memutuskan apakah crawler direktori lokal perlu masuk ke subfolder `relativeDir`
 * berdasarkan irisan prefix yang dicari agar tidak memindai folder yang tidak relevan.
 *
 * @param relativeDir Path relatif direktori tanpa trailing slash.
 * @param normalizedPrefix Prefix pencarian ternormalisasi.
 * @returns `true` bila subfolder berpotensi berisi objek yang cocok.
 */
function shouldEnterDirectory(
  relativeDir: string,
  normalizedPrefix: string,
): boolean {
  if (!normalizedPrefix) {
    return true;
  }
  const dirWithSlash = `${relativeDir}/`;
  return (
    dirWithSlash.startsWith(normalizedPrefix) ||
    normalizedPrefix.startsWith(dirWithSlash)
  );
}

interface S3ListObjectsResponse {
  Contents?: Array<{
    Key?: string;
    Size?: number;
    LastModified?: Date | string | number;
  }>;
  IsTruncated?: boolean;
  NextContinuationToken?: string;
}

/**
 * Mengambil daftar objek di bucket S3 dengan paginasi `ListObjectsV2Command`
 * hingga batas `maxKeys`, sambil menghapus `S3_KEY_PREFIX` dari key hasil.
 *
 * @param normalizedPrefix Prefix relatif ternormalisasi.
 * @param maxKeys Batas maksimum entri yang dikembalikan.
 * @returns Daftar objek terurut deterministik berdasarkan `key`.
 */
async function listS3StorageObjects(
  normalizedPrefix: string,
  maxKeys: number,
): Promise<StoredObjectEntry[]> {
  const config = getS3StorageConfig();
  const client = getS3Client(config);
  const basePrefix = config.keyPrefix ? `${config.keyPrefix}/` : "";
  const fullPrefix = `${basePrefix}${normalizedPrefix}`;
  const entries: StoredObjectEntry[] = [];
  let continuationToken: string | undefined;

  while (entries.length < maxKeys) {
    const remaining = maxKeys - entries.length;
    const response = (await client.send(
      new ListObjectsV2Command({
        Bucket: config.bucket,
        ...(fullPrefix ? { Prefix: fullPrefix } : {}),
        MaxKeys: Math.min(S3_LIST_PAGE_SIZE, remaining),
        ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
      }),
    )) as S3ListObjectsResponse;

    for (const item of response.Contents ?? []) {
      if (typeof item.Key !== "string" || item.Key.length === 0) {
        continue;
      }
      if (basePrefix && !item.Key.startsWith(basePrefix)) {
        continue;
      }
      const relativeKey = basePrefix
        ? item.Key.slice(basePrefix.length)
        : item.Key;
      // Lewati marker folder kosong di S3 (key berakhiran "/").
      if (!relativeKey || relativeKey.endsWith("/")) {
        continue;
      }
      const lastModified =
        item.LastModified instanceof Date
          ? item.LastModified
          : new Date(item.LastModified ?? 0);
      entries.push({
        key: relativeKey,
        size: typeof item.Size === "number" ? item.Size : 0,
        lastModified,
      });
      if (entries.length >= maxKeys) {
        break;
      }
    }

    const nextToken = response.IsTruncated
      ? response.NextContinuationToken
      : undefined;
    // Hentikan paginasi bila tidak ada halaman berikutnya atau token berulang (cegah infinite loop).
    if (!nextToken || nextToken === continuationToken) {
      break;
    }
    continuationToken = nextToken;
  }

  entries.sort((left, right) => compareKeys(left.key, right.key));
  return entries;
}

/**
 * Memindai file di disk lokal secara iteratif (stack DFS agar aman terhadap pohon folder dalam).
 * File tersembunyi (`.`), file sementara (`.tmp`), dan symlink selalu dilewati demi keamanan.
 *
 * @param normalizedPrefix Prefix relatif filter opsional.
 * @param maxKeys Batas maksimum entri yang dikembalikan.
 * @param localBaseDir Override direktori akar lokal opsional.
 * @returns Daftar file terurut deterministik berdasarkan `key`.
 */
async function listLocalStorageObjects(
  normalizedPrefix: string,
  maxKeys: number,
  localBaseDir?: string,
): Promise<StoredObjectEntry[]> {
  const baseDir = resolveLocalBaseDir(localBaseDir);
  let baseRealDir: string;
  try {
    baseRealDir = await fs.realpath(/*turbopackIgnore: true*/ baseDir);
  } catch (error) {
    if (isNotFoundError(error)) {
      return [];
    }
    throw error;
  }

  const entries: StoredObjectEntry[] = [];
  const dirStack: string[] = [baseRealDir];

  while (dirStack.length > 0 && entries.length < maxKeys) {
    const currentDir = dirStack.pop()!;
    let dirents;
    try {
      dirents = await fs.readdir(currentDir, { withFileTypes: true });
    } catch (error) {
      if (isNotFoundError(error)) {
        continue;
      }
      throw error;
    }

    dirents.sort((left, right) => compareKeys(left.name, right.name));
    const subDirs: string[] = [];

    for (const dirent of dirents) {
      if (entries.length >= maxKeys) {
        break;
      }
      // Abaikan file sementara atomik, dotfile, dan symlink agar tidak keluar root atau ikut di-cleanup.
      if (dirent.name.startsWith(".") || dirent.name.endsWith(".tmp")) {
        continue;
      }
      if (dirent.isSymbolicLink()) {
        continue;
      }

      const candidatePath = assertWithinBaseDir(
        baseRealDir,
        path.join(currentDir, dirent.name),
      );
      const relativeKey = path
        .relative(baseRealDir, candidatePath)
        .split(path.sep)
        .join("/");

      if (dirent.isDirectory()) {
        if (!shouldEnterDirectory(relativeKey, normalizedPrefix)) {
          continue;
        }
        let realSubDir: string;
        try {
          realSubDir = await fs.realpath(
            /*turbopackIgnore: true*/ candidatePath,
          );
        } catch (error) {
          if (isNotFoundError(error)) {
            continue;
          }
          throw error;
        }
        assertWithinBaseDir(baseRealDir, realSubDir);
        subDirs.push(realSubDir);
        continue;
      }

      if (!dirent.isFile()) {
        continue;
      }
      if (normalizedPrefix && !relativeKey.startsWith(normalizedPrefix)) {
        continue;
      }

      let realFile: string;
      let stat;
      try {
        realFile = await fs.realpath(/*turbopackIgnore: true*/ candidatePath);
        assertWithinBaseDir(baseRealDir, realFile);
        stat = await fs.stat(realFile);
      } catch (error) {
        if (isNotFoundError(error)) {
          continue;
        }
        throw error;
      }

      if (!stat.isFile()) {
        continue;
      }
      entries.push({
        key: relativeKey,
        size: stat.size,
        lastModified: stat.mtime,
      });
    }

    // Push ke stack secara terbalik agar urutan DFS mengunjungi nama folder secara ascending.
    for (let index = subDirs.length - 1; index >= 0; index -= 1) {
      dirStack.push(subDirs[index]);
    }
  }

  entries.sort((left, right) => compareKeys(left.key, right.key));
  return entries;
}

/**
 * Mencantumkan daftar objek pada driver aktif (`s3` atau `local`) dengan filter prefix
 * dan batas maksimum `maxKeys` (default `10_000`).
 *
 * @param params Filter prefix, override direktori lokal, dan batas jumlah objek opsional.
 * @returns Daftar objek terurut berdasarkan `key`.
 * @throws {ValidationError} Jika prefix atau `maxKeys` tidak valid.
 */
export async function listStorageObjects(
  params?: ListStorageObjectsParams,
): Promise<StoredObjectEntry[]> {
  const normalizedPrefix = normalizeListPrefix(params?.prefix);
  const maxKeys = params?.maxKeys ?? DEFAULT_LIST_MAX_KEYS;
  if (!Number.isSafeInteger(maxKeys) || maxKeys <= 0) {
    throw new ValidationError("Batas jumlah objek penyimpanan tidak valid.");
  }

  if (getStorageDriver() === "s3") {
    return listS3StorageObjects(normalizedPrefix, maxKeys);
  }
  return listLocalStorageObjects(
    normalizedPrefix,
    maxKeys,
    params?.localBaseDir,
  );
}
