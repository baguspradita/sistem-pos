import { redirect } from "next/navigation";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import {
  PaymentMethodsManagement,
  type SerializedPaymentMethod,
} from "@/components/dashboard/payment-methods-management";
import {
  TenantSettingsForm,
  type SerializedTenantSettings,
} from "@/components/dashboard/tenant-settings-form";
import { getSession } from "@/lib/auth/session";
import { listPaymentMethods } from "@/services/payment-method.service";
import { toTenantContext } from "@/services/tenant-context";
import { getTenantSettings } from "@/services/tenant.service";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const session = await getSession();
  if (!session) {
    redirect("/login");
  }

  if (session.role !== "owner") {
    return (
      <ForbiddenView
        title="Akses Ditolak (403)"
        description="Pengaturan profil usaha, format struk, dan modul hanya dapat diubah oleh Pemilik usaha."
      />
    );
  }

  const ctx = toTenantContext(session);
  const [settings, paymentMethods] = await Promise.all([
    getTenantSettings(ctx),
    listPaymentMethods(ctx, { includeInactive: true }),
  ]);

  const serializedSettings: SerializedTenantSettings = {
    id: settings.id,
    name: settings.name,
    businessType: settings.businessType,
    timezone: settings.timezone,
    currency: settings.currency,
    plan: settings.plan,
    maxOutlets: settings.maxOutlets,
    activeOutletCount: settings.activeOutletCount,
    isSingleStorePlan: settings.isSingleStorePlan,
    phone: settings.phone,
    address: settings.address,
    logoUrl: settings.logoUrl,
    receiptWidth: settings.receiptWidth,
    receiptHeader: settings.receiptHeader,
    receiptFooter: settings.receiptFooter,
    moduleStock: settings.moduleStock,
    moduleShift: settings.moduleShift,
    moduleCustomer: settings.moduleCustomer,
    moduleTax: settings.moduleTax,
    onboardingCompleted: settings.onboardingCompleted,
  };

  const serializedPaymentMethods: SerializedPaymentMethod[] =
    paymentMethods.map((method) => ({
      id: method.id,
      tenantId: method.tenantId,
      name: method.name,
      type: method.type,
      isActive: method.isActive,
      requiresReference: method.requiresReference,
      sortOrder: method.sortOrder,
      createdAt: method.createdAt.toISOString(),
    }));

  return (
    <div className="mx-auto min-w-0 max-w-5xl space-y-8">
      <TenantSettingsForm initialSettings={serializedSettings} />
      <div className="min-w-0 border-t border-border pt-8">
        <PaymentMethodsManagement
          initialPaymentMethods={serializedPaymentMethods}
        />
      </div>
    </div>
  );
}