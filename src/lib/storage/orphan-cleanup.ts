/**
 * @file orphan-cleanup.ts
 * Modul deteksi dan pembersihan file gambar yatim (orphan) di layer storage hibrida.
 *
 * File dianggap orphan jika cocok dengan pola path yang dikelola aplikasi (logo usaha,
 * gambar QRIS, atau foto produk), sudah melewati masa tenggang (`minAgeMinutes`), tetapi
 * baris entitas terkait di database sudah dihapus atau URL gambarnya sudah dikosongkan.
 *
 * Alur kerja dan prinsip keamanan:
 * 1. Pemisahan logika murni dan I/O: `planOrphanCleanup` adalah fungsi murni (mudah diuji)
 *    tanpa akses disk/DB, sedangkan `collectManagedStorageObjects`, `executeOrphanCleanup`,
 *    dan `runDatabaseOrphanCleanup` menangani I/O.
 * 2. Masa tenggang (default 60 menit) dan pengabaian timestamp tidak valid melindungi file
 *    yang baru saja diunggah sebelum transaksi database selesai di-commit.
 * 3. Key yang tidak dikenali selalu dilewati (`skippedUnknownKeyCount`) agar file lain
 *    di bucket/folder tidak pernah terhapus secara tidak sengaja.
 * 4. Mode aman default: `runDatabaseOrphanCleanup` berjalan dry-run (`apply: false`) bila
 *    tidak diminta menghapus secara eksplisit.
 * 5. Lookup O(1) dengan `Map` (bukan scan nested loop O(N*M)) dan deduplikasi path lokal
 *    dengan `Set` agar direktori yang tumpang tindih tidak dipindai dua kali.
 */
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

/** Usia minimum default (menit) sebelum file tak bertuan boleh dianggap kandidat orphan. */
export const DEFAULT_ORPHAN_MIN_AGE_MINUTES = 60;
const MS_PER_MINUTE = 60_000;

// Potongan pola regex untuk mencocokkan UUID standar dan allowlist ekstensi gambar.
const UUID_PATTERN_SOURCE =
  "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const IMAGE_EXT_SOURCE = "(?:png|jpg|webp)";

// Pola key objek terkelola pada S3/local-root maupun folder datar lokal lama (logos/qris).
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

/** Referensi minimal baris `tenants` dari DB untuk pengecekan logo dan QRIS. */
export type TenantLogoReference = {
  id: string;
  logoUrl: string | null;
  qrisImageUrl?: string | null;
};

/** Referensi minimal baris `items` dari DB untuk pengecekan foto produk. */
export type ItemImageReference = {
  id: string;
  tenantId: string;
  imageUrl: string | null;
};

/** Entri file hasil pemindaian storage beserta asal direktori/driver untuk penghapusan akurat. */
export type StorageObjectCandidate = StoredObjectEntry & {
  source: "s3" | "local-root" | "local-logos" | "local-qris";
  localBaseDir?: string;
  localRelativePath?: string;
};

/** Alasan mengapa sebuah file terkelola diklasifikasikan sebagai orphan. */
export type OrphanReason =
  | "missing_tenant"
  | "cleared_logo"
  | "cleared_qris"
  | "missing_item"
  | "cleared_item_image";

/** Pasangan kandidat file dan alasan ia dianggap orphan. */
export type OrphanDecision = {
  candidate: StorageObjectCandidate;
  reason: OrphanReason;
};

/** Ringkasan rencana cleanup sebelum penghapusan dijalankan. */
export type OrphanCleanupPlan = {
  scannedCount: number;
  skippedRecentCount: number;
  skippedUnknownKeyCount: number;
  retainedCount: number;
  orphans: OrphanDecision[];
  totalOrphanBytes: number;
};

/** Hasil akhir eksekusi cleanup (dry-run maupun apply nyata) beserta daftar error per key. */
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

/**
 * Membentuk kunci gabungan `tenantId:itemId` berhuruf kecil untuk indeks `Map` item.
 *
 * @param tenantId UUID tenant.
 * @param itemId UUID item.
 * @returns Kunci string unik per pasangan tenant dan item.
 */
function buildItemCompositeKey(tenantId: string, itemId: string): string {
  return `${tenantId.toLowerCase()}:${itemId.toLowerCase()}`;
}

/**
 * Memeriksa apakah kolom URL gambar di database berisi string non-kosong.
 *
 * @param value Nilai URL dari DB.
 * @returns `true` jika file masih direferensikan aktif.
 */
function hasActiveUrl(value: string | null | undefined): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Mengenali jenis aset (logo tenant, QRIS tenant, atau foto item) dari key dan sumber file.
 *
 * @param candidate Entri objek hasil pemindaian storage.
 * @returns Metadata hasil parsing, atau `null` bila key tidak termasuk pola terkelola.
 */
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

