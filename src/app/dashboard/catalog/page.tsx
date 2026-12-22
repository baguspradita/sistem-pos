import { redirect } from "next/navigation";
import { CatalogManagement } from "@/components/dashboard/catalog-management";
import type {
  SerializedCategory,
  SerializedItemSummary,
  SerializedUnit,
} from "@/components/dashboard/catalog-types";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import { AuthError, canAccess, requireAuth } from "@/lib/auth/rbac";
import {
  listCategories,
  listItems,
  listUnits,
} from "@/services/catalog.service";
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

export default async function CatalogPage() {
  const session = await resolveAuthenticatedSession();
  if (!session) {
    redirect("/login");
  }

  if (!canAccess(session.role, "items:view")) {
    return (
      <ForbiddenView
        title="Akses Ditolak (403)"
        description="Anda tidak memiliki izin untuk mengakses halaman katalog."
      />
    );
  }

  const ctx = toTenantContext(session);
  const [itemsList, categoriesList, unitsList, tenantSettings] =
    await Promise.all([
      listItems(ctx),
      listCategories(ctx),
      listUnits(ctx),
      getTenantSettings(ctx),
    ]);

  const serializedItems: SerializedItemSummary[] = itemsList.map((item) => ({
    ...item,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  }));

  const serializedCategories: SerializedCategory[] = categoriesList.map(
    (category) => ({
      ...category,
      createdAt: category.createdAt.toISOString(),
    }),
  );

  const serializedUnits: SerializedUnit[] = unitsList.map((unit) => ({
    ...unit,
    createdAt: unit.createdAt.toISOString(),
  }));

  const canEdit = session.role === "owner" || session.role === "manager";

  return (
    <div className="mx-auto max-w-6xl">
      <CatalogManagement
        initialItems={serializedItems}
        initialCategories={serializedCategories}
        initialUnits={serializedUnits}
        moduleStock={tenantSettings.moduleStock}
        timezone={tenantSettings.timezone}
        canEdit={canEdit}
      />
    </div>
  );
}
