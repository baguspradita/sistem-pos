import { promises as fs } from "node:fs";
import path from "node:path";
import { ValidationError } from "@/lib/auth/errors";
import {
  deleteStorageObject,
  getStorageDriver,
  listStorageObjects,
  resolveLocalStorageRoot,
  type StoredObjectEntry,
} from "@/lib/storage/object-storage";
import { resolveTenantLogoDir } from "@/lib/storage/tenant-logo";
import { resolveTenantQrisDir } from "@/lib/storage/tenant-qris";

export const DEFAULT_ORPHAN_MIN_AGE_MINUTES = 60;
const MS_PER_MINUTE = 60_000;

const UUID_PATTERN_SOURCE =
  "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const IMAGE_EXT_SOURCE = "(?:png|jpg|webp)";

const TENANT_LOGO_KEY_PATTERN = new RegExp(
  `^tenants/(${UUID_PATTERN_SOURCE})/logo\\.${IMAGE_EXT_SOURCE}$`,
  "i",
);
const TENANT_QRIS_KEY_PATTERN = new RegExp(
  `^tenants/(${UUID_PATTERN_SOURCE})/qris\\.${IMAGE_EXT_SOURCE}$`,
  "i",
);
const LOCAL_TENANT_IMAGE_KEY_PATTERN = new RegExp(
  `^(${UUID_PATTERN_SOURCE})\\.${IMAGE_EXT_SOURCE}$`,
  "i",
);
const ITEM_IMAGE_KEY_PATTERN = new RegExp(
  `^tenants/(${UUID_PATTERN_SOURCE})/items/(${UUID_PATTERN_SOURCE})\\.${IMAGE_EXT_SOURCE}$`,
  "i",
);

export type TenantLogoReference = {
  id: string;
  logoUrl: string | null;
  qrisImageUrl?: string | null;
};

export type ItemImageReference = {
  id: string;
  tenantId: string;
  imageUrl: string | null;
};

export type StorageObjectCandidate = StoredObjectEntry & {
  source: "s3" | "local-root" | "local-logos" | "local-qris";
  localBaseDir?: string;
  localRelativePath?: string;
};

export type OrphanReason =
  | "missing_tenant"
  | "cleared_logo"
  | "cleared_qris"
  | "missing_item"
  | "cleared_item_image";

export type OrphanDecision = {
  candidate: StorageObjectCandidate;
  reason: OrphanReason;
};

export type OrphanCleanupPlan = {
  scannedCount: number;
  skippedRecentCount: number;
  skippedUnknownKeyCount: number;
  retainedCount: number;
  orphans: OrphanDecision[];
  totalOrphanBytes: number;
};

export type OrphanCleanupExecutionResult = OrphanCleanupPlan & {
  dryRun: boolean;
  deletedCount: number;
  deletedBytes: number;
  errors: Array<{ key: string; message: string }>;
};

type ParsedManagedKey =
  | { kind: "tenant_logo"; tenantId: string }
  | { kind: "tenant_qris"; tenantId: string }
  | { kind: "item_image"; tenantId: string; itemId: string };

function buildItemCompositeKey(tenantId: string, itemId: string): string {
  return `${tenantId.toLowerCase()}:${itemId.toLowerCase()}`;
}

