import { redirect } from "next/navigation";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import {
  ReportsView,
  type ReportOutletOption,
  type SerializedBusinessReportDto,
} from "@/components/dashboard/reports-view";
import { db } from "@/db";
import { canAccess } from "@/lib/auth/permissions";
import { AuthError, requireAuth } from "@/lib/auth/rbac";
import { listActiveOutletsByTenant } from "@/repositories/outlet.repository";
import { listUserOutlets } from "@/services/outlet-context";
import { getBusinessReport } from "@/services/report.service";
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

export default async function ReportsPage() {
  const session = await resolveAuthenticatedSession();
  if (!session) {
    redirect("/login");
  }

  if (!canAccess(session.role, "reports:view")) {
    return (
      <ForbiddenView
        title="Akses Ditolak (403)"
        description="Laporan penjualan hanya dapat diakses oleh Pemilik atau Manajer."
      />
    );
  }

  const ctx = toTenantContext(session);
  const [settings, userOutletsList, initialReport] = await Promise.all([
    getTenantSettings(ctx),
    listUserOutlets(ctx),
    getBusinessReport(ctx, { reportType: "summary", recordViewEvent: true }),
  ]);

  let outletOptions: ReportOutletOption[] = userOutletsList.map((outlet) => ({
    id: outlet.id,
    name: outlet.name,
  }));

  if (outletOptions.length === 0 && ctx.role === "owner") {
    const tenantOutlets = await listActiveOutletsByTenant(db, ctx.tenantId);
    outletOptions = tenantOutlets.map((outlet) => ({
      id: outlet.id,
      name: outlet.name,
    }));
  }

  const serializedReport: SerializedBusinessReportDto = {
    ...initialReport,
    shifts: initialReport.shifts.map((shift) => ({
      ...shift,
      openedAt: shift.openedAt.toISOString(),
      closedAt: shift.closedAt ? shift.closedAt.toISOString() : null,
    })),
  };

  return (
    <div className="mx-auto max-w-6xl">
      <ReportsView
        tenantName={settings.name}
        outlets={outletOptions}
        initialReport={serializedReport}
      />
    </div>
  );
}