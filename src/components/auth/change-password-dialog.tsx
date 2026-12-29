/**
 * @file Modal ganti kata sandi untuk pengguna yang sedang login (pemilik atau kasir).
 *
 * File ini adalah **Client Component** (`"use client"`) karena mengelola input
 * kata sandi, tombol tampil/sembunyikan, validasi sisi klien, serta panggilan
 * `POST /api/auth/change-password`.
 *
 * Pola reset form:
 * Isi formulir dipisah ke {@link ChangePasswordFormBody} dan hanya dirender saat
 * `open === true`. Dengan begitu, setiap kali modal dibuka ulang seluruh input,
 * status visibilitas, dan pesan error otomatis kembali bersih tanpa `useEffect`.
 */
"use client";

import { AlertCircle, Eye, EyeOff, Loader2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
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

/** Batas minimum panjang karakter kata sandi baru (selaras dengan validator server). */
const MIN_PASSWORD_LENGTH = 8;
/** Batas maksimum byte UTF-8 agar kata sandi tidak terpotong oleh algoritma bcrypt. */
const MAX_PASSWORD_UTF8_BYTES = 72;
/** Encoder bersama untuk menghitung ukuran byte UTF-8 kata sandi secara akurat. */
const UTF8_ENCODER = new TextEncoder();

/** Nama field formulir ganti kata sandi untuk pemetaan pesan error per input. */
type ChangePasswordField =
  | "currentPassword"
  | "newPassword"
  | "confirmPassword";

/** Peta daftar pesan error validasi berdasarkan nama field formulir. */
type FieldErrors = Partial<Record<ChangePasswordField, string[]>>;

/** Bentuk respons JSON dari endpoint `POST /api/auth/change-password`. */
interface ChangePasswordApiResponse {
  /** Pesan konfirmasi sukses dari server. */
  message?: string;
  /** Jumlah sesi aktif lain milik pengguna yang berhasil dicabut. */
  revokedOtherSessions?: number;
  /** Pesan error umum dari server (termasuk HTTP 429 rate limit). */
  error?: string;
  /** Detail pesan error validasi per field dari Zod server. */
  details?: Record<string, string[]>;
  /** Sisa waktu tunggu dalam detik saat rate limit terpicu. */
  retryAfterSeconds?: number;
}

/**
 * Props komponen {@link ChangePasswordDialog}.
 */
export interface ChangePasswordDialogProps {
  /** Status terbuka atau tertutupnya modal ganti kata sandi. */
  open: boolean;
  /** Callback saat modal meminta untuk dibuka atau ditutup. */
  onOpenChange: (open: boolean) => void;
}

/**
 * Memvalidasi input ganti kata sandi di sisi klien sebelum mengirim request ke server.
 * Pemeriksaan ini selaras dengan `changePasswordSchema` agar umpan balik terasa instan,
 * sementara keamanan tetap divalidasi ulang oleh API server.
 *
 * @param values Nilai ketiga input kata sandi.
 * @returns Objek berisi pesan error per field (kosong jika seluruh input valid).
 */
function validateChangePasswordInput(values: {
  currentPassword: string;
  newPassword: string;
  confirmPassword: string;
}): FieldErrors {
  const errors: FieldErrors = {};

  if (!values.currentPassword) {
    errors.currentPassword = ["Kata sandi saat ini wajib diisi."];
  } else if (
    UTF8_ENCODER.encode(values.currentPassword).length > MAX_PASSWORD_UTF8_BYTES
  ) {
    errors.currentPassword = [
      "Kata sandi terlalu panjang (maksimal 72 byte UTF-8).",
    ];
  }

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
  } else if (
    values.currentPassword &&
    values.newPassword === values.currentPassword
  ) {
    errors.newPassword = [
      "Kata sandi baru harus berbeda dari kata sandi saat ini.",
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
 * Props komponen internal {@link PasswordField}.
 */
interface PasswordFieldProps {
  /** ID unik elemen `<input>` untuk dihubungkan dengan `<Label htmlFor>`. */
  id: string;
  /** Teks label yang tampil di atas kolom input. */
  label: string;
  /** Nilai kata sandi saat ini. */
  value: string;
  /** Nilai atribut `autoComplete` browser (misalnya `"current-password"`). */
  autoComplete: "current-password" | "new-password";
  /** Menandai apakah karakter kata sandi sedang ditampilkan sebagai teks biasa. */
  visible: boolean;
  /** Callback saat pengguna mengubah isi input. */
  onChange: (value: string) => void;
  /** Callback untuk tombol lihat/sembunyikan kata sandi. */
  onToggleVisibility: () => void;
  /** Menonaktifkan input dan tombol toggle saat proses kirim berlangsung. */
  disabled: boolean;
  /** Teks petunjuk opsional di bawah input. */
  helperText?: string;
  /** Pesan error validasi untuk field ini bila ada. */
  error?: string;
}

/**
 * Input kata sandi dengan tombol tampil/sembunyikan berukuran ramah sentuhan (44x44px).
 *
 * @param props Konfigurasi label, nilai, status visibilitas, dan pesan bantu/error.
 * @returns Blok field kata sandi lengkap dengan atribut aksesibilitas.
 */
function PasswordField({
  id,
  label,
  value,
  autoComplete,
  visible,
  onChange,
  onToggleVisibility,
  disabled,
  helperText,
  error,
}: PasswordFieldProps) {
  const helperId = helperText ? `${id}-helper` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy =
    [helperId, errorId].filter(Boolean).join(" ") || undefined;

  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative min-w-0">
        <Input
          id={id}
          type={visible ? "text" : "password"}
          autoComplete={autoComplete}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy}
          className="pr-12"
        />
        <button
          type="button"
          onClick={onToggleVisibility}
          disabled={disabled}
          aria-label={
            visible
              ? `Sembunyikan ${label.toLowerCase()}`
              : `Tampilkan ${label.toLowerCase()}`
          }
          aria-pressed={visible}
          className="absolute right-0.5 top-1/2 flex min-h-11 min-w-11 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50"
        >
          {visible ? (
            <EyeOff className="size-4" strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <Eye className="size-4" strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>
      </div>
      {helperText ? (
        <p id={helperId} className="text-xs text-muted-foreground">
          {helperText}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-xs font-medium text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Isi formulir ganti kata sandi yang dipasang ulang (remount) setiap kali modal dibuka.
 *
 * @param props Callback penutup modal setelah batal atau berhasil menyimpan.
 * @returns Elemen `<form>` lengkap dengan penanganan error dan toast sukses.
 */
function ChangePasswordFormBody({ onClose }: { onClose: () => void }) {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});

  /**
   * Menghapus pesan error pada satu field segera setelah pengguna mulai memperbaiki nilainya.
   *
   * @param field Nama field yang sedang diubah.
   */
  function clearFieldError(field: ChangePasswordField) {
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
   * Memvalidasi isian formulir lalu mengirim permintaan ganti kata sandi ke API server.
   *
   * @param event Event submit form HTML.
   */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    const clientErrors = validateChangePasswordInput({
      currentPassword,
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
      const response = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          currentPassword,
          newPassword,
          confirmPassword,
        }),
      });

      const payload = (await response
        .json()
        .catch(() => ({}))) as ChangePasswordApiResponse;

      if (!response.ok) {
        setErrorMessage(
          payload.error ??
            (response.status === 429
              ? "Terlalu banyak percobaan. Silakan tunggu beberapa saat lalu coba lagi."
              : "Gagal memperbarui kata sandi. Periksa kembali isian Anda."),
        );
        if (payload.details) {
          setFieldErrors({
            currentPassword: payload.details.currentPassword,
            newPassword: payload.details.newPassword,
            confirmPassword: payload.details.confirmPassword,
          });
        }
        return;
      }

      const revokedCount =
        typeof payload.revokedOtherSessions === "number"
          ? payload.revokedOtherSessions
          : 0;

      onClose();
      if (revokedCount > 0) {
        toast.success(
          `Kata sandi diperbarui. ${revokedCount} sesi lain telah dikeluarkan.`,
        );
      } else {
        toast.success("Kata sandi berhasil diperbarui.");
      }
    } catch {
      setErrorMessage(
        "Tidak dapat terhubung ke server. Periksa koneksi internet Anda.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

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

      <PasswordField
        id="change-current-password"
        label="Kata Sandi Saat Ini"
        value={currentPassword}
        autoComplete="current-password"
        visible={showCurrentPassword}
        onChange={(value) => {
          setCurrentPassword(value);
          clearFieldError("currentPassword");
        }}
        onToggleVisibility={() => setShowCurrentPassword((prev) => !prev)}
        disabled={isSubmitting}
        error={fieldErrors.currentPassword?.[0]}
      />

      <PasswordField
        id="change-new-password"
        label="Kata Sandi Baru"
        value={newPassword}
        autoComplete="new-password"
        visible={showNewPassword}
        onChange={(value) => {
          setNewPassword(value);
          clearFieldError("newPassword");
        }}
        onToggleVisibility={() => setShowNewPassword((prev) => !prev)}
        disabled={isSubmitting}
        helperText="Minimal 8 karakter."
        error={fieldErrors.newPassword?.[0]}
      />

      <PasswordField
        id="change-confirm-password"
        label="Konfirmasi Kata Sandi Baru"
        value={confirmPassword}
        autoComplete="new-password"
        visible={showConfirmPassword}
        onChange={(value) => {
          setConfirmPassword(value);
          clearFieldError("confirmPassword");
        }}
        onToggleVisibility={() => setShowConfirmPassword((prev) => !prev)}
        disabled={isSubmitting}
        error={fieldErrors.confirmPassword?.[0]}
      />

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
              <span>Menyimpan...</span>
            </>
          ) : (
            <span>Simpan Kata Sandi</span>
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * Menampilkan modal dialog ganti kata sandi bagi pemilik maupun kasir.
 *
 * Pastikan komponen ini dipasang di luar `<DropdownMenu>` dan `<Sheet>` agar
 * penutupan menu dropdown tidak ikut melepas (unmount) dialog sebelum selesai dipakai.
 *
 * @param props Status buka/tutup modal dan handler perubahannya.
 * @returns Elemen dialog ganti kata sandi siap pakai.
 */
export function ChangePasswordDialog({
  open,
  onOpenChange,
}: ChangePasswordDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto p-6 sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Ganti Kata Sandi</DialogTitle>
          <DialogDescription>
            Masukkan kata sandi saat ini dan kata sandi baru Anda. Sesi aktif di
            perangkat lain akan dikeluarkan otomatis.
          </DialogDescription>
        </DialogHeader>
        {open ? (
          <ChangePasswordFormBody onClose={() => onOpenChange(false)} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
