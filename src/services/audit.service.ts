/**
 * @file audit.service.ts
 * Layanan pencatatan dan pembacaan jejak audit (*audit trail*) sistem POS secara
 * *append-only* (hanya tambah dan baca; tidak menyediakan fungsi ubah atau hapus
 * demi menjaga integritas bukti audit sesuai kebutuhan FR-AUD-01/02).
 *
 * Fitur keamanan dan kualitas utama:
 * 1. Penyaringan field sensitif (*redaction*): sebelum `beforeValue` dan `afterValue`
 *    disimpan, semua kunci yang menyerupai kredensial (password, secret, token,
 *    authorization, apiKey, pin, pinHash) diganti menjadi `"[REDACTED]"` secara rekursif.
 * 2. Proteksi referensi melingkar (*circular reference*) memakai `WeakSet` saat
 *    menelusuri objek agar tidak terjadi *stack overflow*.
 * 3. Kontrol akses (RBAC): pembacaan log dibatasi dengan izin `audit:view` (Pemilik usaha).
 * 4. Isolasi multi-tenant dan zona waktu: filter selalu terikat `tenantId`, dan rentang
 *    tanggal bisnis dikonversi ke batas UTC yang ramah indeks (`>= startUtc` dan `< endExclusiveUtc`).
 */
import {
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  isNotNull,
  lt,
  sql,
  type SQL,
} from "drizzle-orm";
import { v7 as uuidv7 } from "uuid";
import { z } from "zod";
import { db, type Database } from "@/db";
import { auditLogs, users } from "@/db/schema.mysql";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/lib/auth/errors";
import { canAccess } from "@/lib/auth/permissions";
import { MAX_EXPORT_ROWS } from "@/lib/constants/limits";
import { parseBusinessDateRangeToUtc } from "@/lib/datetime";
import { findTenantBusinessSettings } from "@/repositories/tenant.repository";
import type { TenantContext } from "./tenant-context";

/** Jumlah default baris log audit per halaman. */
export const DEFAULT_AUDIT_LOGS_LIMIT = 25;
/** Batas maksimum baris log audit per halaman agar query tetap ringan. */
export const MAX_AUDIT_LOGS_LIMIT = 100;
/** Batas maksimum nomor halaman untuk mencegah offset terlalu besar. */
export const MAX_AUDIT_LOGS_PAGE = 1000;

/** Batas panjang kolom `actor_role` sesuai skema tabel. */
const MAX_ACTOR_ROLE_LENGTH = 32;
/** Batas panjang kolom `ip_address` (cukup untuk alamat IPv6). */
const MAX_IP_ADDRESS_LENGTH = 64;
/** Batas panjang kolom `user_agent` agar tidak meluap dari ukuran kolom DB. */
const MAX_USER_AGENT_LENGTH = 255;

/**
 * Pola regex *case-insensitive* untuk mengenali nama field kredensial/rahasia.
 * Penanda `^...$` pada `pin` dan `pin_hash` mencegah false positive pada kata
 * seperti `shipping` atau `opinion`.
 */
const SENSITIVE_AUDIT_KEY_PATTERN =
  /(password|secret|token|authorization|api_?key|^pin$|^pin_?hash$)/i;
/** Teks pengganti untuk nilai field sensitif di dalam `audit_logs`. */
const REDACTED_VALUE = "[REDACTED]";
/** Skema validasi UUID untuk parameter filter `actorId`. */
const actorIdFilterSchema = z.uuid("Parameter actorId tidak valid.");
// Gunakan snapshot immutable `audit_logs.actor_role` sebagai prioritas utama, lalu fallback
// ke peran user saat ini khusus baris historis lama yang kolom `actor_role`-nya bernilai NULL.
const resolvedActorRoleExpr = sql<
  string | null
>`COALESCE(${auditLogs.actorRole}, ${users.role})`;
// Join selalu diikat dengan tenantId agar peran tidak pernah bocor lintas tenant.
const auditActorJoinCondition = and(
  eq(users.id, auditLogs.actorId),
  eq(users.tenantId, auditLogs.tenantId),
);

