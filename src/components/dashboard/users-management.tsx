/**
 * @file Komponen manajemen pengguna dan staf untuk halaman `/dashboard/users`.
 *
 * File ini adalah **Client Component** (`"use client"`) karena mengelola form tambah
 * akun kasir, tombol tampil/sembunyikan kata sandi, pemilihan outlet, serta aksi
 * aktifkan/nonaktifkan staf secara langsung di browser.
 *
 * Alur kerja di Next.js App Router:
 * 1. Halaman server `src/app/dashboard/users/page.tsx` mengambil daftar pengguna,
 *    daftar outlet, dan `currentUserId` dari sesi aktif.
 * 2. Data awal dikirim ke `UsersManagementClient` sebagai props.
 * 3. Penambahan staf memanggil `POST /api/users` dan selalu menetapkan peran `cashier`.
 * 4. Perubahan status aktif memanggil `PATCH /api/users/[id]`, lalu memanggil
 *    `router.refresh()` agar data server tetap sinkron.
 *
 * Konvensi umpan balik pengguna:
 * - Error validasi/jaringan utama ditampilkan sebagai `<Alert variant="destructive">`
 *   di atas halaman agar tetap terlihat sampai pengguna memperbaikinya.
 * - Konfirmasi sukses memakai `toast.success(...)` (notifikasi singkat mengambang).
 */
"use client";

