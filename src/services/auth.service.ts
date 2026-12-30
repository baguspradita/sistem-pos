/**
 * @file auth.service.ts
 * Layanan autentikasi inti untuk pendaftaran usaha baru (tenant + pemilik) dan
 * verifikasi login pengguna.
 *
 * Catatan arsitektur penting:
 * Service ini TIDAK membuat cookie/token sesi JWT secara langsung. Ia memvalidasi
 * kredensial atau mendaftarkan data awal secara atomik, lalu mengembalikan `AuthResult`
 * (`user` dan `tenant`) ke layer Route Handler / Server Action untuk membuat sesi.
 *
 * Jaminan keamanan dan concurrency:
 * 1. Mode 1 toko (*single-tenant*): registrasi dilindungi MySQL advisory lock
 *    (`GET_LOCK` / `RELEASE_LOCK`) pada satu koneksi khusus selama transaksi
 *    berlangsung hingga `COMMIT`/`ROLLBACK` selesai, agar dua pendaftaran paralel
 *    tidak lolos pengecekan `hasAnyTenant()`.
 * 2. Proteksi brute-force login: slot percobaan dipesan secara atomik lewat
 *    `consumeLoginAttemptSlot()` SEBELUM proses `bcrypt` yang berat dijalankan.
 * 3. Proteksi enumerasi email / timing attack: jika email tidak ditemukan, server
 *    tetap menjalankan `verifyPassword()` terhadap `DUMMY_PASSWORD_HASH` agar waktu
 *    respons serupa dengan kasus password salah.
 * 4. Audit trail non-blokir: login gagal, diblokir, dan berhasil dicatat lewat
 *    `recordAuthAuditLogSafe()` sehingga gangguan pencatatan audit tidak memutus login.
 */
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import type { RowDataPacket } from "mysql2/promise";
import { v7 as uuidv7 } from "uuid";
import { db, pool, schema } from "@/db";
import {
  analyticsEvents,
  outlets,
  paymentMethods,
  tenants,
  units,
  userOutlets,
  users,
  type BusinessType,
  type TenantTimezone,
  type UserRole,
} from "@/db/schema.mysql";
import {
  AppError,
  AuthError,
  ConflictError,
  ForbiddenError,
  RateLimitError,
  ValidationError,
} from "@/lib/auth/errors";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import {
  consumeLoginAttemptSlot,
  resetLoginRateLimit,
} from "@/lib/auth/rate-limit";
import { revokeUserSessions } from "@/lib/auth/session";
import { isSingleTenantMode } from "@/lib/config/app-mode";
import { isMysqlDuplicateEntryError } from "@/lib/db/errors";
import type {
  ChangePasswordInput,
  LoginInput,
  RegisterInput,
} from "@/lib/validators/auth";
import { hasAnyTenant } from "@/repositories/outlet.repository";
import type { DbExecutor } from "@/repositories/types";
import { recordAuditLog, type AuditLogInput } from "./audit.service";
import type { TenantContext } from "./tenant-context";

/** Nama dasar MySQL advisory lock untuk registrasi mode 1 toko. */
const SINGLE_TENANT_REGISTER_LOCK = "pos_single_tenant_register";
/** Ekspresi SQL untuk memberi prefix nama database pada lock agar tidak bentrok antar DB. */
const SINGLE_TENANT_REGISTER_LOCK_SQL =
  "CONCAT(COALESCE(DATABASE(), 'default'), ':', ?)";
/** Batas waktu tunggu perolehan advisory lock (detik) sebelum mengembalikan HTTP 409. */
const SINGLE_TENANT_LOCK_TIMEOUT_SECONDS = 5;
/** Fallback durasi tunggu rate limit (15 menit) bila header sisa waktu tidak tersedia. */
const DEFAULT_RATE_LIMIT_RETRY_SECONDS = 900;
/** Pesan error ketika registrasi ditutup pada instalasi mode 1 toko. */
const REGISTRATION_CLOSED_MESSAGE =
  "Pendaftaran usaha baru ditutup karena sistem berjalan pada mode 1 toko.";

/**
 * Hash bcrypt valid yang dihitung sebelumnya agar waktu verifikasi tetap seragam
 * ketika alamat email tidak ditemukan saat login (mencegah user enumeration via timing).
 */
