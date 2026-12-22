import { redirect } from "next/navigation";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import {
  UsersManagementClient,
  type SerializedStaffUser,
} from "@/components/dashboard/users-management";
import { getSession } from "@/lib/auth/session";
import { toTenantContext } from "@/services/tenant-context";
import { listTenantOutlets, listUsers } from "@/services/user.service";

export const dynamic = "force-dynamic";

export default async function UsersPage() {
  const session = await getSession();
  if (!session) {
    redirect("/login");
  }

  if (session.role !== "owner") {
    return (
      <ForbiddenView
        title="Akses Ditolak (403)"
        description="Manajemen pengguna dan staf hanya dapat diakses oleh Pemilik usaha."
      />
    );
  }

  const ctx = toTenantContext(session);
  const [usersList, outlets] = await Promise.all([
    listUsers(ctx),
    listTenantOutlets(ctx),
  ]);

  const serializedUsers: SerializedStaffUser[] = usersList.map((user) => ({
    ...user,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  }));

  return (
    <div className="mx-auto max-w-5xl">
      <UsersManagementClient
        initialUsers={serializedUsers}
        outlets={outlets}
        currentUserId={session.userId}
      />
    </div>
  );
}