import {
  AlertCircle,
  Check,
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
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import type { UserRole } from "@/db/schema.mysql";
import { ROLE_LABELS } from "@/lib/auth/permissions";
import type {
  TenantOutletDto,
  UserOutletSummary,
} from "@/services/user.service";

/**
 * Bentuk data pengguna/staf yang sudah diserialisasi dari server (tanggal berupa string ISO).
 */
export interface SerializedStaffUser {
  /** ID unik akun pengguna. */
  id: string;
  /** ID usaha (tenant) pemilik akun. */
  tenantId: string;
  /** Nama lengkap staf. */
  name: string;
  /** Alamat email unik untuk login. */
  email: string;
  /** Peran pengguna (`owner` atau `cashier`). */
  role: UserRole;
  /** Status aktif akun (`false` berarti tidak bisa login). */
  isActive: boolean;
  /** Waktu pembuatan akun (string ISO). */
  createdAt: string;
  /** Waktu pembaruan terakhir (string ISO). */
  updatedAt: string;
  /** Daftar outlet yang dapat diakses pengguna ini. */
  outlets: UserOutletSummary[];
}

/**
 * Props awal untuk komponen `UsersManagementClient` dari Server Component.
 */
interface UsersManagementClientProps {
  /** Daftar staf usaha yang diambil saat render awal di server. */
  initialUsers: SerializedStaffUser[];
  /** Daftar outlet milik usaha untuk penugasan akses kasir. */
  outlets: TenantOutletDto[];
  /** ID pengguna yang sedang login agar tombol nonaktifkan akun sendiri disembunyikan. */
  currentUserId: string;
}

/**
 * Struktur respons JSON dari endpoint `/api/users` dan `/api/users/[id]`.
 */
interface ApiUserResponse {
  user?: SerializedStaffUser;
  error?: string;
  details?: Record<string, string[]>;
}

// Pemetaan peran pengguna ke variasi warna komponen `Badge` agar konsisten di tabel & kartu.
const ROLE_BADGE_VARIANTS: Record<UserRole, "info" | "warning"> = {
  owner: "info",
  cashier: "warning",
};

/**
 * Menampilkan halaman manajemen staf: form tambah akun Kasir, tabel desktop,
 * dan kartu responsif untuk layar mobile.
 *
 * @param props Daftar staf awal, daftar outlet, serta ID pengguna yang sedang login.
 * @returns Elemen tampilan manajemen pengguna lengkap.
 */
export function UsersManagementClient({
  initialUsers,
  outlets,
  currentUserId,
}: UsersManagementClientProps) {
  const router = useRouter();
  // UI pemilihan banyak outlet (checkbox) hanya ditampilkan jika usaha punya lebih dari satu outlet.
  const isMultiOutlet = outlets.length > 1;
  const [usersList, setUsersList] =
    useState<SerializedStaffUser[]>(initialUsers);
  const [showCreateForm, setShowCreateForm] = useState(false);

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  // Pada usaha dengan minimal satu outlet, pilih outlet pertama secara bawaan agar staf langsung punya akses.
  const [selectedOutletIds, setSelectedOutletIds] = useState<string[]>(() =>
    outlets[0]?.id ? [outlets[0].id] : [],
  );

  const [isCreating, setIsCreating] = useState(false);
  // Menyimpan ID baris yang sedang diproses PATCH agar hanya tombol baris itu yang menampilkan spinner.
  const [updatingUserId, setUpdatingUserId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});

  /**
   * Menambah atau menghapus satu `outletId` dari daftar outlet yang dipilih pada form tambah staf.
   *
   * @param outletId ID outlet yang dicentang atau dihilangkan centangnya.
   */
  function toggleOutletSelection(outletId: string) {
    setSelectedOutletIds((prev) =>
      prev.includes(outletId)
        ? prev.filter((id) => id !== outletId)
        : [...prev, outletId],
    );
  }

  /**
   * Mengosongkan input form tambah staf dan mengembalikan pilihan outlet ke bawaan.
   */
  function resetCreateForm() {
    setName("");
    setEmail("");
    setPassword("");
    setSelectedOutletIds(outlets[0]?.id ? [outlets[0].id] : []);
    setFieldErrors({});
  }

  /**
   * Mengirim data staf baru ke `POST /api/users` dengan peran terkunci sebagai `cashier`.
   *
   * @param event Event submit form HTML.
   */
  async function handleCreateUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setFieldErrors({});
    setIsCreating(true);

    try {
      // Pada mode satu toko, checkbox outlet disembunyikan sehingga otomatis pakai outlet pertama.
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
          // Peran dikunci menjadi `cashier` di klien dan divalidasi ulang oleh server.
          role: "cashier",
          outletIds: outlets.length > 0 ? resolvedOutletIds : undefined,
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as ApiUserResponse;

      if (!response.ok || !payload.user) {
        // Error disimpan ke `<Alert>` inline dan `details` dipetakan ke masing-masing field form.
        setErrorMessage(payload.error ?? "Gagal menambahkan pengguna baru.");
        if (payload.details) {
          setFieldErrors(payload.details);
        }
        return;
      }

      setUsersList((prev) => [...prev, payload.user!]);
      // Sukses memakai toast singkat agar form bisa langsung ditutup tanpa memenuhi layar.
      toast.success(
        `Staf ${payload.user.name} (${ROLE_LABELS[payload.user.role]}) berhasil ditambahkan.`,
      );
      resetCreateForm();
      setShowCreateForm(false);
      router.refresh();
    } catch {
      setErrorMessage("Tidak dapat terhubung ke server.");
    } finally {
      setIsCreating(false);
    }
  }

  /**
   * Mengaktifkan atau menonaktifkan akun staf melalui `PATCH /api/users/[id]`.
   *
   * @param targetUser Data staf yang statusnya akan diubah.
   * @param patch Objek perubahan status aktif (`isActive`).
   */
  async function handleUpdateUser(
    targetUser: SerializedStaffUser,
    patch: { isActive: boolean },
  ) {
    setErrorMessage(null);
    setUpdatingUserId(targetUser.id);

    try {
      const response = await fetch(`/api/users/${targetUser.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });

      const payload = (await response.json().catch(() => ({}))) as ApiUserResponse;

      if (!response.ok || !payload.user) {
        setErrorMessage(payload.error ?? "Gagal memperbarui data pengguna.");
        return;
      }

      setUsersList((prev) =>
        prev.map((item) => (item.id === targetUser.id ? payload.user! : item)),
      );
      toast.success(`Data ${payload.user.name} berhasil diperbarui.`);
      router.refresh();
    } catch {
      setErrorMessage("Tidak dapat terhubung ke server.");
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
            Tambahkan akun Kasir serta atur status aktif staf
            usaha Anda.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setErrorMessage(null);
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

      {/* Error inline persisten agar pengguna tidak melewatkan kegagalan validasi/API */}
      {errorMessage ? (
        <Alert variant="destructive">
          <AlertCircle className="size-4" strokeWidth={1.75} aria-hidden="true" />
          <AlertDescription className="font-medium">
            {errorMessage}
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
                      showPassword
                        ? "Sembunyikan kata sandi"
                        : "Tampilkan kata sandi"
                    }
                    aria-pressed={showPassword}
                    className="absolute right-1 top-1/2 -translate-y-1/2 flex min-h-11 min-w-11 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  >
                    {showPassword ? (
                      <EyeOff
                        className="h-5 w-5"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                    ) : (
                      <Eye
                        className="h-5 w-5"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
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
                {/* Field sengaja disabled karena dari halaman ini pemilik hanya menambahkan akun Kasir */}
                <input
                  id="staff-role"
                  type="text"
                  value="Kasir: Transaksi kasir & buka/tutup shift"
                  disabled
                  className="block w-full min-h-[48px] rounded-xl border border-control-border bg-muted/60 px-4 text-base text-foreground disabled:cursor-not-allowed disabled:opacity-80"
                />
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

      {/* Tabel Desktop (tampil mulai breakpoint md ke atas) */}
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
              // Cegah pemilik menonaktifkan akunnya sendiri atau akun owner lain dari UI.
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
                    <Badge variant={ROLE_BADGE_VARIANTS[user.role]}>
                      {user.role === "owner" ? (
                        <ShieldCheck
                          className="size-3"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                      ) : null}
                      <span>{ROLE_LABELS[user.role]}</span>
                    </Badge>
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

      {/* Kartu Mobile (tampil di bawah breakpoint md agar bebas scroll horizontal) */}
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
                    {user.role === "owner" ? (
                      <ShieldCheck
                        className="size-3"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                    ) : null}
                    <span>{ROLE_LABELS[user.role]}</span>
                  </Badge>
                  <span className="text-xs font-medium text-muted-foreground">
                    Akun Utama
                  </span>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
                  <Badge variant={ROLE_BADGE_VARIANTS[user.role]}>
                    <span>{ROLE_LABELS[user.role]}</span>
                  </Badge>
                  <button
                    type="button"
                    disabled={isRowBusy}
                    onClick={() =>
                      handleUpdateUser(user, { isActive: !user.isActive })
                    }
                    className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border px-4 text-sm font-semibold ${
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