const DUMMY_PASSWORD_HASH =
  "$2b$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy";

/** Satuan ukur bawaan yang otomatis dibuat saat usaha baru mendaftar. */
const DEFAULT_UNITS = [
  { name: "pcs", symbol: "pcs", allowDecimal: false },
  { name: "porsi", symbol: "porsi", allowDecimal: false },
  { name: "kg", symbol: "kg", allowDecimal: true },
  { name: "liter", symbol: "liter", allowDecimal: true },
] as const;

/** Metode pembayaran bawaan (Tunai dan QRIS) untuk mempercepat kesiapan kasir. */
const DEFAULT_PAYMENT_METHODS = [
  {
    name: "Tunai",
    type: "cash" as const,
    requiresReference: false,
    sortOrder: 1,
  },
  {
    name: "QRIS",
    type: "non_cash" as const,
    requiresReference: true,
    sortOrder: 2,
  },
] as const;

/**
 * Ringkasan profil pengguna yang dikembalikan setelah login atau registrasi sukses
 * (tanpa menyertakan `passwordHash`).
 */
export interface AuthUserSummary {
  /** ID unik pengguna (UUIDv7). */
  id: string;
  /** ID tenant pemilik akun pengguna. */
  tenantId: string;
  /** Nama lengkap pengguna. */
  name: string;
  /** Alamat email yang sudah dinormalisasi (huruf kecil). */
  email: string;
  /** Peran akses (`owner` atau `cashier`). */
  role: UserRole;
}

/**
 * Ringkasan profil usaha (tenant) yang dikembalikan bersama data autentikasi.
 */
export interface AuthTenantSummary {
  /** ID unik tenant (UUIDv7). */
  id: string;
  /** Nama usaha. */
  name: string;
  /** Jenis usaha (mis. F&B, retail, jasa). */
  businessType: BusinessType;
  /** Zona waktu bisnis untuk laporan dan filter tanggal. */
  timezone: TenantTimezone;
}

/**
 * Hasil autentikasi berhasil yang dipakai caller untuk menerbitkan sesi login.
 */
export interface AuthResult {
  /** Data ringkas pengguna yang lolos autentikasi atau baru terdaftar. */
  user: AuthUserSummary;
  /** Data ringkas usaha milik pengguna tersebut. */
  tenant: AuthTenantSummary;
}

/**
 * Metadata jaringan/perangkat opsional untuk memperkaya jejak audit autentikasi.
 */
export interface AuthAuditMeta {
  /** Alamat IP klien asal request. */
  ipAddress?: string | null;
  /** String User-Agent perangkat/browser klien. */
  userAgent?: string | null;
}

/**
 * Parameter internal untuk menyisipkan data awal tenant dalam satu transaksi DB.
 */
interface InitialTenantInsertParams {
  tenantId: string;
  outletId: string;
  ownerId: string;
  normalizedEmail: string;
  passwordHash: string;
  input: RegisterInput;
  auditMeta?: AuthAuditMeta;
}

/**
 * Mencatat audit log autentikasi secara aman (*best-effort*).
 * Kegagalan tulis audit dicatat ke `console.error` tanpa menggagalkan alur respons login.
 *
 * @param input Payload audit log autentikasi.
 */
async function recordAuthAuditLogSafe(input: AuditLogInput): Promise<void> {
  try {
    await recordAuditLog(db, input);
  } catch (error) {
    console.error("Failed to record auth audit log:", error);
  }
}

/**
 * Mengecek apakah pendaftaran usaha baru masih dibuka.
 * Pada mode multi-tenant selalu `true`; pada mode 1 toko hanya terbuka selama belum ada tenant.
 *
 * @returns `true` jika registrasi usaha baru diperbolehkan.
 */
export async function isRegistrationOpen(): Promise<boolean> {
  if (!isSingleTenantMode()) {
    return true;
  }
  return !(await hasAnyTenant(db));
}

/**
 * Mengisi seluruh data awal bagi tenant baru di dalam satu transaksi database:
 * tenant, Outlet Utama, akun `owner`, relasi `user_outlets`, log audit registrasi,
 * satuan default, metode pembayaran default, dan event analitik `signup_completed`.
 *
 * @param tx Executor transaksi database aktif.
 * @param params ID yang sudah dibangkitkan serta payload registrasi yang siap disimpan.
 */