/**
 * Mengganti karakter kontrol ASCII (0x00..0x1F dan 0x7F) dengan satu spasi
 * agar metadata header tidak menyisipkan newline atau byte kontrol ke log audit.
 * Memakai pemeriksaan `charCodeAt` agar bebas peringatan lint `no-control-regex`.
 *
 * @param value Teks mentah yang mungkin berisi karakter kontrol.
 * @returns Teks baru dengan rangkaian karakter kontrol diringkas menjadi satu spasi.
 */
function stripAsciiControlChars(value: string): string {
  let result = "";
  let inControlRun = false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) {
      if (!inControlRun) {
        result += " ";
        inControlRun = true;
      }
      continue;
    }
    result += value[index];
    inControlRun = false;
  }
  return result;
}

/**
 * Merapikan metadata teks opsional (ganti karakter kontrol ASCII dengan spasi,
 * hapus spasi tepi, ubah kosong menjadi `null`, lalu potong sesuai batas kolom DB).
 *
 * @param value Teks mentah yang mungkin kosong, `null`, atau `undefined`.
 * @param maxLength Panjang maksimum karakter sesuai kolom tabel `audit_logs`.
 * @returns Teks yang sudah dinormalisasi, atau `null` bila kosong.
 */
function normalizeOptionalAuditText(
  value: string | null | undefined,
  maxLength: number,
): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const sanitized = stripAsciiControlChars(value).trim();
  if (sanitized.length === 0) {
    return null;
  }
  return sanitized.slice(0, maxLength);
}

/**
 * Menelusuri nilai secara rekursif untuk menyensor kunci sensitif pada objek maupun array.
 * Menggunakan `WeakSet` sebagai pelacak objek yang sedang dikunjungi guna memutus
 * siklus referensi melingkar tanpa memblokir objek yang sama di cabang berbeda.
 *
 * @param value Nilai saat ini yang sedang diperiksa.
 * @param seen Kumpulan referensi objek aktif pada jalur rekursi saat ini.
 * @returns Salinan nilai baru yang aman untuk disimpan sebagai JSON audit.
 */
function redactAuditValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  // Biarkan objek Date apa adanya agar serialisasi JSON tetap menjaga format ISO.
  if (value instanceof Date) {
    return value;
  }
  if (seen.has(value)) {
    return "[CIRCULAR]";
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactAuditValue(item, seen));
    }
    const redacted: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (SENSITIVE_AUDIT_KEY_PATTERN.test(key)) {
        redacted[key] = REDACTED_VALUE;
      } else {
        redacted[key] = redactAuditValue(entry, seen);
      }
    }
    return redacted;
  } finally {
    // Hapus dari WeakSet saat keluar cabang agar objek non-siklik yang dipakai ulang
    // pada dua properti saudara tetap diproses normal (bukan dianggap [CIRCULAR]).
    seen.delete(value);
  }
}

/**
 * Menyaring field kredensial/secret secara rekursif sebelum ditulis ke `audit_logs`.
 *
 * @param value Snapshot objek sebelum atau sesudah perubahan.
 * @returns Objek baru dengan nilai sensitif tersensor, atau `null` bila input kosong.
 */
export function redactSensitiveAuditFields(
  value: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!value) {
    return null;
  }
  return redactAuditValue(value, new WeakSet<object>()) as Record<
    string,
    unknown
  >;
}

/**
 * Tipe executor database umum yang bisa menerima koneksi `db` maupun transaksi `tx`.
 */
export type DbExecutor = Pick<
  Database,
  "insert" | "select" | "update" | "delete" | "query"
>;

/**
 * Tipe executor minimal khusus operasi `insert`, cocok untuk fungsi pencatatan
 * append-only seperti `recordAuditLog` dan `recordAnalyticsEvent`.
 */
export type AuditInsertExecutor = Pick<Database, "insert">;

/**
 * Payload masukan untuk menulis satu baris log audit.
 */
