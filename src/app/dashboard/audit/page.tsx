import { redirect } from "next/navigation";
import {
  AuditLogsView,
  type SerializedAuditLogListResult,
} from "@/components/dashboard/audit-logs-view";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import { canAccess } from "@/lib/auth/permissions";
import { AuthError, requireAuth } from "@/lib/auth/rbac";
import { listAuditLogs } from "@/services/audit.service";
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

export default async function AuditPage() {
  const session = await resolveAuthenticatedSession();
  if (!session) {
    redirect("/login");
  }

  if (!canAccess(session.role, "audit:view")) {
    return (
      <ForbiddenView
        title="Akses Ditolak (403)"
        description="Log audit hanya dapat diakses oleh Pemilik usaha."
      />
    );
  }

  const ctx = toTenantContext(session);
  const [settings, initialResult] = await Promise.all([
    getTenantSettings(ctx),
    listAuditLogs(ctx, { page: 1, limit: 25 }),
  ]);

  const serializedResult: SerializedAuditLogListResult = {
    ...initialResult,
    items: initialResult.items.map((item) => ({
      ...item,
      createdAt: item.createdAt.toISOString(),
    })),
  };

  return (
    <div className="mx-auto max-w-6xl">
      <AuditLogsView
        tenantName={settings.name}
        timezone={settings.timezone}
        initialData={serializedResult}
      />
    </div>
  );
}