import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import type {
  PosCatalogItem,
  PosCategoryOption,
  PosOutletOption,
  PosPaymentMethod,
  PosTenantInfo,
  SerializedShift,
} from "@/components/pos/pos-types";
import { PosWorkspace } from "@/components/pos/pos-workspace";
import { AuthError, canAccess, requireAuth } from "@/lib/auth/rbac";
import { APP_NAME } from "@/lib/constants/brand";
import { quantityToMillis } from "@/lib/money";
import { listCategories, listItems } from "@/services/catalog.service";
import { listUserOutlets, resolveOutlet } from "@/services/outlet-context";
import { listPaymentMethods } from "@/services/payment-method.service";
import { getCurrentShift } from "@/services/shift.service";
import { listStockOverview } from "@/services/stock.service";
import { toTenantContext } from "@/services/tenant-context";
import { getTenantSettings } from "@/services/tenant.service";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: `Kasir | ${APP_NAME}`,
};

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

export default async function PosPage({
  searchParams,
}: {
  searchParams: Promise<{ outletId?: string }>;
}) {
  const session = await resolveAuthenticatedSession();
  if (!session) {
    redirect("/login");
  }

  if (!canAccess(session.role, "pos:operate")) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-4">
        <ForbiddenView
          title="Akses Ditolak (403)"
          description="Role ini tidak memiliki izin untuk membuka layar kasir."
        />
      </div>
    );
  }

  const ctx = toTenantContext(session);
  const [resolvedParams, userOutletsList, tenantSettings] = await Promise.all([
    searchParams,
    listUserOutlets(ctx),
    getTenantSettings(ctx),
  ]);

  if (userOutletsList.length === 0) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-4">
        <ForbiddenView
          title="Outlet Belum Tersedia"
          description="Akun belum terdaftar di outlet aktif mana pun. Hubungi Pemilik usaha."
        />
      </div>
    );
  }

  const requestedOutletId =
    typeof resolvedParams.outletId === "string"
      ? resolvedParams.outletId
      : undefined;
  const candidateOutletId =
    userOutletsList.find((outlet) => outlet.id === requestedOutletId)?.id ??
    userOutletsList[0].id;
  const initialOutletId = await resolveOutlet(ctx, candidateOutletId);

  const [itemsList, categoriesList, activePaymentMethods, shiftResult, stockOverview] =
    await Promise.all([
      listItems(ctx),
      listCategories(ctx),
      listPaymentMethods(ctx, { includeInactive: false }),
      getCurrentShift(ctx, initialOutletId),
      listStockOverview(ctx, { outletId: initialOutletId }),
    ]);

  const stockByItemId = new Map<string, string>();
  for (const stockItem of stockOverview.items) {
    stockByItemId.set(stockItem.itemId, stockItem.quantity);
  }

  const serializedOutlets: PosOutletOption[] = userOutletsList.map((outlet) => ({
    id: outlet.id,
    name: outlet.name,
  }));

  const serializedItems: PosCatalogItem[] = itemsList.map((item) => {
    let outletStockMillis: number | null = null;
    if (item.trackStock) {
      const rawQty = stockByItemId.get(item.id);
      if (rawQty) {
        try {
          outletStockMillis = quantityToMillis(rawQty);
        } catch {
          outletStockMillis = 0;
        }
      } else {
        outletStockMillis = 0;
      }
    }

    return {
      id: item.id,
      categoryId: item.categoryId,
      categoryName: item.categoryName,
      unitName: item.unitName,
      unitSymbol: item.unitSymbol,
      unitAllowDecimal: item.unitAllowDecimal,
      type: item.type,
      name: item.name,
      sku: item.sku,
      barcode: item.barcode,
      imageUrl: item.imageUrl ?? null,
      price: item.price,
      trackStock: item.trackStock,
      isFavorite: item.isFavorite,
      outletStockMillis,
    };
  });

  const serializedCategories: PosCategoryOption[] = categoriesList.map(
    (category) => ({
      id: category.id,
      name: category.name,
      sortOrder: category.sortOrder,
    }),
  );

  const serializedPaymentMethods: PosPaymentMethod[] = activePaymentMethods.map(
    (method) => ({
      id: method.id,
      name: method.name,
      type: method.type,
      requiresReference: method.requiresReference,
      sortOrder: method.sortOrder,
    }),
  );

  const serializedShift: SerializedShift | null = shiftResult.shift
    ? {
        id: shiftResult.shift.id,
        outletId: shiftResult.shift.outletId,
        cashierId: shiftResult.shift.cashierId,
        status: shiftResult.shift.status,
        openingCash: shiftResult.shift.openingCash,
        cashSales: shiftResult.shift.cashSales,
        expectedCash: shiftResult.shift.expectedCash,
        actualCash: shiftResult.shift.actualCash,
        cashDifference: shiftResult.shift.cashDifference,
        closingNote: shiftResult.shift.closingNote,
        openedAt: shiftResult.shift.openedAt.toISOString(),
        closedAt: shiftResult.shift.closedAt
          ? shiftResult.shift.closedAt.toISOString()
          : null,
      }
    : null;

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
    <PosWorkspace
      userName={session.name}
      userEmail={session.email}
      userRole={session.role}
      tenant={tenantInfo}
      outlets={serializedOutlets}
      initialOutletId={initialOutletId}
      initialItems={serializedItems}
      initialCategories={serializedCategories}
      paymentMethods={serializedPaymentMethods}
      initialShift={serializedShift}
    />
  );
}