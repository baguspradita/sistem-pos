export const TENANT_PLANS = ["single", "multi_outlet"] as const;

export type TenantPlan = (typeof TENANT_PLANS)[number];

export const TENANT_PLAN_LABELS: Record<TenantPlan, string> = {
  single: "Paket Satuan (1 Toko)",
  multi_outlet: "Paket Multi-Cabang",
};

export function isSingleTenantMode(): boolean {
  return process.env.SINGLE_TENANT_MODE?.trim().toLowerCase() === "true";
}