async function insertInitialTenantData(
  tx: DbExecutor,
  params: InitialTenantInsertParams,
): Promise<void> {
  const {
    tenantId,
    outletId,
    ownerId,
    normalizedEmail,
    passwordHash,
    input,
    auditMeta,
  } = params;

  await tx.insert(tenants).values({
    id: tenantId,
    name: input.businessName,
    businessType: input.businessType,
    timezone: input.timezone,
    currency: "IDR",
    receiptWidth: 58,
    moduleStock: true,
    moduleShift: true,
    moduleCustomer: false,
    moduleTax: false,
    onboardingCompleted: false,
  });

  await tx.insert(outlets).values({
    id: outletId,
    tenantId,
    name: "Outlet Utama",
    isActive: true,
  });

  await tx.insert(users).values({
    id: ownerId,
    tenantId,
    name: input.ownerName,
    email: normalizedEmail,
    passwordHash,
    role: "owner",
    isActive: true,
  });

  await tx.insert(userOutlets).values({
    id: uuidv7(),
    tenantId,
    userId: ownerId,
    outletId,
  });

  await recordAuditLog(tx, {
    tenantId,
    actorId: ownerId,
    actorNameSnapshot: input.ownerName,
    actorRole: "owner",
    ipAddress: auditMeta?.ipAddress,
    userAgent: auditMeta?.userAgent,
    action: "auth.registered",
    entityType: "user",
    entityId: ownerId,
    afterValue: {
      email: normalizedEmail,
      name: input.ownerName,
      role: "owner",
      tenantName: input.businessName,
    },
  });

  await tx.insert(units).values(
    DEFAULT_UNITS.map((unit) => ({
      id: uuidv7(),
      tenantId,
      name: unit.name,
      symbol: unit.symbol,
      allowDecimal: unit.allowDecimal,
    })),
  );

  await tx.insert(paymentMethods).values(
    DEFAULT_PAYMENT_METHODS.map((method) => ({
      id: uuidv7(),
      tenantId,
      name: method.name,
      type: method.type,
      isActive: true,
      requiresReference: method.requiresReference,
      sortOrder: method.sortOrder,
    })),
  );

  await tx.insert(analyticsEvents).values({
    id: uuidv7(),
    tenantId,
    eventName: "signup_completed",
    properties: {
      businessType: input.businessType,
      timezone: input.timezone,
    },
  });
}

/**
 * Menjalankan transaksi registrasi khusus mode 1 toko dengan perlindungan
 * MySQL advisory lock pada satu koneksi pool khusus.
 *
 * @param params Data awal tenant, outlet, dan pemilik usaha.
 * @throws {AppError} Kode `REGISTRATION_BUSY` (409) bila lock gagal didapat, atau `REGISTRATION_CLOSED` (403) bila tenant sudah terisi.
 */
async function runSingleTenantRegistrationTransaction(
  params: InitialTenantInsertParams,
): Promise<void> {
  // Tahan MySQL advisory lock pada satu koneksi khusus sampai COMMIT/ROLLBACK selesai
  // agar dua registrasi paralel tidak sama-sama lolos cek hasAnyTenant().
  const connection = await pool.getConnection();
  let advisoryLockAcquired = false;
  let releaseFailed = false;

  try {
    const [lockRows] = await connection.query<RowDataPacket[]>(
      `SELECT GET_LOCK(${SINGLE_TENANT_REGISTER_LOCK_SQL}, ?) AS acquired`,
      [SINGLE_TENANT_REGISTER_LOCK, SINGLE_TENANT_LOCK_TIMEOUT_SECONDS],
    );
    advisoryLockAcquired = Number(lockRows[0]?.acquired) === 1;

    if (!advisoryLockAcquired) {
      throw new AppError(
        "Pendaftaran sedang diproses. Silakan coba beberapa saat lagi.",
        409,
        "REGISTRATION_BUSY",
      );
    }

    const lockedDb = drizzle(connection, { schema, mode: "default" });
    await lockedDb.transaction(async (tx) => {
      // Cek ulang di dalam lock dan transaksi untuk mencegah kondisi balapan (race condition).
      if (await hasAnyTenant(tx)) {
        throw new AppError(
          REGISTRATION_CLOSED_MESSAGE,
          403,
          "REGISTRATION_CLOSED",
        );
      }

      await insertInitialTenantData(tx, params);
    });
  } finally {
    if (advisoryLockAcquired) {
      try {
        await connection.query(
          `SELECT RELEASE_LOCK(${SINGLE_TENANT_REGISTER_LOCK_SQL})`,
          [SINGLE_TENANT_REGISTER_LOCK],
        );
      } catch {
        // Tandai kegagalan agar koneksi dihancurkan (bukan dikembalikan ke pool dengan lock menggantung).
        releaseFailed = true;
      }
    }

    if (releaseFailed) {
      connection.destroy();
    } else {
      connection.release();
    }
  }
}

