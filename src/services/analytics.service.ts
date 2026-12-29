/**
 * @file analytics.service.ts
 * Layanan pencatatan event analitik produk secara *append-only* (hanya tambah,
 * tidak pernah diubah atau dihapus) dan bebas PII (tanpa data pribadi sensitif
 * seperti email, kata sandi, atau nomor telepon).
 *
 * Layanan ini dapat dipanggil menggunakan koneksi `db` langsung maupun executor
 * transaksi (`tx`), sehingga event seperti `onboarding_completed` atau
 * `sale_completed` hanya tersimpan jika transaksi utamanya berhasil di-commit.
 */
import { v7 as uuidv7 } from "uuid";
import type { Database } from "@/db";
import { analyticsEvents } from "@/db/schema.mysql";
import type { AuditInsertExecutor } from "./audit.service";

/**
 * Daftar baku nama event analitik produk yang diizinkan.
 * Menggunakan `as const` agar TypeScript menurunkan tipe literal yang ketat
 * sekaligus tetap bisa dipakai saat runtime (mis. validasi).
 */
export const ANALYTICS_EVENT_NAMES = [
  "signup_completed",
  "onboarding_completed",
  "item_created",
  "sale_completed",
  "sale_failed",
  "report_viewed",
  "shift_closed",
  "first_transaction_by_new_cashier",
] as const;

/**
 * Tipe union dari seluruh nama event yang terdaftar pada `ANALYTICS_EVENT_NAMES`.
 */
export type AnalyticsEventName = (typeof ANALYTICS_EVENT_NAMES)[number];

/**
 * Data masukan untuk mencatat satu baris event analitik.
 */
export interface RecordAnalyticsEventInput {
  /** ID tenant pemilik aktivitas yang dicatat. */
  tenantId: string;
  /** Nama event baku dari daftar `ANALYTICS_EVENT_NAMES`. */
  eventName: AnalyticsEventName;
  /** Metadata tambahan opsional (wajib non-PII, mis. durasi atau jumlah item). */
  properties?: Record<string, unknown>;
}

/**
 * Mencatat event analitik produk (append-only, non-PII) di dalam transaksi
 * maupun koneksi langsung.
 *
 * @param exec Koneksi `db` utama atau executor transaksi `tx` yang memiliki method `insert`.
 * @param input Payload event analitik beserta `tenantId` dan properti opsional.
 * @returns ID event baru berformat UUIDv7 (terurut berdasarkan waktu pembuatan).
 */
export async function recordAnalyticsEvent(
  exec: AuditInsertExecutor | Database,
  input: RecordAnalyticsEventInput,
): Promise<string> {
  // UUIDv7 dipilih agar primary key terurut kronologis dan ramah indeks B-Tree MySQL.
  const eventId = uuidv7();

  await exec.insert(analyticsEvents).values({
    id: eventId,
    tenantId: input.tenantId,
    eventName: input.eventName,
    properties: input.properties ?? null,
  });

  return eventId;
}