export interface AuditLogInput {
  /** ID tenant tempat kejadian berlangsung. */
  tenantId: string;
  /** ID pengguna pelaku aksi, atau `null` untuk aksi sistem/otomatis. */
  actorId: string | null;
  /** Snapshot nama pelaku saat aksi terjadi agar tetap terbaca walau nama pengguna diubah kelak. */
  actorNameSnapshot: string;
  /** Peran pelaku saat aksi terjadi (opsional, dipotong maks 32 karakter). */
  actorRole?: string | null;
  /** Alamat IP klien asal request (opsional). */
  ipAddress?: string | null;
  /** Header User-Agent browser/perangkat (opsional). */
  userAgent?: string | null;
  /** Nama aksi terstruktur (mis. `auth.login_succeeded`, `outlet.created`). */
  action: string;
  /** Jenis entitas yang terdampak (mis. `user`, `tenant`, `outlet`, `item`). */
  entityType: string;
  /** ID entitas yang terdampak. */
  entityId: string;
  /** Snapshot keadaan data sebelum perubahan (akan disensor otomatis). */
  beforeValue?: Record<string, unknown> | null;
  /** Snapshot keadaan data sesudah perubahan (akan disensor otomatis). */
  afterValue?: Record<string, unknown> | null;
}

/**
 * Data transfer object untuk satu baris log audit yang dikembalikan ke UI/API.
 */
export interface AuditLogDto {
  /** ID unik log audit (UUIDv7). */
  id: string;
  /** ID tenant pemilik log. */
  tenantId: string;
  /** ID aktor pelaku aksi, atau `null`. */
  actorId: string | null;
  /** Nama pelaku yang direkam saat aksi berlangsung. */
  actorNameSnapshot: string;
  /** Peran pelaku saat aksi berlangsung, atau `null` pada log lama. */
  actorRole: string | null;
  /** Alamat IP pelaku jika tersedia. */
  ipAddress: string | null;
  /** Informasi browser/perangkat pelaku jika tersedia. */
  userAgent: string | null;
  /** Kode aksi yang dilakukan. */
  action: string;
  /** Tipe entitas sasaran. */
  entityType: string;
  /** ID entitas sasaran. */
  entityId: string;
  /** Snapshot nilai sebelum mutasi (sudah tersensor). */
  beforeValue: Record<string, unknown> | null;
  /** Snapshot nilai sesudah mutasi (sudah tersensor). */
  afterValue: Record<string, unknown> | null;
  /** Waktu pencatatan log (UTC). */
  createdAt: Date;
}

/**
 * Parameter filter dan paginasi untuk membaca daftar log audit.
 */
export interface ListAuditLogsInput {
  /** Filter berdasarkan kode aksi tertentu (maks 64 karakter). */
  action?: string;
  /** Filter berdasarkan tipe entitas tertentu (maks 64 karakter). */
  entityType?: string;
  /** Filter berdasarkan UUID pelaku aksi. */
  actorId?: string;
  /** Batas awal tanggal bisnis (`YYYY-MM-DD`). */
  dateFrom?: string;
  /** Batas akhir tanggal bisnis inklusif (`YYYY-MM-DD`). */
  dateTo?: string;
  /** Nomor halaman (1-indexed, default `1`). */
  page?: number;
  /** Jumlah baris per halaman (default `DEFAULT_AUDIT_LOGS_LIMIT`). */
  limit?: number;
}

/**
 * Opsi dropdown filter pelaku aksi pada halaman log audit.
 */
export interface AuditLogActorFilterOption {
  /** UUID pengguna pelaku aksi. */
  id: string;
  /** Nama snapshot pelaku aksi. */
  name: string;
  /** Peran pelaku jika tersedia, atau `null` untuk log historis. */
  role: string | null;
}

/**
 * Hasil paginasi log audit beserta daftar opsi filter dropdown (diisi pada halaman 1).
 */
export interface AuditLogListResult {
  /** Daftar baris log audit pada halaman yang diminta. */
  items: AuditLogDto[];
  /** Metadata paginasi. */
  pagination: {
    /** Halaman aktif saat ini. */
    page: number;
    /** Jumlah maksimum baris per halaman. */
    limit: number;
    /** Total seluruh baris yang cocok dengan filter. */
    total: number;
    /** Total halaman yang tersedia (`0` bila belum ada data). */
    totalPages: number;
  };
  /** Opsi filter yang diturunkan dari histori log tenant (hanya diambil pada halaman 1). */
  filters: {
    /** Daftar unik kode aksi yang pernah terjadi. */
    actions: string[];
    /** Daftar unik tipe entitas yang pernah tercatat. */
    entityTypes: string[];
    /** Daftar unik pelaku aksi (dideduplikasi per `actorId`). */
    actors: AuditLogActorFilterOption[];
  };
}

