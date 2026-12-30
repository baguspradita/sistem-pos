/**
 * @file audit-labels.ts
 * Label Bahasa Indonesia, varian badge, dan utilitas perbandingan perubahan log audit.
 *
 * File ini menerjemahkan kode teknis dari tabel `audit_logs` (misalnya `sale.voided`
 * atau `stock_level`) menjadi teks yang mudah dibaca pemilik usaha, serta menghitung
 * daftar field yang berubah antara kondisi `before` dan `after`.
 */

/** Varian warna badge status yang dipakai saat menampilkan aksi audit di UI. */
export type AuditActionBadgeVariant =
  | "default"
  | "success"
  | "warning"
  | "danger"
  | "info";

/** Satu baris perbedaan nilai field sebelum dan sesudah perubahan data. */
export interface AuditFieldChange {
  field: string;
  before: string;
  after: string;
}

/**
 * Penanda IP saat tidak ada reverse proxy tepercaya (`TRUSTED_PROXY_COUNT=0`)
 * atau header IP tidak valid, sehingga klien tidak bisa memalsukan IP lewat header.
 */
export const UNVERIFIED_DIRECT_IP = "unverified-direct";

/** Label ramah pengguna untuk nilai `UNVERIFIED_DIRECT_IP` pada UI dan ekspor audit. */
export const UNVERIFIED_DIRECT_IP_LABEL = "Koneksi langsung";

/**
 * Memformat alamat IP audit menjadi teks siap tampil di UI maupun ekspor.
 *
 * @param ipAddress Nilai mentah `ip_address` dari tabel `audit_logs`.
 * @returns `"-"` bila kosong, `UNVERIFIED_DIRECT_IP_LABEL` untuk koneksi langsung
 * tanpa proxy tepercaya, atau string IP yang sudah di-trim.
 */
export function formatAuditIpLabel(
  ipAddress: string | null | undefined,
): string {
  const trimmed = ipAddress?.trim() ?? "";
  if (trimmed.length === 0) {
    return "-";
  }
  if (trimmed === UNVERIFIED_DIRECT_IP) {
    return UNVERIFIED_DIRECT_IP_LABEL;
  }
  return trimmed;
}

/** Pemetaan kode aksi audit ke label Bahasa Indonesia yang ramah pengguna. */
export const AUDIT_ACTION_LABELS: Record<string, string> = {
  "auth.registered": "Registrasi Usaha",
  "auth.login_succeeded": "Login Berhasil",
  "auth.login_failed": "Login Gagal (Password Salah)",
  "auth.login_blocked": "Login Ditolak (Akun Nonaktif)",
  "auth.logout": "Logout",
  "sale.created": "Transaksi Penjualan",
  "sale.voided": "Pembatalan Transaksi (Void)",
  "shift.opened": "Buka Shift Kasir",
  "shift.closed": "Tutup Shift Kasir",
  "stock.adjusted": "Penyesuaian Stok",
  "outlet.created": "Tambah Outlet",
  "payment_method.created": "Tambah Metode Bayar",
  "payment_method.updated": "Ubah Metode Bayar",
  unit_created: "Tambah Satuan",
  unit_updated: "Ubah Satuan",
  category_created: "Tambah Kategori",
  category_updated: "Ubah Kategori",
  item_created: "Tambah Menu / Produk",
  item_updated: "Ubah Menu / Produk",
  item_price_changed: "Ubah Harga Menu",
  item_deactivated: "Nonaktifkan Menu",
  items_imported: "Impor Katalog CSV",
  settings_updated: "Ubah Pengaturan Usaha",
  user_created: "Tambah Akun Staf",
  user_updated: "Ubah Akun Staf",
  user_password_changed: "Ganti Kata Sandi",
  user_password_reset: "Reset Kata Sandi Kasir",
};

/** Pemetaan nama entitas database ke label Bahasa Indonesia di tabel log audit. */
export const AUDIT_ENTITY_LABELS: Record<string, string> = {
  user: "Pengguna / Staf",
  sale: "Transaksi Penjualan",
  shift: "Shift Kasir",
  stock_level: "Stok Produk",
  outlet: "Outlet",
  payment_method: "Metode Bayar",
  unit: "Satuan",
  category: "Kategori",
  item: "Menu / Produk",
  tenant: "Pengaturan Usaha",
};

// Pengelompokan warna badge berdasarkan dampak aksi (risiko tinggi, berhasil, perubahan penting, atau info).
const AUDIT_ACTION_BADGE_VARIANTS: Record<string, AuditActionBadgeVariant> = {
  "sale.voided": "danger",
  "auth.login_failed": "danger",
  "auth.login_blocked": "danger",
  item_deactivated: "danger",
  "sale.created": "success",
  "shift.opened": "success",
  "auth.login_succeeded": "success",
  "auth.registered": "success",
  item_price_changed: "warning",
  "stock.adjusted": "warning",
  "auth.logout": "info",
  "shift.closed": "info",
  user_password_changed: "info",
  user_password_reset: "warning",
};

/**
 * Mengambil label Bahasa Indonesia untuk kode aksi audit.
 * Menggunakan `Object.hasOwn` agar nama properti bawaan objek (misalnya `toString`)
 * tidak salah terbaca sebagai label valid.
 *
 * @param action Kode aksi audit dari database.
 * @returns Label terjemahan, atau kode asli bila belum terdaftar.
 */
export function getAuditActionLabel(action: string): string {
  if (Object.hasOwn(AUDIT_ACTION_LABELS, action)) {
    return AUDIT_ACTION_LABELS[action];
  }
  return action;
}

