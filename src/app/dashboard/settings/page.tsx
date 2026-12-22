import { redirect } from "next/navigation";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import {
  TenantSettingsForm,
  type SerializedTenantSettings,
} from "@/components/dashboard/tenant-settings-form";
import { getSession } from "@/lib/auth/session";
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
  const settings = await getTenantSettings(ctx);

  const serializedSettings: SerializedTenantSettings = {
    id: settings.id,
    name: settings.name,
    businessType: settings.businessType,
    timezone: settings.timezone,
    currency: settings.currency,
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

  return (
    <div className="mx-auto max-w-5xl">
      <TenantSettingsForm initialSettings={serializedSettings} />
    </div>
  );
}