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

export type StorageDriver = "local" | "s3";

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

export interface S3ClientLike {
  send(command: unknown): Promise<unknown>;
  destroy?: () => void;
}

export interface PutStorageObjectParams {
  key: string;
  body: Buffer;
  contentType: string;
  cacheControl?: string;
  localBaseDir?: string;
  localRelativePath?: string;
}

export interface PutStorageObjectResult {
  key: string;
  publicUrl: string | null;
}

export interface GetStorageObjectParams {
  key: string;
  maxBytes: number;
  localBaseDir?: string;
  localRelativePath?: string;
}

export interface GetStorageObjectResult {
  buffer: Buffer;
  contentType: string | null;
}

export interface DeleteStorageObjectParams {
  key: string;
  localBaseDir?: string;
  localRelativePath?: string;
}

export type StoredObjectEntry = {
  key: string;
  size: number;
  lastModified: Date;
};

export interface ListStorageObjectsParams {
  prefix?: string;
  localBaseDir?: string;
  maxKeys?: number;
}

const DEFAULT_S3_REGION = "auto";
const DEFAULT_LIST_MAX_KEYS = 10_000;
const S3_LIST_PAGE_SIZE = 1000;
const STORAGE_KEY_SEGMENT_PATTERN = /^[a-zA-Z0-9._-]+$/;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f]/;
const TEMP_FILE_RANDOM_BYTES = 4;
const LOCAL_FILE_MODE = 0o600;

let cachedS3Client: { fingerprint: string; client: S3Client } | null = null;
let testS3ClientOverride: S3ClientLike | null = null;

function storageConfigError(message: string): AppError {
  return new AppError(message, 500, "STORAGE_CONFIG_ERROR");
}

function objectTooLargeError(maxBytes: number): AppError {
  return new AppError(
    `Ukuran objek penyimpanan melebihi batas ${maxBytes} byte.`,
    413,
    "STORAGE_OBJECT_TOO_LARGE",
  );
}

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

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

function normalizeRelativeKey(rawKey: string, label: string): string {
  return validateSegments(
    rawKey,
    label,
    (message) => new ValidationError(message),
  );
}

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

function readS3PublicBaseUrl(): string | null {
  return readValidatedUrl(
    process.env.S3_PUBLIC_BASE_URL,
    "S3_PUBLIC_BASE_URL",
    ["https:"],
  );
}

function readS3Endpoint(): string | undefined {
  return (
    readValidatedUrl(process.env.S3_ENDPOINT, "S3_ENDPOINT", [
      "http:",
      "https:",
    ]) ?? undefined
  );
}

function readRequiredEnv(envName: string): string {
  const value = process.env[envName]?.trim();
  if (!value) {
    throw storageConfigError(`Konfigurasi ${envName} wajib diisi untuk mode S3.`);
  }
  return value;
}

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

export function resolveStorageKey(key: string): string {
  const normalizedKey = normalizeRelativeKey(key, "Key penyimpanan");
  if (getStorageDriver() === "s3") {
    const prefix = readS3KeyPrefix();
    return prefix ? `${prefix}/${normalizedKey}` : normalizedKey;
  }
  return normalizedKey;
}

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

export function resolveLocalStorageRoot(): string {
  const configured = process.env.STORAGE_LOCAL_DIR?.trim();
  return path.resolve(
    configured && configured.length > 0
      ? configured
      : path.join(process.cwd(), "storage"),
  );
}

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

export function getS3Client(config: S3StorageConfig): S3ClientLike {
  if (testS3ClientOverride) {
    return testS3ClientOverride;
  }

  const fingerprint = buildClientFingerprint(config);
  if (cachedS3Client && cachedS3Client.fingerprint === fingerprint) {
    return cachedS3Client.client;
  }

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

export function setS3ClientForTests(client: S3ClientLike | null): void {
  testS3ClientOverride = client;
}

export function resetS3ClientForTests(): void {
  if (cachedS3Client) {
    cachedS3Client.client.destroy();
    cachedS3Client = null;
  }
  testS3ClientOverride = null;
}

function assertWithinBaseDir(
  baseRealDir: string,
  candidatePath: string,
): string {
  const resolvedBase = path.resolve(baseRealDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const prefix = resolvedBase.endsWith(path.sep)
    ? resolvedBase
    : `${resolvedBase}${path.sep}`;
  if (!resolvedCandidate.startsWith(prefix)) {
    throw new ValidationError("Lokasi file penyimpanan tidak valid.");
  }
  return resolvedCandidate;
}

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

function resolveLocalBaseDir(override?: string): string {
  return override ? path.resolve(override) : resolveLocalStorageRoot();
}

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

function isWebReadableStream(body: unknown): body is ReadableStream<Uint8Array> {
  return (
    typeof body === "object" &&
    body !== null &&
    "getReader" in body &&
    typeof (body as { getReader?: unknown }).getReader === "function"
  );
}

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
          await reader.cancel().catch(() => undefined);
          throw objectTooLargeError(maxBytes);
        }
        chunks.push(chunk);
      }
      return Buffer.concat(chunks, totalBytes);
    } finally {
      reader.releaseLock();
    }
  }

  throw new AppError(
    "Format stream objek penyimpanan tidak didukung.",
    500,
    "STORAGE_READ_ERROR",
  );
}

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
  // Atomic temp write + rename avoids partial reads and replaces any pre-existing symlink without following it.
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
    await fs.unlink(tempPath).catch(() => undefined);
    throw error;
  }

  const realTarget = await fs.realpath(
    /*turbopackIgnore: true*/ finalTargetPath,
  );
  assertWithinBaseDir(baseRealDir, realTarget);

  return {
    key: normalizedKey,
    publicUrl: null,
  };
}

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

function compareKeys(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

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
    if (!nextToken || nextToken === continuationToken) {
      break;
    }
    continuationToken = nextToken;
  }

  entries.sort((left, right) => compareKeys(left.key, right.key));
  return entries;
}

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

    for (let index = subDirs.length - 1; index >= 0; index -= 1) {
      dirStack.push(subDirs[index]);
    }
  }

  entries.sort((left, right) => compareKeys(left.key, right.key));
  return entries;
}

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
