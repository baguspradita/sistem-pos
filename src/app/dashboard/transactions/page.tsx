import { redirect } from "next/navigation";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import { TransactionsManagement } from "@/components/dashboard/transactions-management";
import type {
  SerializedSaleListItem,
  TransactionOutletOption,
} from "@/components/dashboard/transactions-types";
import type { PosTenantInfo } from "@/components/pos/pos-types";
import { AuthError, canAccess, requireAuth } from "@/lib/auth/rbac";
import { listUserOutlets } from "@/services/outlet-context";
import { listSales } from "@/services/sale.service";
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

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<{ outletId?: string }>;
}) {
  const session = await resolveAuthenticatedSession();
  if (!session) {
    redirect("/login");
  }

  if (!canAccess(session.role, "sales:read")) {
    return (
      <ForbiddenView
        title="Akses Ditolak (403)"
        description="Role ini tidak memiliki izin untuk melihat riwayat transaksi."
      />
    );
  }

  const ctx = toTenantContext(session);
  const [resolvedParams, userOutletsList, tenantSettings] = await Promise.all([
    searchParams,
    listUserOutlets(ctx),
    getTenantSettings(ctx),
  ]);

  const outletOptions: TransactionOutletOption[] = userOutletsList.map(
    (outlet) => ({
      id: outlet.id,
      name: outlet.name,
    }),
  );

  const requestedOutletId =
    typeof resolvedParams.outletId === "string"
      ? resolvedParams.outletId
      : undefined;
  const initialOutletId =
    outletOptions.find((outlet) => outlet.id === requestedOutletId)?.id ??
    outletOptions[0]?.id ??
    "";

  let serializedSales: SerializedSaleListItem[] = [];
  if (initialOutletId) {
    const salesResult = await listSales(ctx, { outletId: initialOutletId });
    serializedSales = salesResult.sales.map((sale) => ({
      ...sale,
      voidedAt: sale.voidedAt ? sale.voidedAt.toISOString() : null,
      soldAt: sale.soldAt.toISOString(),
      createdAt: sale.createdAt.toISOString(),
    }));
  }

  const tenantInfo: PosTenantInfo = {
    id: tenantSettings.id,
    name: tenantSettings.name,
    address: tenantSettings.address,
    phone: tenantSettings.phone,
    logoUrl: tenantSettings.logoUrl,
    qrisImageUrl: tenantSettings.qrisImageUrl,
    timezone: tenantSettings.timezone,
    receiptWidth: tenantSettings.receiptWidth,
    receiptHeader: tenantSettings.receiptHeader,
    receiptFooter: tenantSettings.receiptFooter,
    moduleStock: tenantSettings.moduleStock,
    moduleShift: tenantSettings.moduleShift,
  };

  return (
    <div className="mx-auto max-w-6xl">
      <TransactionsManagement
        outlets={outletOptions}
        initialOutletId={initialOutletId}
        initialSales={serializedSales}
        tenant={tenantInfo}
        canVoid={canAccess(session.role, "sales:void")}
      />
    </div>
  );
}