/**
 * Memvalidasi parameter batas usia minimum cleanup agar berupa angka terhingga `>= 0`.
 *
 * @param rawMinutes Nilai menit opsional dari pemanggil.
 * @returns Nilai menit yang valid (default `DEFAULT_ORPHAN_MIN_AGE_MINUTES`).
 * @throws {ValidationError} Jika bukan angka valid atau bernilai negatif.
 */
function validateMinAgeMinutes(rawMinutes: number | undefined): number {
  const minAgeMinutes = rawMinutes ?? DEFAULT_ORPHAN_MIN_AGE_MINUTES;
  if (!Number.isFinite(minAgeMinutes) || minAgeMinutes < 0) {
    throw new ValidationError(
      "Batas usia minimum cleanup harus berupa angka >= 0.",
    );
  }
  return minAgeMinutes;
}

/**
 * Menilai apakah satu objek terkelola masih dipakai oleh data DB atau sudah menjadi orphan.
 *
 * @param parsed Informasi jenis dan ID hasil parsing key objek.
 * @param tenantById Indeks tenant berdasarkan UUID huruf kecil.
 * @param itemByCompositeKey Indeks item berdasarkan kunci `tenantId:itemId`.
 * @returns Alasan orphan bila harus dihapus, atau `null` bila file masih aktif.
 */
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

/**
 * Menyusun rencana cleanup orphan secara murni (tanpa I/O) dengan membandingkan
 * daftar objek di storage terhadap referensi aktif `tenants` dan `items`.
 *
 * @param params Daftar objek hasil scan, referensi tenant & item, waktu acuan, dan batas usia.
 * @returns Rencana cleanup lengkap beserta statistik skip, retain, dan daftar orphan.
 */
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

  // Pre-index data DB ke Map supaya pencarian tiap objek berjalan O(1), bukan O(N*M).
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
    // Abaikan timestamp rusak/NaN secara konservatif bersama file yang masih dalam masa tenggang.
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

/**
 * Menormalkan path direktori lokal untuk perbandingan deduplikasi lintas folder.
 * Di Windows (`win32`), path diubah ke huruf kecil karena sistem file tidak case-sensitive.
 *
 * @param dirPath Path direktori yang akan dinormalisasi.
 * @returns Path absolut kanonik (via `realpath` bila tersedia).
 */
async function normalizeDirForCompare(dirPath: string): Promise<string> {
  let resolved = path.resolve(dirPath);
  try {
    resolved = await fs.realpath(/*turbopackIgnore: true*/ resolved);
  } catch {
    // Direktori mungkin belum ada; pakai hasil resolusi leksikal sebagai fallback.
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Menggabungkan direktori dasar ternormalisasi dan key relatif menjadi path pembanding unik.
 *
 * @param normalizedBaseDir Path direktori dasar hasil `normalizeDirForCompare`.
 * @param relativeKey Key relatif berpemisah `/`.
 * @returns Path absolut ternormalisasi untuk dicek pada `Set` deduplikasi.
 */
function normalizeEntryPathForCompare(
  normalizedBaseDir: string,
  relativeKey: string,
): string {
  const platformRelative = relativeKey.split("/").join(path.sep);
  const fullPath = path.resolve(normalizedBaseDir, platformRelative);
  return process.platform === "win32" ? fullPath.toLowerCase() : fullPath;
}

/**
 * Memindai semua lokasi objek yang dikelola aplikasi pada driver aktif:
 * - Mode S3: memindai prefix `tenants/`.
 * - Mode lokal: memindai `local-root/tenants/`, `TENANT_LOGO_DIR`, dan `TENANT_QRIS_DIR`
 *   secara paralel lalu melakukan deduplikasi path absolut bila direktori saling bertumpuk.
 *
 * @returns Daftar kandidat objek storage beserta metadata asalnya.
 */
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
  // Lacak path absolut yang sudah masuk agar file di folder bertumpuk tidak diproses dua kali.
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

/**
 * Menjalankan rencana cleanup orphan. Bila `apply` bernilai `false`, fungsi hanya
 * mengembalikan simulasi (dry-run) tanpa menghapus satu file pun.
 *
 * @param params Rencana cleanup dan flag `apply` untuk eksekusi nyata.
 * @returns Ringkasan hasil eksekusi termasuk jumlah file terhapus dan daftar error per key.
 */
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

/**
 * Menjalankan alur cleanup orphan end-to-end terhadap database dan storage aktif.
 * Default berjalan dalam mode dry-run (`apply: false`) demi keamanan.
 *
 * @param options Opsi eksekusi: `apply` untuk benar-benar menghapus dan `minAgeMinutes` untuk masa tenggang.
 * @returns Hasil eksekusi cleanup lengkap.
 */
export async function runDatabaseOrphanCleanup(options?: {
  apply?: boolean;
  minAgeMinutes?: number;
}): Promise<OrphanCleanupExecutionResult> {
  const minAgeMinutes = validateMinAgeMinutes(options?.minAgeMinutes);

  // Lazy-import modul DB agar helper murni di file ini tetap dapat dipakai tanpa `DATABASE_URL`.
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
