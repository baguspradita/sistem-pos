export type AuditActionBadgeVariant =
  | "default"
  | "success"
  | "warning"
  | "danger"
  | "info";

export interface AuditFieldChange {
  field: string;
  before: string;
  after: string;
}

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
};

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
};

export function getAuditActionLabel(action: string): string {
  if (Object.hasOwn(AUDIT_ACTION_LABELS, action)) {
    return AUDIT_ACTION_LABELS[action];
  }
  return action;
}

export function getAuditEntityLabel(entityType: string): string {
  if (Object.hasOwn(AUDIT_ENTITY_LABELS, entityType)) {
    return AUDIT_ENTITY_LABELS[entityType];
  }
  return entityType;
}

export function getAuditActionBadgeVariant(
  action: string,
): AuditActionBadgeVariant {
  if (Object.hasOwn(AUDIT_ACTION_BADGE_VARIANTS, action)) {
    return AUDIT_ACTION_BADGE_VARIANTS[action];
  }
  return "default";
}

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
    const keys = Object.keys(value).sort((left, right) =>
      left.localeCompare(right),
    );
    const record = value as Record<string, unknown>;
    const entries = keys.map(
      (key) => `${JSON.stringify(key)}:${stableSerialize(record[key], seen)}`,
    );
    return `{${entries.join(",")}}`;
  } finally {
    seen.delete(value);
  }
}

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