/**
 * Mendaftarkan usaha (tenant) baru beserta akun pemilik (`owner`), outlet utama,
 * satuan default, metode pembayaran default, dan jejak audit/analitik awal.
 * Hasilnya dikembalikan kepada pemanggil untuk pembuatan sesi login.
 *
 * @param input Payload registrasi yang sudah divalidasi Zod.
 * @param auditMeta Metadata IP dan User-Agent opsional untuk audit log.
 * @returns Ringkasan `user` dan `tenant` baru.
 * @throws {AppError} Bila registrasi ditutup pada mode 1 toko atau sedang diproses request lain.
 * @throws {ConflictError} Bila email sudah terdaftar (baik pre-check maupun error duplikat DB).
 */
export async function registerOwnerAndTenant(
  input: RegisterInput,
  auditMeta?: AuthAuditMeta,
): Promise<AuthResult> {
  const singleTenantMode = isSingleTenantMode();

  // Cek cepat di luar lock agar request saat mode 1 toko sudah terisi langsung ditolak.
  if (singleTenantMode && (await hasAnyTenant(db))) {
    throw new AppError(REGISTRATION_CLOSED_MESSAGE, 403, "REGISTRATION_CLOSED");
  }

  const normalizedEmail = input.email.trim().toLowerCase();

  // Pre-check email sebelum melakukan hashing bcrypt yang memakan CPU.
  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  if (existing.length > 0) {
    throw new ConflictError("Email sudah terdaftar");
  }

  const passwordHash = await hashPassword(input.password);
  const tenantId = uuidv7();
  const outletId = uuidv7();
  const ownerId = uuidv7();
  const params: InitialTenantInsertParams = {
    tenantId,
    outletId,
    ownerId,
    normalizedEmail,
    passwordHash,
    input,
    auditMeta,
  };

  try {
    if (singleTenantMode) {
      await runSingleTenantRegistrationTransaction(params);
    } else {
      await db.transaction(async (tx) => {
        await insertInitialTenantData(tx, params);
      });
    }
  } catch (error) {
    // Tangani balapan dua registrasi paralel dengan email sama yang memicu ER_DUP_ENTRY.
    if (isMysqlDuplicateEntryError(error)) {
      throw new ConflictError("Email sudah terdaftar");
    }
    throw error;
  }

  return {
    user: {
      id: ownerId,
      tenantId,
      name: input.ownerName,
      email: normalizedEmail,
      role: "owner",
    },
    tenant: {
      id: tenantId,
      name: input.businessName,
      businessType: input.businessType,
      timezone: input.timezone,
    },
  };
}

/**
 * Memverifikasi kredensial login pengguna dengan proteksi rate-limiting,
 * mitigasi timing attack, pengecekan status aktif akun, dan pencatatan audit log.
 * Setelah berhasil, pemanggil (route/action) bertugas membuat sesi autentikasi.
 *
 * @param input Email dan kata sandi dari form login.
 * @param ipAddress Alamat IP klien yang dipakai sebagai kunci rate limiter.
 * @param auditMeta Metadata IP/User-Agent opsional untuk audit log.
 * @returns Ringkasan `user` dan `tenant` untuk pembuatan sesi login.
 * @throws {RateLimitError} Bila kuota percobaan login habis (default fallback tunggu 900 detik).
 * @throws {AuthError} Bila email tidak terdaftar atau kata sandi tidak cocok.
 * @throws {ForbiddenError} Bila akun pengguna telah dinonaktifkan oleh pemilik usaha.
 */
