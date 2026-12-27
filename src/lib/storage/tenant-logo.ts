import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { ValidationError } from "@/lib/auth/errors";
import {
  MAX_TENANT_LOGO_BYTES,
  MAX_TENANT_LOGO_KB,
} from "@/lib/constants/limits";

export { MAX_TENANT_LOGO_BYTES };

export type TenantLogoExtension = "png" | "jpg" | "webp";
export type TenantLogoMimeType = "image/png" | "image/jpeg" | "image/webp";

export interface TenantLogoFormat {
  ext: TenantLogoExtension;
  contentType: TenantLogoMimeType;
}

export interface SavedTenantLogo extends TenantLogoFormat {
  size: number;
}

export interface ReadTenantLogo extends TenantLogoFormat {
  buffer: Buffer;
}

const TENANT_ID_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LOGO_FORMATS: readonly TenantLogoFormat[] = [
  { ext: "png", contentType: "image/png" },
  { ext: "jpg", contentType: "image/jpeg" },
  { ext: "webp", contentType: "image/webp" },
];

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff] as const;
const WEBP_RIFF_SIGNATURE = [0x52, 0x49, 0x46, 0x46] as const;
const WEBP_FORMAT_SIGNATURE = [0x57, 0x45, 0x42, 0x50] as const;
const WEBP_MIN_HEADER_BYTES = 12;

function getLogoBaseDir(): string {
  const configured = process.env.TENANT_LOGO_DIR?.trim();
  return path.resolve(
    configured && configured.length > 0
      ? configured
      : path.join(process.cwd(), "storage", "logos"),
  );
}

function normalizeTenantId(tenantId: string): string {
  if (!TENANT_ID_UUID_PATTERN.test(tenantId)) {
    throw new ValidationError("ID usaha tidak valid.");
  }
  return tenantId.toLowerCase();
}

function matchesBytes(
  buffer: Buffer,
  signature: readonly number[],
  offset = 0,
): boolean {
  if (buffer.byteLength < offset + signature.length) {
    return false;
  }
  for (let index = 0; index < signature.length; index += 1) {
    if (buffer[offset + index] !== signature[index]) {
      return false;
    }
  }
  return true;
}

export function detectLogoFormat(buffer: Buffer): TenantLogoFormat | null {
  if (matchesBytes(buffer, PNG_SIGNATURE)) {
    return { ext: "png", contentType: "image/png" };
  }
  if (matchesBytes(buffer, JPEG_SIGNATURE)) {
    return { ext: "jpg", contentType: "image/jpeg" };
  }
  if (
    buffer.byteLength >= WEBP_MIN_HEADER_BYTES &&
    matchesBytes(buffer, WEBP_RIFF_SIGNATURE, 0) &&
    matchesBytes(buffer, WEBP_FORMAT_SIGNATURE, 8)
  ) {
    return { ext: "webp", contentType: "image/webp" };
  }
  return null;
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
    throw new ValidationError("Lokasi file logo tidak valid.");
  }
  return resolvedCandidate;
}

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

async function removeLogoFileIfExists(
  baseRealDir: string,
  fileName: string,
): Promise<void> {
  const candidatePath = assertWithinBaseDir(
    baseRealDir,
    path.resolve(baseRealDir, fileName),
  );

  let realTarget: string;
  try {
    realTarget = await fs.realpath(candidatePath);
  } catch (error) {
    if (isNotFoundError(error)) {
      return;
    }
    throw error;
  }

  assertWithinBaseDir(baseRealDir, realTarget);
  const stat = await fs.stat(realTarget);
  if (!stat.isFile()) {
    throw new ValidationError("Lokasi file logo tidak valid.");
  }
  await fs.unlink(realTarget);
}

export async function saveTenantLogo(
  tenantId: string,
  buffer: Buffer,
): Promise<SavedTenantLogo> {
  const safeTenantId = normalizeTenantId(tenantId);

  if (buffer.byteLength === 0) {
    throw new ValidationError("File logo tidak boleh kosong.");
  }
  if (buffer.byteLength > MAX_TENANT_LOGO_BYTES) {
    throw new ValidationError(
      `Ukuran file logo maksimal ${MAX_TENANT_LOGO_KB} KB.`,
    );
  }

  const format = detectLogoFormat(buffer);
  if (!format) {
    throw new ValidationError(
      "Format logo harus berupa gambar PNG, JPEG, atau WebP yang valid.",
    );
  }

  const baseDir = getLogoBaseDir();
  await fs.mkdir(baseDir, { recursive: true });
  const baseRealDir = await fs.realpath(baseDir);

  const fileName = `${safeTenantId}.${format.ext}`;
  const targetPath = assertWithinBaseDir(
    baseRealDir,
    path.resolve(baseRealDir, fileName),
  );

  // Atomic temp write + rename avoids partial reads and never follows a pre-existing symlink at targetPath.
  const tempFileName = `.${safeTenantId}.${format.ext}.${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}.tmp`;
  const tempPath = assertWithinBaseDir(
    baseRealDir,
    path.resolve(baseRealDir, tempFileName),
  );

  try {
    await fs.writeFile(tempPath, buffer, { flag: "wx", mode: 0o600 });
    await fs.rename(tempPath, targetPath);
  } catch (error) {
    await fs.unlink(tempPath).catch(() => undefined);
    throw error;
  }

  const realTarget = await fs.realpath(/*turbopackIgnore: true*/ targetPath);
  assertWithinBaseDir(baseRealDir, realTarget);

  for (const other of LOGO_FORMATS) {
    if (other.ext !== format.ext) {
      await removeLogoFileIfExists(
        baseRealDir,
        `${safeTenantId}.${other.ext}`,
      );
    }
  }

  return {
    ext: format.ext,
    contentType: format.contentType,
    size: buffer.byteLength,
  };
}

export async function readTenantLogo(
  tenantId: string,
): Promise<ReadTenantLogo | null> {
  const safeTenantId = normalizeTenantId(tenantId);

  let baseRealDir: string;
  try {
    baseRealDir = await fs.realpath(getLogoBaseDir());
  } catch (error) {
    if (isNotFoundError(error)) {
      return null;
    }
    throw error;
  }

  for (const format of LOGO_FORMATS) {
    const candidatePath = assertWithinBaseDir(
      baseRealDir,
      path.resolve(baseRealDir, `${safeTenantId}.${format.ext}`),
    );

    let realTarget: string;
    try {
      realTarget = await fs.realpath(/*turbopackIgnore: true*/ candidatePath);
    } catch (error) {
      if (isNotFoundError(error)) {
        continue;
      }
      throw error;
    }

    assertWithinBaseDir(baseRealDir, realTarget);
    const stat = await fs.stat(realTarget);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_TENANT_LOGO_BYTES) {
      continue;
    }

    const buffer = await fs.readFile(realTarget);
    const detected = detectLogoFormat(buffer);
    if (!detected || detected.ext !== format.ext) {
      continue;
    }

    return {
      buffer,
      ext: detected.ext,
      contentType: detected.contentType,
    };
  }

  return null;
}

export async function deleteTenantLogo(tenantId: string): Promise<void> {
  const safeTenantId = normalizeTenantId(tenantId);

  let baseRealDir: string;
  try {
    baseRealDir = await fs.realpath(getLogoBaseDir());
  } catch (error) {
    if (isNotFoundError(error)) {
      return;
    }
    throw error;
  }

  for (const format of LOGO_FORMATS) {
    await removeLogoFileIfExists(baseRealDir, `${safeTenantId}.${format.ext}`);
  }
}
