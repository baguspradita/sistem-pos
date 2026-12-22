import { v7 as uuidv7 } from "uuid";
import type { Database } from "@/db";
import { analyticsEvents } from "@/db/schema.mysql";
import type { AuditInsertExecutor } from "./audit.service";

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

export type AnalyticsEventName = (typeof ANALYTICS_EVENT_NAMES)[number];

export interface RecordAnalyticsEventInput {
  tenantId: string;
  eventName: AnalyticsEventName;
  properties?: Record<string, unknown>;
}

/**
 * Mencatat event analitik produk (append-only, non-PII) di dalam transaksi
 * maupun koneksi langsung.
 */
export async function recordAnalyticsEvent(
  exec: AuditInsertExecutor | Database,
  input: RecordAnalyticsEventInput,
): Promise<string> {
  const eventId = uuidv7();

  await exec.insert(analyticsEvents).values({
    id: eventId,
    tenantId: input.tenantId,
    eventName: input.eventName,
    properties: input.properties ?? null,
  });

  return eventId;
}