import { and, asc, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import {
  StockManagement,
  type SerializedStockItem,
  type SerializedStockLedgerEntry,
  type StockOutletOption,
} from "@/components/dashboard/stock-management";
import { db } from "@/db";
import { outlets, userOutlets } from "@/db/schema.mysql";
import { AuthError, canAccess, requireAuth } from "@/lib/auth/rbac";
import { listStockOverview } from "@/services/stock.service";
import { toTenantContext } from "@/services/tenant-context";
import { getTenantSettings } from "@/services/tenant.service";

export const dynamic = "force-dynamic";

async function resolveAuthenticatedSession() {
  try {
    return await requireAuth();
  } catch (error) {
    if (error instanceof AuthError) {
      return null;
    }
    throw error;
  }
}

export default async function StockPage({
  searchParams,
}: {
  searchParams: Promise<{ outletId?: string }>;
}) {
  const session = await resolveAuthenticatedSession();
  if (!session) {
    redirect("/login");
  }

  if (!canAccess(session.role, "stock:manage")) {
    return (
      <ForbiddenView
        title="Akses Ditolak (403)"
        description="Anda tidak memiliki izin untuk mengakses halaman manajemen stok."
      />
    );
  }

  const ctx = toTenantContext(session);
  const [resolvedParams, userOutletRows, tenantSettings] = await Promise.all([
    searchParams,
    db
      .select({
        id: outlets.id,
        name: outlets.name,
      })
      .from(userOutlets)
      .innerJoin(
        outlets,
        and(
          eq(outlets.id, userOutlets.outletId),
          eq(outlets.tenantId, userOutlets.tenantId),
        ),
      )
      .where(
        and(
          eq(userOutlets.tenantId, ctx.tenantId),
          eq(userOutlets.userId, ctx.userId),
          eq(outlets.isActive, true),
        ),
      )
      .orderBy(asc(outlets.createdAt)),
    getTenantSettings(ctx),
  ]);

  const outletOptions: StockOutletOption[] = userOutletRows;
  const requestedOutletId =
    typeof resolvedParams.outletId === "string"
      ? resolvedParams.outletId
      : undefined;
  const initialOutletId =
    outletOptions.find((outlet) => outlet.id === requestedOutletId)?.id ??
    outletOptions[0]?.id ??
    "";

  let serializedItems: SerializedStockItem[] = [];
  let serializedLedger: SerializedStockLedgerEntry[] = [];

  if (initialOutletId) {
    const overview = await listStockOverview(ctx, {
      outletId: initialOutletId,
    });

    serializedItems = overview.items.map((item) => ({
      ...item,
      updatedAt: item.updatedAt ? item.updatedAt.toISOString() : null,
    }));

    serializedLedger = overview.ledger.map((entry) => ({
      ...entry,
      createdAt: entry.createdAt.toISOString(),
    }));
  }

  return (
    <div className="mx-auto max-w-6xl">
      <StockManagement
        outlets={outletOptions}
        initialOutletId={initialOutletId}
        initialItems={serializedItems}
        initialLedger={serializedLedger}
        moduleStock={tenantSettings.moduleStock}
        timezone={tenantSettings.timezone}
      />
    </div>
  );
}