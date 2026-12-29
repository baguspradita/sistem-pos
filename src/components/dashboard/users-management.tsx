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
  KeyRound,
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
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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

/** Batas minimum karakter kata sandi baru (selaras dengan validator server). */
const MIN_PASSWORD_LENGTH = 8;
/** Batas maksimum byte UTF-8 agar kata sandi tidak terpotong oleh bcrypt. */
const MAX_PASSWORD_UTF8_BYTES = 72;
/** Encoder bersama untuk menghitung byte UTF-8 kata sandi. */
const UTF8_ENCODER = new TextEncoder();

/** Nama field formulir reset kata sandi kasir. */
type ResetPasswordField = "newPassword" | "confirmPassword";

/** Peta daftar pesan error validasi berdasarkan field reset kata sandi. */
type ResetPasswordFieldErrors = Partial<Record<ResetPasswordField, string[]>>;

/** Bentuk respons JSON dari endpoint `POST /api/users/[id]/reset-password`. */
interface ResetPasswordApiResponse {
  message?: string;
  revokedSessions?: number;
  error?: string;
  details?: Record<string, string[]>;
}

/**
 * Memvalidasi input reset kata sandi kasir di sisi klien sebelum dikirim ke server.
 *
 * @param values Kata sandi baru dan konfirmasinya.
 * @returns Objek pesan error per field (kosong jika seluruh input valid).
 */
function validateResetPasswordInput(values: {
  newPassword: string;
  confirmPassword: string;
}): ResetPasswordFieldErrors {
  const errors: ResetPasswordFieldErrors = {};

  if (!values.newPassword) {
    errors.newPassword = ["Kata sandi baru wajib diisi."];
  } else if (values.newPassword.length < MIN_PASSWORD_LENGTH) {
    errors.newPassword = [
      `Kata sandi minimal ${MIN_PASSWORD_LENGTH} karakter.`,
    ];
  } else if (
    UTF8_ENCODER.encode(values.newPassword).length > MAX_PASSWORD_UTF8_BYTES
  ) {
    errors.newPassword = [
      `Kata sandi maksimal ${MAX_PASSWORD_UTF8_BYTES} byte UTF-8.`,
    ];
  }

  if (!values.confirmPassword) {
    errors.confirmPassword = ["Konfirmasi kata sandi wajib diisi."];
  } else if (
    values.newPassword &&
    values.confirmPassword !== values.newPassword
  ) {
    errors.confirmPassword = ["Konfirmasi kata sandi tidak sama."];
  }

  return errors;
}

/**
 * Isi formulir reset kata sandi kasir yang dipasang ulang per `target.id`
 * agar state input dan error selalu bersih setiap kali mengganti kasir.
 *
 * @param props Target akun kasir dan callback penutup modal.
 * @returns Elemen `<form>` reset kata sandi kasir.
 */