/**
 * Menulis satu catatan log audit ke database (dapat memakai `db` atau transaksi `tx`).
 * Seluruh field sensitif pada `beforeValue` dan `afterValue` disensor otomatis.
 *
 * @param txOrDb Executor database (`db` atau transaksi `tx`) yang mendukung `insert`.
 * @param input Detail kejadian audit yang akan disimpan.
 * @returns ID unik log audit baru (UUIDv7).
 */
export async function recordAuditLog(
  txOrDb: AuditInsertExecutor,
  input: AuditLogInput,
): Promise<string> {
  const auditId = uuidv7();

  await txOrDb.insert(auditLogs).values({
    id: auditId,
    tenantId: input.tenantId,
    actorId: input.actorId,
    // Potong panjang string agar sesuai batas kolom skema MySQL dan mencegah DB error.
    actorNameSnapshot: input.actorNameSnapshot.slice(0, 160),
    actorRole: normalizeOptionalAuditText(
      input.actorRole,
      MAX_ACTOR_ROLE_LENGTH,
    ),
    ipAddress: normalizeOptionalAuditText(
      input.ipAddress,
      MAX_IP_ADDRESS_LENGTH,
    ),
    userAgent: normalizeOptionalAuditText(
      input.userAgent,
      MAX_USER_AGENT_LENGTH,
    ),
    action: input.action.slice(0, 64),
    entityType: input.entityType.slice(0, 64),
    entityId: input.entityId,
    // Wajib lewat redaction agar kredensial/token tidak pernah tersimpan plaintext.
    beforeValue: redactSensitiveAuditFields(input.beforeValue),
    afterValue: redactSensitiveAuditFields(input.afterValue),
  });

  return auditId;
}

/**
 * Memvalidasi filter teks/UUID/tanggal dan menyusun klausa `WHERE` SQL untuk
 * pembacaan maupun ekspor log audit agar kedua jalur memakai aturan identik.
 *
 * @param ctx Konteks tenant aktif (selalu menjadi filter pertama).
 * @param input Filter opsional (`action`, `entityType`, `actorId`, `dateFrom`, `dateTo`).
 * @returns Ekspresi `WHERE` Drizzle siap dipakai pada query `auditLogs`.
 * @throws {ValidationError} Bila panjang teks filter atau UUID `actorId` tidak valid.
 * @throws {NotFoundError} Bila pengaturan usaha tidak ditemukan saat mengonversi tanggal.
 */
async function buildAuditLogsWhereClause(
  ctx: TenantContext,
  input: Omit<ListAuditLogsInput, "page" | "limit">,
): Promise<SQL<unknown> | undefined> {
  const action = input.action?.trim() || undefined;
  const entityType = input.entityType?.trim() || undefined;
  const rawActorId = input.actorId?.trim() || undefined;

  if (action && action.length > 64) {
    throw new ValidationError("Parameter action maksimal 64 karakter.");
  }
  if (entityType && entityType.length > 64) {
    throw new ValidationError("Parameter entityType maksimal 64 karakter.");
  }

  let actorId: string | undefined;
  if (rawActorId) {
    const parsedActorId = actorIdFilterSchema.safeParse(rawActorId);
    if (!parsedActorId.success) {
      throw new ValidationError("Parameter actorId tidak valid.");
    }
    actorId = parsedActorId.data;
  }

  // Kondisi tenantId selalu dipasang sebagai filter pertama untuk isolasi multi-tenant.
  const conditions: SQL<unknown>[] = [eq(auditLogs.tenantId, ctx.tenantId)];

  if (action) {
    conditions.push(eq(auditLogs.action, action));
  }
  if (entityType) {
    conditions.push(eq(auditLogs.entityType, entityType));
  }
  if (actorId) {
    conditions.push(eq(auditLogs.actorId, actorId));
  }

  const dateFrom = input.dateFrom?.trim() || undefined;
  const dateTo = input.dateTo?.trim() || undefined;

  if (dateFrom || dateTo) {
    // Ambil timezone tenant hanya jika filter tanggal dipakai agar tidak menambah query tak perlu.
    const tenant = await findTenantBusinessSettings(db, ctx.tenantId);
    if (!tenant) {
      throw new NotFoundError("Pengaturan usaha tidak ditemukan.");
    }

    // Gunakan rentang UTC semi-terbuka [startUtc, endExclusiveUtc) agar query sargable
    // dan tetap dapat memanfaatkan indeks pada kolom created_at.
    if (dateFrom && dateTo) {
      const range = parseBusinessDateRangeToUtc(
        dateFrom,
        dateTo,
        tenant.timezone,
      );
      conditions.push(
        gte(auditLogs.createdAt, range.startUtc),
        lt(auditLogs.createdAt, range.endExclusiveUtc),
      );
    } else if (dateFrom) {
      const range = parseBusinessDateRangeToUtc(
        dateFrom,
        dateFrom,
        tenant.timezone,
      );
      conditions.push(gte(auditLogs.createdAt, range.startUtc));
    } else if (dateTo) {
      const range = parseBusinessDateRangeToUtc(
        dateTo,
        dateTo,
        tenant.timezone,
      );
      conditions.push(lt(auditLogs.createdAt, range.endExclusiveUtc));
    }
  }

  return and(...conditions);
}