/**
 * Mengambil label Bahasa Indonesia untuk jenis entitas audit.
 *
 * @param entityType Kode entitas (misalnya `item`, `sale`, `tenant`).
 * @returns Label entitas yang mudah dibaca, atau nilai asli bila belum terdaftar.
 */
export function getAuditEntityLabel(entityType: string): string {
  if (Object.hasOwn(AUDIT_ENTITY_LABELS, entityType)) {
    return AUDIT_ENTITY_LABELS[entityType];
  }
  return entityType;
}

/**
 * Menentukan varian warna badge yang sesuai untuk suatu aksi audit.
 *
 * @param action Kode aksi audit.
 * @returns Nama varian badge; default ke `"default"` jika aksi tidak dipetakan khusus.
 */
export function getAuditActionBadgeVariant(
  action: string,
): AuditActionBadgeVariant {
  if (Object.hasOwn(AUDIT_ACTION_BADGE_VARIANTS, action)) {
    return AUDIT_ACTION_BADGE_VARIANTS[action];
  }
  return "default";
}

/**
 * Mengubah nilai apa pun menjadi string JSON deterministik dengan urutan kunci objek yang diurutkan.
 * `WeakSet` melacak objek yang sedang dikunjungi untuk mencegah rekursi tak hingga pada referensi siklik.
 *
 * @param value Nilai sembarang yang akan diserialisasi.
 * @param seen Kumpulan objek aktif pada jalur rekursi saat ini.
 * @returns Representasi string stabil untuk perbandingan kesetaraan mendalam.
 */
function stableSerialize(value: unknown, seen: WeakSet<object>): string {
  if (value === null) {
    return "null";
  }
  if (value === undefined) {
    return "undefined";
  }
  if (typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (seen.has(value)) {
    return '"[CIRCULAR]"';
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((entry) => stableSerialize(entry, seen)).join(",")}]`;
    }
    // Urutkan nama kunci agar dua objek dengan properti sama tetap setara meski urutan kuncinya berbeda.
    const keys = Object.keys(value).sort((left, right) =>
      left.localeCompare(right),
    );
    const record = value as Record<string, unknown>;
    const entries = keys.map(
      (key) => `${JSON.stringify(key)}:${stableSerialize(record[key], seen)}`,
    );
    return `{${entries.join(",")}}`;
  } finally {
    // Hapus dari `seen` setelah selesai agar objek bersama (bukan siklik) tetap diserialisasi penuh.
    seen.delete(value);
  }
}

/**
 * Membandingkan dua nilai audit secara mendalam untuk menghindari false-positive perubahan.
 *
 * @param left Nilai sebelum perubahan.
 * @param right Nilai sesudah perubahan.
 * @returns `true` jika keduanya identik secara nilai maupun struktur.
 */
function areAuditValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (
    typeof left !== "object" ||
    left === null ||
    typeof right !== "object" ||
    right === null
  ) {
    return false;
  }
  try {
    return (
      stableSerialize(left, new WeakSet<object>()) ===
      stableSerialize(right, new WeakSet<object>())
    );
  } catch {
    return false;
  }
}

/**
 * Memformat satu nilai field audit agar ringkas dan jelas saat ditampilkan di UI.
 *
 * @param value Nilai mentah field dari snapshot `before` atau `after`.
 * @returns String tampilan (`"-"`, `"Ya"`, `"Tidak"`, `"(kosong)"`, atau hasil JSON).
 */
function formatAuditFieldValue(value: unknown): string {
  if (value === null || value === undefined) {
    return "-";
  }
  if (typeof value === "boolean") {
    return value ? "Ya" : "Tidak";
  }
  if (typeof value === "string") {
    return value.length === 0 ? "(kosong)" : value;
  }
  if (typeof value === "number" || typeof value === "bigint") {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * Menghitung daftar field yang benar-benar berubah antara snapshot `beforeValue` dan `afterValue`.
 * Pasangan `null` dengan `undefined` dianggap sama-sama kosong sehingga tidak memenuhi layar audit.
 *
 * @param beforeValue Objek data sebelum aksi dijalankan.
 * @param afterValue Objek data sesudah aksi dijalankan.
 * @returns Array perbedaan field siap dirender pada tabel detail log audit.
 */
export function computeAuditFieldChanges(
  beforeValue: Record<string, unknown> | null | undefined,
  afterValue: Record<string, unknown> | null | undefined,
): AuditFieldChange[] {
  const beforeRecord = beforeValue ?? {};
  const afterRecord = afterValue ?? {};

  const allKeys = new Set<string>([
    ...Object.keys(beforeRecord),
    ...Object.keys(afterRecord),
  ]);

  const changes: AuditFieldChange[] = [];
  for (const field of allKeys) {
    const beforeRaw = Object.hasOwn(beforeRecord, field)
      ? beforeRecord[field]
      : undefined;
    const afterRaw = Object.hasOwn(afterRecord, field)
      ? afterRecord[field]
      : undefined;

    // Abaikan perbedaan teknis antara `null` dan properti yang tidak ada (`undefined`).
    if (beforeRaw == null && afterRaw == null) {
      continue;
    }
    if (areAuditValuesEqual(beforeRaw, afterRaw)) {
      continue;
    }

    changes.push({
      field,
      before: formatAuditFieldValue(beforeRaw),
      after: formatAuditFieldValue(afterRaw),
    });
  }

  return changes;
}
