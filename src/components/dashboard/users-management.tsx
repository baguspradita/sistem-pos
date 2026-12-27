"use client";

import {
  AlertCircle,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  MinusCircle,
  Plus,
  ShieldCheck,
  UserCheck,
  UserPlus,
  UserX,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import type { UserRole } from "@/db/schema.mysql";
import { ROLE_LABELS } from "@/lib/auth/permissions";
import type {
  TenantOutletDto,
  UserOutletSummary,
} from "@/services/user.service";

export interface SerializedStaffUser {
  id: string;
  tenantId: string;
  name: string;
  email: string;
  role: UserRole;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  outlets: UserOutletSummary[];
}

interface UsersManagementClientProps {
  initialUsers: SerializedStaffUser[];
  outlets: TenantOutletDto[];
  currentUserId: string;
}

interface ApiUserResponse {
  user?: SerializedStaffUser;
  error?: string;
  details?: Record<string, string[]>;
}

const ROLE_BADGE_VARIANTS: Record<UserRole, "info" | "warning"> = {
  owner: "info",
  manager: "info",
  cashier: "warning",
};

export function UsersManagementClient({
  initialUsers,
  outlets,
  currentUserId,
}: UsersManagementClientProps) {
  const router = useRouter();
  const isMultiOutlet = outlets.length > 1;
  const [usersList, setUsersList] =
    useState<SerializedStaffUser[]>(initialUsers);
  const [showCreateForm, setShowCreateForm] = useState(false);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [role, setRole] = useState<"manager" | "cashier">("cashier");
  const [selectedOutletIds, setSelectedOutletIds] = useState<string[]>(() =>
    outlets[0]?.id ? [outlets[0].id] : [],
  );

  const [isCreating, setIsCreating] = useState(false);
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});

  function toggleOutletSelection(outletId: string) {
    setSelectedOutletIds((prev) =>
      prev.includes(outletId)
        ? prev.filter((id) => id !== outletId)
        : [...prev, outletId],
    );
  }

  function resetCreateForm() {
    setName("");
    setEmail("");
    setPassword("");
    setRole("cashier");
    setSelectedOutletIds(outlets[0]?.id ? [outlets[0].id] : []);
    setFieldErrors({});
  }

  async function handleCreateUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFeedback(null);
    setFieldErrors({});
    setIsCreating(true);

    try {
      const defaultOutletIds = outlets[0]?.id ? [outlets[0].id] : [];
      const resolvedOutletIds = isMultiOutlet
        ? selectedOutletIds
        : defaultOutletIds;

      const response = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          email,
          password,
          role,
          outletIds: outlets.length > 0 ? resolvedOutletIds : undefined,
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as ApiUserResponse;

      if (!response.ok || !payload.user) {
        setFeedback({
          type: "error",
          message: payload.error ?? "Gagal menambahkan pengguna baru.",
        });
        if (payload.details) {
          setFieldErrors(payload.details);
        }
        return;
      }

      setUsersList((prev) => [...prev, payload.user!]);
      setFeedback({
        type: "success",
        message: `Staf ${payload.user.name} (${ROLE_LABELS[payload.user.role]}) berhasil ditambahkan.`,
      });
      resetCreateForm();
      setShowCreateForm(false);
      router.refresh();
    } catch {
      setFeedback({
        type: "error",
        message: "Tidak dapat terhubung ke server.",
      });
    } finally {
      setIsCreating(false);
    }
  }

  async function handleUpdateUser(
    targetUser: SerializedStaffUser,
    patch: { role?: "manager" | "cashier"; isActive?: boolean },
  ) {
    setFeedback(null);
    setUpdatingUserId(targetUser.id);

    try {
      const response = await fetch(`/api/users/${targetUser.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });

      const payload = (await response.json().catch(() => ({}))) as ApiUserResponse;

      if (!response.ok || !payload.user) {
        setFeedback({
          type: "error",
          message: payload.error ?? "Gagal memperbarui data pengguna.",
        });
        return;
      }

      setUsersList((prev) =>
        prev.map((item) => (item.id === targetUser.id ? payload.user! : item)),
      );
      setFeedback({
        type: "success",
        message: `Data ${payload.user.name} berhasil diperbarui.`,
      });
      router.refresh();
    } catch {
      setFeedback({
        type: "error",
        message: "Tidak dapat terhubung ke server.",
      });
    } finally {
      setUpdatingUserId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            Manajemen Pengguna &amp; Staf
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Tambahkan akun Manajer atau Kasir serta atur status aktif staf
            usaha Anda.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setFeedback(null);
            setShowCreateForm((prev) => !prev);
          }}
          className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm transition hover:bg-primary-hover"
        >
          {showCreateForm ? (
            <>
              <X className="h-4 w-4" />
              <span>Tutup Form</span>
            </>
          ) : (
            <>
              <Plus className="h-4 w-4" />
              <span>Tambah Staf</span>
            </>
          )}
        </button>
      </div>

      {feedback ? (
        <Alert
          variant={feedback.type === "success" ? "success" : "destructive"}
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="size-4" strokeWidth={1.75} />
          ) : (
            <AlertCircle className="size-4" strokeWidth={1.75} />
          )}
          <AlertDescription className="font-medium">
            {feedback.message}
          </AlertDescription>
        </Alert>
      ) : null}

      {showCreateForm ? (
        <section className="rounded-2xl border border-border bg-card p-6 shadow-sm">
          <div className="mb-5 flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-soft text-primary">
              <UserPlus className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-foreground">
                Tambah Staf Baru
              </h2>
              <p className="text-xs text-muted-foreground">
                Staf akan langsung dapat masuk menggunakan email dan kata sandi
                ini.
              </p>
            </div>
          </div>

          <form onSubmit={handleCreateUser} className="space-y-4" noValidate>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="staff-name"
                  className="block text-sm font-medium text-ink-secondary"
                >
                  Nama Lengkap
                </label>
                <input
                  id="staff-name"
                  type="text"
                  required
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="Contoh: Siti Kasir"
                  className="block w-full min-h-[48px] rounded-xl border border-control-border bg-card px-4 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
                {fieldErrors.name?.[0] ? (
                  <p className="text-xs text-rose-600">{fieldErrors.name[0]}</p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="staff-email"
                  className="block text-sm font-medium text-ink-secondary"
                >
                  Email
                </label>
                <input
                  id="staff-email"
                  type="email"
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="kasir@usahaku.id"
                  className="block w-full min-h-[48px] rounded-xl border border-control-border bg-card px-4 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
                {fieldErrors.email?.[0] ? (
                  <p className="text-xs text-rose-600">
                    {fieldErrors.email[0]}
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="staff-password"
                  className="block text-sm font-medium text-ink-secondary"
                >
                  Kata Sandi
                </label>
                <div className="relative">
                  <input
                    id="staff-password"
                    type={showPassword ? "text" : "password"}
                    required
                    minLength={8}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    placeholder="Minimal 8 karakter"
                    className="block w-full min-h-[48px] rounded-xl border border-control-border bg-card pl-4 pr-12 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={
                      showPassword ? "Sembunyikan kata sandi" : "Lihat kata sandi"
                    }
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-lg text-muted-foreground hover:bg-secondary"
                  >
                    {showPassword ? (
                      <EyeOff className="h-5 w-5" />
                    ) : (
                      <Eye className="h-5 w-5" />
                    )}
                  </button>
                </div>
                {fieldErrors.password?.[0] ? (
                  <p className="text-xs text-rose-600">
                    {fieldErrors.password[0]}
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="staff-role"
                  className="block text-sm font-medium text-ink-secondary"
                >
                  Peran
                </label>
                <select
                  id="staff-role"
                  value={role}
                  onChange={(event) =>
                    setRole(event.target.value as "manager" | "cashier")
                  }
                  className="block w-full min-h-[48px] rounded-xl border border-control-border bg-card px-3.5 text-base text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                >
                  <option value="cashier">
                    Kasir: Transaksi kasir &amp; buka/tutup shift
                  </option>
                  <option value="manager">
                    Manajer: Kasir, katalog, stok &amp; laporan
                  </option>
                </select>
                {fieldErrors.role?.[0] ? (
                  <p className="text-xs text-rose-600">{fieldErrors.role[0]}</p>
                ) : null}
              </div>
            </div>

            {isMultiOutlet ? (
              <div className="space-y-2">
                <span className="block text-sm font-medium text-ink-secondary">
                  Akses Outlet
                </span>
                <div className="flex flex-wrap gap-2.5">
                  {outlets.map((outlet) => {
                    const checked = selectedOutletIds.includes(outlet.id);
                    return (
                      <label
                        key={outlet.id}
                        className={`flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border px-4 py-2 text-sm font-medium transition ${
                          checked
                            ? "border-primary bg-primary-soft text-primary"
                            : "border-border bg-secondary text-ink-secondary hover:bg-accent"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleOutletSelection(outlet.id)}
                          className="h-4 w-4 rounded accent-primary"
                        />
                        <span>{outlet.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <div className="flex flex-col-reverse gap-3 pt-2 sm:flex-row sm:justify-end">
              <button
                type="button"
                onClick={() => {
                  resetCreateForm();
                  setShowCreateForm(false);
                }}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-control-border bg-card px-5 py-2 text-sm font-semibold text-foreground hover:bg-secondary"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={isCreating}
                className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary-hover disabled:opacity-60"
              >
                {isCreating ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Menyimpan...</span>
                  </>
                ) : (
                  <>
                    <UserPlus className="h-4 w-4" />
                    <span>Simpan Staf</span>
                  </>
                )}
              </button>
            </div>
          </form>
        </section>
      ) : null}

      {/* Desktop Table */}
      <div className="hidden overflow-hidden rounded-2xl border border-border bg-card shadow-sm md:block">
        <table className="min-w-full divide-y divide-border text-left text-sm">
          <thead className="bg-secondary text-xs font-semibold uppercase tracking-wide text-ink-secondary">
            <tr>
              <th className="px-5 py-3.5">Nama &amp; Email</th>
              <th className="px-5 py-3.5">Peran</th>
              {isMultiOutlet ? <th className="px-5 py-3.5">Outlet</th> : null}
              <th className="px-5 py-3.5">Status</th>
              <th className="px-5 py-3.5 text-right">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {usersList.map((user) => {
              const isSelfOrOwner =
                user.id === currentUserId || user.role === "owner";
              const isRowBusy = updatingUserId === user.id;

              return (
                <tr key={user.id} className="hover:bg-secondary/70">
                  <td className="px-5 py-4">
                    <p className="font-semibold text-foreground">{user.name}</p>
                    <p className="text-xs text-muted-foreground">{user.email}</p>
                  </td>
                  <td className="px-5 py-4">
                    {isSelfOrOwner ? (
                      <Badge variant={ROLE_BADGE_VARIANTS[user.role]}>
                        <ShieldCheck className="size-3" strokeWidth={1.75} />
                        <span>{ROLE_LABELS[user.role]}</span>
                      </Badge>
                    ) : (
                      <select
                        aria-label={`Ubah peran untuk ${user.name}`}
                        value={user.role}
                        disabled={isRowBusy}
                        onChange={(event) =>
                          handleUpdateUser(user, {
                            role: event.target.value as "manager" | "cashier",
                          })
                        }
                        className="min-h-[40px] rounded-lg border border-control-border bg-card px-3 text-sm font-medium text-foreground focus:border-primary focus:outline-none disabled:opacity-60"
                      >
                        <option value="cashier">Kasir</option>
                        <option value="manager">Manajer</option>
                      </select>
                    )}
                  </td>
                  {isMultiOutlet ? (
                    <td className="px-5 py-4">
                      {user.outlets.length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {user.outlets.map((outlet) => (
                            <span
                              key={outlet.id}
                              className="rounded-md bg-secondary px-2 py-0.5 text-xs font-medium text-ink-secondary"
                            >
                              {outlet.name}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          Belum ditugaskan
                        </span>
                      )}
                    </td>
                  ) : null}
                  <td className="px-5 py-4">
                    {user.isActive ? (
                      <Badge variant="success">
                        <Check className="size-3" strokeWidth={1.75} />
                        <span>Aktif</span>
                      </Badge>
                    ) : (
                      <Badge variant="neutral">
                        <MinusCircle className="size-3" strokeWidth={1.75} />
                        <span>Nonaktif</span>
                      </Badge>
                    )}
                  </td>
                  <td className="px-5 py-4 text-right">
                    {isSelfOrOwner ? (
                      <span className="text-xs font-medium text-muted-foreground">
                        Akun Utama
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={isRowBusy}
                        onClick={() =>
                          handleUpdateUser(user, { isActive: !user.isActive })
                        }
                        className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-xs font-semibold transition disabled:opacity-60 ${
                          user.isActive
                            ? "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
                            : "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                        }`}
                      >
                        {isRowBusy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : user.isActive ? (
                          <UserX className="h-3.5 w-3.5" />
                        ) : (
                          <UserCheck className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {user.isActive ? "Nonaktifkan" : "Aktifkan"}
                        </span>
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile Cards */}
      <div className="space-y-3 md:hidden">
        {usersList.map((user) => {
          const isSelfOrOwner =
            user.id === currentUserId || user.role === "owner";
          const isRowBusy = updatingUserId === user.id;

          return (
            <div
              key={user.id}
              className="rounded-2xl border border-border bg-card p-4 shadow-sm space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-base font-bold text-foreground">
                    {user.name}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {user.email}
                  </p>
                </div>
                {user.isActive ? (
                  <Badge variant="success" className="shrink-0">
                    <Check className="size-3" strokeWidth={1.75} />
                    <span>Aktif</span>
                  </Badge>
                ) : (
                  <Badge variant="neutral" className="shrink-0">
                    <MinusCircle className="size-3" strokeWidth={1.75} />
                    <span>Nonaktif</span>
                  </Badge>
                )}
              </div>

              {isMultiOutlet && user.outlets.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {user.outlets.map((outlet) => (
                    <span
                      key={outlet.id}
                      className="rounded-md bg-secondary px-2 py-0.5 text-xs font-medium text-ink-secondary"
                    >
                      {outlet.name}
                    </span>
                  ))}
                </div>
              ) : null}

              {isSelfOrOwner ? (
                <div className="flex items-center justify-between border-t border-border pt-3">
                  <Badge variant={ROLE_BADGE_VARIANTS[user.role]}>
                    <ShieldCheck className="size-3" strokeWidth={1.75} />
                    <span>{ROLE_LABELS[user.role]}</span>
                  </Badge>
                  <span className="text-xs font-medium text-muted-foreground">
                    Akun Utama
                  </span>
                </div>
              ) : (
                <div className="flex flex-col gap-2 border-t border-border pt-3 sm:flex-row">
                  <select
                    aria-label={`Ubah peran untuk ${user.name}`}
                    value={user.role}
                    disabled={isRowBusy}
                    onChange={(event) =>
                      handleUpdateUser(user, {
                        role: event.target.value as "manager" | "cashier",
                      })
                    }
                    className="min-h-[44px] flex-1 rounded-xl border border-control-border bg-card px-3 text-sm font-medium text-foreground"
                  >
                    <option value="cashier">Kasir</option>
                    <option value="manager">Manajer</option>
                  </select>
                  <button
                    type="button"
                    disabled={isRowBusy}
                    onClick={() =>
                      handleUpdateUser(user, { isActive: !user.isActive })
                    }
                    className={`inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl border px-4 text-sm font-semibold ${
                      user.isActive
                        ? "border-rose-200 bg-rose-50 text-rose-700"
                        : "border-emerald-200 bg-emerald-50 text-emerald-700"
                    }`}
                  >
                    {isRowBusy ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : user.isActive ? (
                      <UserX className="h-4 w-4" />
                    ) : (
                      <UserCheck className="h-4 w-4" />
                    )}
                    <span>{user.isActive ? "Nonaktifkan" : "Aktifkan"}</span>
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}