function ResetCashierPasswordFormBody({
  target,
  onClose,
}: {
  target: SerializedStaffUser;
  onClose: () => void;
}) {
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<ResetPasswordFieldErrors>({});

  /**
   * Menghapus error validasi satu field saat pengguna mulai memperbaikinya.
   *
   * @param field Nama field yang berubah.
   */
  function clearFieldError(field: ResetPasswordField) {
    setFieldErrors((previous) => {
      if (!previous[field]) {
        return previous;
      }
      const next = { ...previous };
      delete next[field];
      return next;
    });
  }

  /**
   * Mengirim permintaan reset kata sandi kasir ke `POST /api/users/[id]/reset-password`.
   *
   * @param event Event submit form HTML.
   */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    const clientErrors = validateResetPasswordInput({
      newPassword,
      confirmPassword,
    });
    if (Object.keys(clientErrors).length > 0) {
      setErrorMessage(null);
      setFieldErrors(clientErrors);
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);
    setFieldErrors({});

    try {
      const response = await fetch(`/api/users/${target.id}/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newPassword, confirmPassword }),
      });

      const payload = (await response
        .json()
        .catch(() => ({}))) as ResetPasswordApiResponse;

      if (!response.ok) {
        setErrorMessage(
          payload.error ?? "Gagal mereset kata sandi kasir. Silakan coba lagi.",
        );
        if (payload.details) {
          setFieldErrors({
            newPassword: payload.details.newPassword,
            confirmPassword: payload.details.confirmPassword,
          });
        }
        return;
      }

      const revokedCount =
        typeof payload.revokedSessions === "number"
          ? payload.revokedSessions
          : 0;

      onClose();
      if (revokedCount > 0) {
        toast.success(
          `Kata sandi ${target.name} berhasil direset. ${revokedCount} sesi aktif telah dikeluarkan.`,
        );
      } else {
        toast.success(`Kata sandi ${target.name} berhasil direset.`);
      }
    } catch {
      setErrorMessage(
        "Tidak dapat terhubung ke server. Periksa koneksi internet Anda.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  const newPasswordDescribedBy = [
    "reset-new-password-helper",
    fieldErrors.newPassword?.[0] ? "reset-new-password-error" : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <form onSubmit={handleSubmit} className="min-w-0 space-y-4" noValidate>
      {errorMessage ? (
        <Alert variant="destructive">
          <AlertCircle className="size-4" strokeWidth={1.75} aria-hidden="true" />
          <AlertDescription className="font-medium">
            {errorMessage}
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="min-w-0 space-y-1.5">
        <Label htmlFor="reset-new-password">Kata Sandi Baru</Label>
        <div className="relative min-w-0">
          <Input
            id="reset-new-password"
            type={showNewPassword ? "text" : "password"}
            autoComplete="new-password"
            value={newPassword}
            onChange={(event) => {
              setNewPassword(event.target.value);
              clearFieldError("newPassword");
            }}
            disabled={isSubmitting}
            aria-invalid={Boolean(fieldErrors.newPassword?.[0])}
            aria-describedby={newPasswordDescribedBy}
            className="pr-12"
          />
          <button
            type="button"
            onClick={() => setShowNewPassword((prev) => !prev)}
            disabled={isSubmitting}
            aria-label={
              showNewPassword
                ? "Sembunyikan kata sandi baru"
                : "Tampilkan kata sandi baru"
            }
            aria-pressed={showNewPassword}
            className="absolute right-0.5 top-1/2 flex min-h-11 min-w-11 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            {showNewPassword ? (
              <EyeOff className="size-4" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Eye className="size-4" strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
        </div>
        <p
          id="reset-new-password-helper"
          className="text-xs text-muted-foreground"
        >
          Minimal 8 karakter.
        </p>
        {fieldErrors.newPassword?.[0] ? (
          <p
            id="reset-new-password-error"
            className="text-xs font-medium text-destructive"
          >
            {fieldErrors.newPassword[0]}
          </p>
        ) : null}
      </div>

      <div className="min-w-0 space-y-1.5">
        <Label htmlFor="reset-confirm-password">
          Konfirmasi Kata Sandi Baru
        </Label>
        <div className="relative min-w-0">
          <Input
            id="reset-confirm-password"
            type={showConfirmPassword ? "text" : "password"}
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(event) => {
              setConfirmPassword(event.target.value);
              clearFieldError("confirmPassword");
            }}
            disabled={isSubmitting}
            aria-invalid={Boolean(fieldErrors.confirmPassword?.[0])}
            aria-describedby={
              fieldErrors.confirmPassword?.[0]
                ? "reset-confirm-password-error"
                : undefined
            }
            className="pr-12"
          />
          <button
            type="button"
            onClick={() => setShowConfirmPassword((prev) => !prev)}
            disabled={isSubmitting}
            aria-label={
              showConfirmPassword
                ? "Sembunyikan konfirmasi kata sandi baru"
                : "Tampilkan konfirmasi kata sandi baru"
            }
            aria-pressed={showConfirmPassword}
            className="absolute right-0.5 top-1/2 flex min-h-11 min-w-11 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50"
          >
            {showConfirmPassword ? (
              <EyeOff className="size-4" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Eye className="size-4" strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
        </div>
        {fieldErrors.confirmPassword?.[0] ? (
          <p
            id="reset-confirm-password-error"
            className="text-xs font-medium text-destructive"
          >
            {fieldErrors.confirmPassword[0]}
          </p>
        ) : null}
      </div>

      <DialogFooter className="-mx-6 -mb-6 mt-2 px-6">
        <Button
          type="button"
          variant="outline"
          onClick={onClose}
          disabled={isSubmitting}
          className="min-h-11"
        >
          Batal
        </Button>
        <Button type="submit" disabled={isSubmitting} className="min-h-11">
          {isSubmitting ? (
            <>
              <Loader2
                className="size-4 animate-spin"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              <span>Mereset...</span>
            </>
          ) : (
            <span>Simpan Kata Sandi Baru</span>
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * Dialog modal bagi pemilik usaha untuk mengatur ulang kata sandi akun kasir.
 *
 * @param props Akun kasir target (atau `null` saat tertutup) dan callback penutup.
 * @returns Elemen modal reset kata sandi kasir.
 */
function ResetCashierPasswordDialog({
  target,
  onOpenChange,
}: {
  target: SerializedStaffUser | null;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={Boolean(target)} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto p-6 sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Reset Kata Sandi Kasir</DialogTitle>
          <DialogDescription>
            {target
              ? `Atur ulang kata sandi untuk ${target.name}. Kasir akan langsung keluar dari semua perangkat aktif.`
              : "Atur ulang kata sandi kasir."}
          </DialogDescription>
        </DialogHeader>
        {target ? (
          <ResetCashierPasswordFormBody
            key={target.id}
            target={target}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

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
  const [resetTarget, setResetTarget] = useState<SerializedStaffUser | null>(
    null,
  );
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
                      <div className="inline-flex items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={isRowBusy}
                          onClick={() => setResetTarget(user)}
                          className="inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-xl border border-control-border bg-card px-3.5 py-1.5 text-xs font-semibold text-foreground transition hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60"
                        >
                          <KeyRound
                            className="h-3.5 w-3.5 shrink-0"
                            strokeWidth={1.75}
                            aria-hidden="true"
                          />
                          <span>Reset Sandi</span>
                        </button>
                        <button
                          type="button"
                          disabled={isRowBusy}
                          onClick={() =>
                            handleUpdateUser(user, { isActive: !user.isActive })
                          }
                          className={`inline-flex min-h-[40px] cursor-pointer items-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60 ${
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
                      </div>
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
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                  <Badge variant={ROLE_BADGE_VARIANTS[user.role]}>
                    <span>{ROLE_LABELS[user.role]}</span>
                  </Badge>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      disabled={isRowBusy}
                      onClick={() => setResetTarget(user)}
                      className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-control-border bg-card px-4 text-sm font-semibold text-foreground transition hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60"
                    >
                      <KeyRound
                        className="h-4 w-4 shrink-0"
                        strokeWidth={1.75}
                        aria-hidden="true"
                      />
                      <span>Reset Sandi</span>
                    </button>
                    <button
                      type="button"
                      disabled={isRowBusy}
                      onClick={() =>
                        handleUpdateUser(user, { isActive: !user.isActive })
                      }
                      className={`inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-4 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60 ${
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
                </div>
              )}
            </div>
          );
        })}
      </div>

      <ResetCashierPasswordDialog
        target={resetTarget}
        onOpenChange={(open) => {
          if (!open) {
            setResetTarget(null);
          }
        }}
      />
    </div>
  );
}