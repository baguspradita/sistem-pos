/**
 * @file errors.ts
 * Kumpulan kelas error terstruktur untuk autentikasi, otorisasi, dan operasi API.
 *
 * Setiap subclass mewarisi `AppError` dengan `statusCode` HTTP dan `code` mesin
 * yang baku sehingga helper `handleApiError` di `@/lib/http/api-response` dapat
 * mengubahnya menjadi respons JSON yang konsisten bagi klien maupun UI.
 */

/**
 * Kelas dasar semua error domain yang aman ditampilkan ke pengguna.
 * Berbeda dari `Error` biasa, kelas ini membawa kode status HTTP, kode error
 * singkat (misalnya `FORBIDDEN`), serta detail validasi per field opsional.
 */
export class AppError extends Error {
  /** Kode status HTTP yang akan dikirim pada respons API (misalnya 400, 401, 404). */
  public readonly statusCode: number;
  /** Kode error stabil berbentuk string agar mudah ditangani oleh frontend atau test. */
  public readonly code: string;
  /** Peta pesan error per nama field, biasanya diisi saat validasi input gagal. */
  public readonly details?: Record<string, string[]>;

  /**
   * @param message Pesan error ramah pengguna dalam Bahasa Indonesia.
   * @param statusCode Kode status HTTP respons.
   * @param code Kode error mesin dalam huruf besar snake_case.
   * @param details Daftar pesan kesalahan tambahan per field (opsional).
   */
  constructor(
    message: string,
    statusCode: number,
    code: string,
    details?: Record<string, string[]>,
  ) {
    super(message);
    // Gunakan `new.target.name` agar nama error di stack trace mengikuti nama subclass sebenarnya.
    this.name = new.target.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

/**
 * Error HTTP `401 UNAUTHORIZED` saat pengguna belum login atau sesinya tidak valid.
 */
export class AuthError extends AppError {
  /**
   * @param message Pesan error autentikasi kustom (opsional).
   */
  constructor(
    message = "Autentikasi diperlukan. Silakan masuk terlebih dahulu.",
  ) {
    super(message, 401, "UNAUTHORIZED");
  }
}

/**
 * Error HTTP `403 FORBIDDEN` saat pengguna sudah login tetapi tidak punya hak akses.
 */
export class ForbiddenError extends AppError {
  /**
   * @param message Pesan error otorisasi kustom (opsional).
   */
  constructor(
    message = "Anda tidak memiliki izin untuk mengakses fitur ini.",
  ) {
    super(message, 403, "FORBIDDEN");
  }
}

/**
 * Error HTTP `404 NOT_FOUND` saat data yang diminta tidak ditemukan atau di luar cakupan tenant.
 */
export class NotFoundError extends AppError {
  /**
   * @param message Pesan error data tidak ditemukan kustom (opsional).
   */
  constructor(message = "Data tidak ditemukan.") {
    super(message, 404, "NOT_FOUND");
  }
}

/**
 * Error HTTP `409 CONFLICT` saat operasi bertabrakan dengan data unik atau status terkini.
 */
export class ConflictError extends AppError {
  /**
   * @param message Pesan error konflik data kustom (opsional).
   */
  constructor(message = "Data sudah terdaftar.") {
    super(message, 409, "CONFLICT");
  }
}

/**
 * Error HTTP `400 VALIDATION_ERROR` saat payload, query param, atau aturan bisnis input tidak valid.
 */
export class ValidationError extends AppError {
  /**
   * @param message Ringkasan pesan kesalahan validasi.
   * @param details Peta nama field ke daftar pesan kesalahan terkait (opsional).
   */
  constructor(
    message = "Data yang dikirim tidak valid.",
    details?: Record<string, string[]>,
  ) {
    super(message, 400, "VALIDATION_ERROR", details);
  }
}

/**
 * Error HTTP `429 RATE_LIMITED` saat percobaan request melewati batas frekuensi yang diizinkan.
 * Menyimpan `retryAfterSeconds` agar API dapat mengisi header `Retry-After`.
 */
export class RateLimitError extends AppError {
  /** Waktu tunggu dalam detik sebelum klien boleh mencoba kembali. */
  public readonly retryAfterSeconds: number;

  /**
   * @param retryAfterSeconds Durasi jeda minimum (dalam detik) untuk mencoba ulang.
   * @param message Pesan error rate limit kustom (opsional).
   */
  constructor(
    retryAfterSeconds: number,
    message = "Terlalu banyak percobaan masuk gagal. Silakan coba lagi nanti.",
  ) {
    super(message, 429, "RATE_LIMITED");
    this.retryAfterSeconds = retryAfterSeconds;
  }
}