export async function authenticateUser(
  input: LoginInput,
  ipAddress: string,
  auditMeta?: AuthAuditMeta,
): Promise<AuthResult> {
  const normalizedEmail = input.email.trim().toLowerCase();
  const auditIpAddress =
    auditMeta?.ipAddress !== undefined ? auditMeta.ipAddress : ipAddress;

  // Pesan slot percobaan login secara atomik sebelum menjalankan bcrypt
  // guna mencegah bypass lewat serangan burst paralel atau rotasi proxy.
  const rateLimit = await consumeLoginAttemptSlot(normalizedEmail, ipAddress);
  if (!rateLimit.allowed) {
    throw new RateLimitError(rateLimit.retryAfterSeconds ?? 900);
  }

  const rows = await db
    .select({
      userId: users.id,
      tenantId: users.tenantId,
      name: users.name,
      email: users.email,
      passwordHash: users.passwordHash,
      role: users.role,
      isActive: users.isActive,
      tenantName: tenants.name,
      businessType: tenants.businessType,
      timezone: tenants.timezone,
    })
    .from(users)
    .innerJoin(tenants, eq(users.tenantId, tenants.id))
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  const account = rows[0];
  if (!account) {
    // Tetap jalankan verifyPassword dengan hash dummy untuk menyamakan durasi respons.
    await verifyPassword(input.password, DUMMY_PASSWORD_HASH);
    throw new AuthError("Email atau kata sandi salah");
  }

  const passwordMatches = await verifyPassword(
    input.password,
    account.passwordHash,
  );
  if (!passwordMatches) {
    await recordAuthAuditLogSafe({
      tenantId: account.tenantId,
      actorId: account.userId,
      actorNameSnapshot: account.name,
      actorRole: account.role,
      ipAddress: auditIpAddress,
      userAgent: auditMeta?.userAgent,
      action: "auth.login_failed",
      entityType: "user",
      entityId: account.userId,
      afterValue: {
        reason: "invalid_password",
        email: account.email,
      },
    });
    throw new AuthError("Email atau kata sandi salah");
  }

  if (!account.isActive) {
    await recordAuthAuditLogSafe({
      tenantId: account.tenantId,
      actorId: account.userId,
      actorNameSnapshot: account.name,
      actorRole: account.role,
      ipAddress: auditIpAddress,
      userAgent: auditMeta?.userAgent,
      action: "auth.login_blocked",
      entityType: "user",
      entityId: account.userId,
      afterValue: {
        reason: "account_inactive",
        email: account.email,
      },
    });
    throw new ForbiddenError(
      "Akun Anda dinonaktifkan. Hubungi pemilik usaha.",
    );
  }

  // Bersihkan penghitung percobaan gagal setelah login berhasil.
  await resetLoginRateLimit(normalizedEmail, ipAddress);

  await recordAuthAuditLogSafe({
    tenantId: account.tenantId,
    actorId: account.userId,
    actorNameSnapshot: account.name,
    actorRole: account.role,
    ipAddress: auditIpAddress,
    userAgent: auditMeta?.userAgent,
    action: "auth.login_succeeded",
    entityType: "user",
    entityId: account.userId,
    afterValue: {
      email: account.email,
      role: account.role,
    },
  });

  return {
    user: {
      id: account.userId,
      tenantId: account.tenantId,
      name: account.name,
      email: account.email,
      role: account.role,
    },
    tenant: {
      id: account.tenantId,
      name: account.tenantName,
      businessType: account.businessType,
      timezone: account.timezone,
    },
  };
}