/**
 * Mengambil log audit secara read-only khusus pengguna dengan izin `audit:view` (Pemilik usaha).
 * Tidak ada operasi ubah atau hapus demi integritas jejak audit (FR-AUD-01/02).
 *
 * @param ctx Konteks tenant dan pengguna dari sesi aktif.
 * @param input Parameter filter (aksi, entitas, pelaku, rentang tanggal) dan paginasi.
 * @returns Baris log audit terurut terbaru, info paginasi, dan opsi filter (halaman 1).
 * @throws {ForbiddenError} Bila pengguna tidak memiliki izin `audit:view`.
 * @throws {ValidationError} Bila `page`, `limit`, panjang teks filter, atau format UUID `actorId` tidak valid.
 * @throws {NotFoundError} Bila pengaturan usaha tidak ditemukan saat mengonversi zona waktu filter tanggal.
 */
export async function listAuditLogs(
  ctx: TenantContext,
  input: ListAuditLogsInput = {},
): Promise<AuditLogListResult> {
  // Validasi izin RBAC terlebih dahulu sebelum menjalankan query apa pun.
  if (!canAccess(ctx.role, "audit:view")) {
    throw new ForbiddenError(
      "Log audit hanya dapat diakses oleh Pemilik usaha.",
    );
  }

  const page = input.page ?? 1;
  const limit = input.limit ?? DEFAULT_AUDIT_LOGS_LIMIT;

  if (!Number.isSafeInteger(page) || page < 1 || page > MAX_AUDIT_LOGS_PAGE) {
    throw new ValidationError(
      `Parameter page harus bilangan bulat antara 1 dan ${MAX_AUDIT_LOGS_PAGE}.`,
    );
  }
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > MAX_AUDIT_LOGS_LIMIT
  ) {
    throw new ValidationError(
      `Parameter limit harus bilangan bulat antara 1 dan ${MAX_AUDIT_LOGS_LIMIT}.`,
    );
  }

  const whereClause = await buildAuditLogsWhereClause(ctx, input);
  const offset = (page - 1) * limit;

  // Opsi dropdown filter cukup dimuat saat halaman 1 agar perpindahan halaman lebih hemat query.
  const shouldFetchFilters = page === 1;

  const [rows, countRows, actionRows, entityTypeRows, actorRows] =
    await Promise.all([
      db
        .select({
          id: auditLogs.id,
          tenantId: auditLogs.tenantId,
          actorId: auditLogs.actorId,
          actorNameSnapshot: auditLogs.actorNameSnapshot,
          actorRole: resolvedActorRoleExpr,
          ipAddress: auditLogs.ipAddress,
          userAgent: auditLogs.userAgent,
          action: auditLogs.action,
          entityType: auditLogs.entityType,
          entityId: auditLogs.entityId,
          beforeValue: auditLogs.beforeValue,
          afterValue: auditLogs.afterValue,
          createdAt: auditLogs.createdAt,
        })
        .from(auditLogs)
        .leftJoin(users, auditActorJoinCondition)
        .where(whereClause)
        .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
        .limit(limit)
        .offset(offset),
      db.select({ total: count() }).from(auditLogs).where(whereClause),
      shouldFetchFilters
        ? db
            .selectDistinct({ action: auditLogs.action })
            .from(auditLogs)
            .where(eq(auditLogs.tenantId, ctx.tenantId))
            .orderBy(asc(auditLogs.action))
        : Promise.resolve([]),
      shouldFetchFilters
        ? db
            .selectDistinct({ entityType: auditLogs.entityType })
            .from(auditLogs)
            .where(eq(auditLogs.tenantId, ctx.tenantId))
            .orderBy(asc(auditLogs.entityType))
        : Promise.resolve([]),
      shouldFetchFilters
        ? db
            .selectDistinct({
              id: auditLogs.actorId,
              name: auditLogs.actorNameSnapshot,
              role: resolvedActorRoleExpr,
            })
            .from(auditLogs)
            .leftJoin(users, auditActorJoinCondition)
            .where(
              and(
                eq(auditLogs.tenantId, ctx.tenantId),
                isNotNull(auditLogs.actorId),
              ),
            )
            .orderBy(
              asc(auditLogs.actorNameSnapshot),
              asc(auditLogs.actorId),
              asc(resolvedActorRoleExpr),
            )
        : Promise.resolve([]),
    ]);

  // Deduplikasi berdasarkan actorId agar pelaku yang punya log lama (role null) dan
  // log baru (role terisi) hanya tampil sekali di dropdown dengan memprioritaskan role non-null.
  const actorsById = new Map<string, AuditLogActorFilterOption>();
  for (const row of actorRows) {
    if (row.id === null) {
      continue;
    }
    const existing = actorsById.get(row.id);
    if (!existing) {
      actorsById.set(row.id, { id: row.id, name: row.name, role: row.role });
      continue;
    }
    if (existing.role === null && row.role !== null) {
      actorsById.set(row.id, { id: row.id, name: row.name, role: row.role });
    }
  }

  const total = Number(countRows[0]?.total ?? 0);

  return {
    items: rows,
    pagination: {
      page,
      limit,
      total,
      totalPages: total === 0 ? 0 : Math.ceil(total / limit),
    },
    filters: {
      actions: actionRows.map((row) => row.action),
      entityTypes: entityTypeRows.map((row) => row.entityType),
      actors: Array.from(actorsById.values()),
    },
  };
}