function hasActiveUrl(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function parseManagedObjectKey(
  candidate: StorageObjectCandidate,
): ParsedManagedKey | null {
  const tenantLogoMatch = TENANT_LOGO_KEY_PATTERN.exec(candidate.key);
  if (tenantLogoMatch) {
    return {
      kind: "tenant_logo",
      tenantId: tenantLogoMatch[1].toLowerCase(),
    };
  }

  const tenantQrisMatch = TENANT_QRIS_KEY_PATTERN.exec(candidate.key);
  if (tenantQrisMatch) {
    return {
      kind: "tenant_qris",
      tenantId: tenantQrisMatch[1].toLowerCase(),
    };
  }

  if (candidate.source === "local-logos") {
    const localLogoMatch = LOCAL_TENANT_IMAGE_KEY_PATTERN.exec(candidate.key);
    if (localLogoMatch) {
      return {
        kind: "tenant_logo",
        tenantId: localLogoMatch[1].toLowerCase(),
      };
    }
  }

  if (candidate.source === "local-qris") {
    const localQrisMatch = LOCAL_TENANT_IMAGE_KEY_PATTERN.exec(candidate.key);
    if (localQrisMatch) {
      return {
        kind: "tenant_qris",
        tenantId: localQrisMatch[1].toLowerCase(),
      };
    }
  }

  const itemImageMatch = ITEM_IMAGE_KEY_PATTERN.exec(candidate.key);
  if (itemImageMatch) {
    return {
      kind: "item_image",
      tenantId: itemImageMatch[1].toLowerCase(),
      itemId: itemImageMatch[2].toLowerCase(),
    };
  }

  return null;
}

function validateMinAgeMinutes(rawMinutes: number | undefined): number {
  const minAgeMinutes = rawMinutes ?? DEFAULT_ORPHAN_MIN_AGE_MINUTES;
  if (!Number.isFinite(minAgeMinutes) || minAgeMinutes < 0) {
    throw new ValidationError(
      "Batas usia minimum cleanup harus berupa angka >= 0.",
    );
  }
  return minAgeMinutes;
}

function evaluateManagedObject(
  parsed: ParsedManagedKey,
  tenantById: Map<string, TenantLogoReference>,
  itemByCompositeKey: Map<string, ItemImageReference>,
): OrphanReason | null {
  if (parsed.kind === "tenant_logo") {
    const tenant = tenantById.get(parsed.tenantId);
    if (!tenant) {
      return "missing_tenant";
    }
    return hasActiveUrl(tenant.logoUrl) ? null : "cleared_logo";
  }

  if (parsed.kind === "tenant_qris") {
    const tenant = tenantById.get(parsed.tenantId);
    if (!tenant) {
      return "missing_tenant";
    }
    return hasActiveUrl(tenant.qrisImageUrl) ? null : "cleared_qris";
  }

  const item = itemByCompositeKey.get(
    buildItemCompositeKey(parsed.tenantId, parsed.itemId),
  );
  if (!item) {
    return "missing_item";
  }
  return hasActiveUrl(item.imageUrl) ? null : "cleared_item_image";
}

export function planOrphanCleanup(params: {
  objects: StorageObjectCandidate[];
  tenants: TenantLogoReference[];
  items: ItemImageReference[];
  now?: Date;
  minAgeMinutes?: number;
}): OrphanCleanupPlan {
  const minAgeMinutes = validateMinAgeMinutes(params.minAgeMinutes);
  const nowMs = (params.now ?? new Date()).getTime();
  const minAgeMs = minAgeMinutes * MS_PER_MINUTE;

  const tenantById = new Map<string, TenantLogoReference>();
  for (const tenant of params.tenants) {
    tenantById.set(tenant.id.toLowerCase(), tenant);
  }

  const itemByCompositeKey = new Map<string, ItemImageReference>();
  for (const item of params.items) {
    itemByCompositeKey.set(buildItemCompositeKey(item.tenantId, item.id), item);
  }

  let skippedRecentCount = 0;
  let skippedUnknownKeyCount = 0;
  let retainedCount = 0;
  let totalOrphanBytes = 0;
  const orphans: OrphanDecision[] = [];

  for (const candidate of params.objects) {
    const ageMs = nowMs - candidate.lastModified.getTime();
    // Skip invalid timestamps conservatively alongside files inside the grace window.
    if (!Number.isFinite(ageMs) || ageMs < minAgeMs) {
      skippedRecentCount += 1;
      continue;
    }

    const parsed = parseManagedObjectKey(candidate);
    if (!parsed) {
      skippedUnknownKeyCount += 1;
      continue;
    }

    const reason = evaluateManagedObject(
      parsed,
      tenantById,
      itemByCompositeKey,
    );
    if (!reason) {
      retainedCount += 1;
      continue;
    }

    orphans.push({ candidate, reason });
    totalOrphanBytes += candidate.size;
  }

  return {
    scannedCount: params.objects.length,
    skippedRecentCount,
    skippedUnknownKeyCount,
    retainedCount,
    orphans,
    totalOrphanBytes,
  };
}

async function normalizeDirForCompare(dirPath: string): Promise<string> {
  let resolved = path.resolve(dirPath);
  try {
    resolved = await fs.realpath(/*turbopackIgnore: true*/ resolved);
  } catch {
    // Directory may not exist yet; fall back to lexical path resolution.
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function normalizeEntryPathForCompare(
  normalizedBaseDir: string,
  relativeKey: string,
): string {
  const platformRelative = relativeKey.split("/").join(path.sep);
  const fullPath = path.resolve(normalizedBaseDir, platformRelative);
  return process.platform === "win32" ? fullPath.toLowerCase() : fullPath;
}

export async function collectManagedStorageObjects(): Promise<
  StorageObjectCandidate[]
> {
  if (getStorageDriver() === "s3") {
    const entries = await listStorageObjects({ prefix: "tenants/" });
    return entries.map((entry) => ({
      ...entry,
      source: "s3",
    }));
  }

  const localRootDir = resolveLocalStorageRoot();
  const localLogosDir = resolveTenantLogoDir();
  const localQrisDir = resolveTenantQrisDir();
  const [
    normalizedRootDir,
    normalizedLogosDir,
    normalizedQrisDir,
    rootEntries,
    logoEntries,
    qrisEntries,
  ] = await Promise.all([
    normalizeDirForCompare(localRootDir),
    normalizeDirForCompare(localLogosDir),
    normalizeDirForCompare(localQrisDir),
    listStorageObjects({ prefix: "tenants/", localBaseDir: localRootDir }),
    listStorageObjects({ localBaseDir: localLogosDir }),
    listStorageObjects({ localBaseDir: localQrisDir }),
  ]);

  const candidates: StorageObjectCandidate[] = [];
  const seenAbsolutePaths = new Set<string>();

  for (const entry of rootEntries) {
    seenAbsolutePaths.add(
      normalizeEntryPathForCompare(normalizedRootDir, entry.key),
    );
    candidates.push({
      ...entry,
      source: "local-root",
      localBaseDir: localRootDir,
      localRelativePath: entry.key,
    });
  }

  for (const entry of logoEntries) {
    const entryAbsPath = normalizeEntryPathForCompare(
      normalizedLogosDir,
      entry.key,
    );
    if (seenAbsolutePaths.has(entryAbsPath)) {
      continue;
    }
    seenAbsolutePaths.add(entryAbsPath);
    candidates.push({
      ...entry,
      source: "local-logos",
      localBaseDir: localLogosDir,
      localRelativePath: entry.key,
    });
  }

  for (const entry of qrisEntries) {
    const entryAbsPath = normalizeEntryPathForCompare(
      normalizedQrisDir,
      entry.key,
    );
    if (seenAbsolutePaths.has(entryAbsPath)) {
      continue;
    }
    seenAbsolutePaths.add(entryAbsPath);
    candidates.push({
      ...entry,
      source: "local-qris",
      localBaseDir: localQrisDir,
      localRelativePath: entry.key,
    });
  }

  return candidates;
}

export async function executeOrphanCleanup(params: {
  plan: OrphanCleanupPlan;
  apply: boolean;
}): Promise<OrphanCleanupExecutionResult> {
  if (!params.apply) {
    return {
      ...params.plan,
      dryRun: true,
      deletedCount: 0,
      deletedBytes: 0,
      errors: [],
    };
  }

  let deletedCount = 0;
  let deletedBytes = 0;
  const errors: Array<{ key: string; message: string }> = [];

  for (const orphan of params.plan.orphans) {
    try {
      await deleteStorageObject({
        key: orphan.candidate.key,
        localBaseDir: orphan.candidate.localBaseDir,
        localRelativePath: orphan.candidate.localRelativePath,
      });
      deletedCount += 1;
      deletedBytes += orphan.candidate.size;
    } catch (error) {
      errors.push({
        key: orphan.candidate.key,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    ...params.plan,
    dryRun: false,
    deletedCount,
    deletedBytes,
    errors,
  };
}

export async function runDatabaseOrphanCleanup(options?: {
  apply?: boolean;
  minAgeMinutes?: number;
}): Promise<OrphanCleanupExecutionResult> {
  const minAgeMinutes = validateMinAgeMinutes(options?.minAgeMinutes);

  // Lazy-import DB modules so pure helpers stay usable without DATABASE_URL.
  const [{ db }, { items, tenants }] = await Promise.all([
    import("@/db"),
    import("@/db/schema.mysql"),
  ]);

  const [tenantRows, itemRows, objects] = await Promise.all([
    db
      .select({
        id: tenants.id,
        logoUrl: tenants.logoUrl,
        qrisImageUrl: tenants.qrisImageUrl,
      })
      .from(tenants),
    db
      .select({
        id: items.id,
        tenantId: items.tenantId,
        imageUrl: items.imageUrl,
      })
      .from(items),
    collectManagedStorageObjects(),
  ]);

  const plan = planOrphanCleanup({
    objects,
    tenants: tenantRows,
    items: itemRows,
    minAgeMinutes,
  });

  return executeOrphanCleanup({
    plan,
    apply: options?.apply ?? false,
  });
}