/**
 * Mengganti kata sandi milik pengguna yang sedang login setelah memverifikasi
 * kata sandi saat ini, mencabut seluruh sesi perangkat lain secara atomik, dan
 * mencatat jejak audit `user_password_changed` tanpa menyimpan kredensial.
 *
 * Strategi keamanan dan concurrency:
 * 1. Rate limit menggunakan kunci terpisah (`change_password:<userId>`) agar
 *    percobaan gagal di form ganti kata sandi tidak bertabrakan dengan bucket login.
 * 2. Hash bcrypt kata sandi baru dihitung DI LUAR transaksi database supaya
 *    row lock `FOR UPDATE` tidak tertahan oleh operasi CPU yang lambat.
 * 3. Sesi saat ini (`currentSessionId`) dipertahankan sementara sesi lain dicabut.
 *
 * @param ctx Konteks tenant dan identitas pengguna yang sedang login.
 * @param currentSessionId ID sesi (`jti`) aktif yang tidak boleh ikut dicabut.
 * @param input Payload kata sandi lama, baru, dan konfirmasi yang lolos validasi Zod.
 * @param clientIp Alamat IP klien terverifikasi untuk rate limiter dan log audit.
 * @returns Jumlah sesi perangkat lain yang berhasil dicabut.
 * @throws {RateLimitError} Bila kuota percobaan ganti kata sandi sedang terkunci (HTTP 429).
 * @throws {AuthError} Bila akun pengguna tidak ditemukan atau sudah dinonaktifkan (HTTP 401).
 * @throws {ValidationError} Bila kata sandi saat ini tidak sesuai (HTTP 400).
 */
export async function changeOwnPassword(
  ctx: TenantContext,
  currentSessionId: string,
  input: ChangePasswordInput,
  clientIp: string,
): Promise<{ revokedOtherSessions: number }> {
  // Gunakan namespace khusus agar penghitung percobaan gagal tidak bentrok dengan login.
  const rateLimitKey = `change_password:${ctx.userId}`;
  const slot = await consumeLoginAttemptSlot(rateLimitKey, clientIp);
  if (!slot.allowed) {
    throw new RateLimitError(
      slot.retryAfterSeconds ?? DEFAULT_RATE_LIMIT_RETRY_SECONDS,
      "Terlalu banyak percobaan ganti kata sandi gagal. Silakan coba lagi nanti.",
    );
  }

  const userRows = await db
    .select({
      id: users.id,
      tenantId: users.tenantId,
      name: users.name,
      role: users.role,
      isActive: users.isActive,
      passwordHash: users.passwordHash,
    })
    .from(users)
    .where(and(eq(users.id, ctx.userId), eq(users.tenantId, ctx.tenantId)))
    .limit(1);

  const user = userRows[0];
  if (!user || !user.isActive) {
    throw new AuthError("Sesi tidak valid. Silakan masuk kembali.");
  }

  const passwordMatches = await verifyPassword(
    input.currentPassword,
    user.passwordHash,
  );
  if (!passwordMatches) {
    // Biarkan hitungan rate limit tetap tercatat agar tebakan kata sandi dibatasi.
    throw new ValidationError("Kata sandi saat ini tidak sesuai.", {
      currentPassword: ["Kata sandi saat ini tidak sesuai."],
    });
  }

  await resetLoginRateLimit(rateLimitKey, clientIp);

  // Hitung hash bcrypt di luar transaksi agar kunci baris database tidak tertahan lama.
  const nextHash = await hashPassword(input.newPassword);

  const revokedOtherSessions = await db.transaction(async (tx) => {
    // Kunci baris pengguna serta cek ulang status aktif untuk mencegah race condition.
    const lockedRows = await tx
      .select({
        id: users.id,
        name: users.name,
        role: users.role,
        isActive: users.isActive,
      })
      .from(users)
      .where(and(eq(users.id, ctx.userId), eq(users.tenantId, ctx.tenantId)))
      .for("update")
      .limit(1);

    const lockedUser = lockedRows[0];
    if (!lockedUser || !lockedUser.isActive) {
      throw new AuthError("Sesi tidak valid. Silakan masuk kembali.");
    }

    await tx
      .update(users)
      .set({ passwordHash: nextHash })
      .where(and(eq(users.id, ctx.userId), eq(users.tenantId, ctx.tenantId)));

    const revokedCount = await revokeUserSessions(
      tx,
      ctx.tenantId,
      ctx.userId,
      { exceptSessionId: currentSessionId },
    );

    // Password maupun hash tidak pernah ditulis ke snapshot audit log.
    await recordAuditLog(tx, {
      tenantId: ctx.tenantId,
      actorId: ctx.userId,
      actorNameSnapshot: lockedUser.name,
      actorRole: lockedUser.role,
      ipAddress: clientIp,
      userAgent: ctx.auditMeta?.userAgent,
      action: "user_password_changed",
      entityType: "user",
      entityId: ctx.userId,
      afterValue: { revokedOtherSessions: revokedCount },
    });

    return revokedCount;
  });

  return { revokedOtherSessions };
}