/**
 * Mengambil baris log audit untuk ekspor PDF hingga `MAX_EXPORT_ROWS` baris
 * tanpa menjalankan query `COUNT(*)` maupun 3 query `SELECT DISTINCT` dropdown filter.
 *
 * @param ctx Konteks tenant dan pengguna dari sesi aktif (`owner`).
 * @param input Filter opsional (`action`, `entityType`, `actorId`, `dateFrom`, `dateTo`).
 * @returns Daftar baris log audit terurut terbaru hingga `MAX_EXPORT_ROWS` baris.
 * @throws {ForbiddenError} Bila pengguna tidak memiliki izin `audit:view`.
 * @throws {ValidationError} Bila panjang teks filter, UUID `actorId`, atau tanggal tidak valid.
 * @throws {NotFoundError} Bila pengaturan usaha tidak ditemukan saat mengonversi tanggal.
 */
export async function listAuditLogsForExport(
  ctx: TenantContext,
  input: Omit<ListAuditLogsInput, "page" | "limit"> = {},
): Promise<AuditLogDto[]> {
  if (!canAccess(ctx.role, "audit:view")) {
    throw new ForbiddenError(
      "Log audit hanya dapat diakses oleh Pemilik usaha.",
    );
  }

  const whereClause = await buildAuditLogsWhereClause(ctx, input);

  return db
    .select({
      id: auditLogs.id,
      tenantId: auditLogs.tenantId,
      actorId: auditLogs.actorId,
      actorNameSnapshot: auditLogs.actorNameSnapshot,
      actorRole: resolvedActorRoleExpr,
      ipAddress: auditLogs.ipAddress,
      userAgent: auditLogs.userAgent,
      action: auditLogs.action,
      entityType: auditLogs.entityType,
      entityId: auditLogs.entityId,
      beforeValue: auditLogs.beforeValue,
      afterValue: auditLogs.afterValue,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .leftJoin(users, auditActorJoinCondition)
    .where(whereClause)
    .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
    .limit(MAX_EXPORT_ROWS);
}