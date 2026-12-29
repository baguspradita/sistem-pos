/**
 * @file register-form.tsx
 * Form pendaftaran usaha baru dan akun Pemilik (Client Component) di Next.js 16 App Router.
 *
 * Mengapa memakai directive `"use client"`?
 * Karena komponen ini mengelola state setiap input, tombol lihat/sembunyikan kata sandi,
 * pemetaan pesan error validasi Zod per field dari API, pengiriman `fetch`, dan navigasi klien.
 *
 * Alur kerja singkat:
 * - Pengguna mengisi profil usaha dan akun pemilik.
 * - Saat disubmit, data dikirim ke `POST /api/auth/register`.
 * - Jika validasi Zod di server gagal, backend mengembalikan `details` berupa peta
 *   `{ namaField: string[] }` yang langsung ditampilkan di bawah input terkait.
 */
"use client";

import { AlertCircle, Eye, EyeOff, Loader2, UserPlus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import type { BusinessType, TenantTimezone } from "@/db/schema.mysql";
import {
  BUSINESS_TYPE_OPTIONS,
  TIMEZONE_OPTIONS,
} from "@/lib/constants/business";

/**
 * Bentuk respons error JSON dari endpoint `/api/auth/register`.
 */
interface ApiErrorPayload {
  /** Ringkasan error utama dari server (misalnya konflik email atau validasi gagal). */
  error?: string;
  /**
   * Peta daftar pesan error validasi Zod per nama field (dibentuk oleh `parseJsonBody()` di server).
   * Contoh: `{ email: ["Format email tidak valid"], password: ["Minimal 8 karakter"] }`.
   */
  details?: Record<string, string[]>;
}

/**
 * Komponen form registrasi usaha baru beserta akun Pemilik pertama.
 */
export function RegisterForm() {
  const router = useRouter();
  // State profil usaha (tenant).
  const [businessName, setBusinessName] = useState("");
  const [businessType, setBusinessType] = useState<BusinessType>("retail");
  const [timezone, setTimezone] = useState<TenantTimezone>("Asia/Jakarta");
  // State akun Pemilik (owner).
  const [ownerName, setOwnerName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // State tampilan antarmuka, loading, dan penampung error umum maupun per field.
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});

  /**
   * Menangani pengiriman form registrasi ke API `/api/auth/register`.
   *
   * @param event Event submit form HTML.
   */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    // Hentikan reload bawaan browser agar request diproses lewat `fetch`.
    event.preventDefault();
    // Reset error lama (baik pesan utama maupun error per field) sebelum percobaan baru.
    setErrorMessage(null);
    setFieldErrors({});
    setIsSubmitting(true);

    try {
      const response = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          businessName,
          businessType,
          timezone,
          ownerName,
          email,
          password,
        }),
      });

      // Amankan parsing JSON agar aplikasi tidak error bila body respons kosong/bukan JSON.
      const payload = (await response.json().catch(() => ({}))) as ApiErrorPayload;

      if (!response.ok) {
        setErrorMessage(
          payload.error ?? "Pendaftaran gagal. Periksa kembali data Anda.",
        );
        // Simpan error detail Zod per field agar masing-masing input bisa menampilkan pesan spesifik.
        if (payload.details) {
          setFieldErrors(payload.details);
        }
        return;
      }

      // Setelah sukses dan cookie sesi dibuat server, pindah ke dasbor lalu segarkan data server.
      router.push("/dashboard");
      router.refresh();
    } catch {
      setErrorMessage(
        "Tidak dapat terhubung ke server. Periksa koneksi internet Anda.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  /**
   * Menampilkan pesan error Zod pertama untuk satu field tertentu.
   *
   * @param field Kunci nama field sesuai skema validasi backend (misalnya `"businessName"`).
   * @returns Elemen `<p>` berisi pesan error pertama, atau `null` bila field valid.
   */
  function renderFieldError(field: string) {
    const messages = fieldErrors[field];
    if (!messages || messages.length === 0) {
      return null;
    }
    return <p className="text-xs font-medium text-rose-600">{messages[0]}</p>;
  }

  return (
    /* `noValidate` menyerahkan validasi ke skema Zod di server agar format pesan error seragam */
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {/* Kotak peringatan umum bila request gagal (validasi, duplikat email, rate limit, atau jaringan) */}
      {errorMessage ? (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          <AlertDescription className="font-medium">
            {errorMessage}
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-1.5">
        <label
          htmlFor="register-business-name"
          className="block text-sm font-medium text-ink-secondary"
        >
          Nama Usaha
        </label>
        <input
          id="register-business-name"
          name="businessName"
          type="text"
          required
          value={businessName}
          onChange={(event) => setBusinessName(event.target.value)}
          placeholder="Contoh: Warung Kopi Nusantara"
          className="block w-full min-h-[48px] rounded-xl border border-control-border bg-card px-4 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
        />
        {renderFieldError("businessName")}
      </div>

      {/* Grid responsif 1 kolom di mobile, 2 kolom mulai breakpoint `sm`; `min-w-0` mencegah overflow */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="min-w-0 space-y-1.5">
          <label
            htmlFor="register-business-type"
            className="block text-sm font-medium text-ink-secondary"
          >
            Jenis Usaha
          </label>
          <select
            id="register-business-type"
            name="businessType"
            value={businessType}
            onChange={(event) =>
              setBusinessType(event.target.value as BusinessType)
            }
            className="block w-full min-h-[48px] rounded-xl border border-control-border bg-card px-3.5 text-base text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          >
            {BUSINESS_TYPE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          {renderFieldError("businessType")}
        </div>

        <div className="min-w-0 space-y-1.5">
          <label
            htmlFor="register-timezone"
            className="block text-sm font-medium text-ink-secondary"
          >
            Zona Waktu
          </label>
          <select
            id="register-timezone"
            name="timezone"
            value={timezone}
            onChange={(event) =>
              setTimezone(event.target.value as TenantTimezone)
            }
            className="block w-full min-h-[48px] rounded-xl border border-control-border bg-card px-3.5 text-base text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          >
            {TIMEZONE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          {renderFieldError("timezone")}
        </div>
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="register-owner-name"
          className="block text-sm font-medium text-ink-secondary"
        >
          Nama Pemilik
        </label>
        <input
          id="register-owner-name"
          name="ownerName"
          type="text"
          autoComplete="name"
          required
          value={ownerName}
          onChange={(event) => setOwnerName(event.target.value)}
          placeholder="Nama lengkap pemilik usaha"
          className="block w-full min-h-[48px] rounded-xl border border-control-border bg-card px-4 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
        />
        {renderFieldError("ownerName")}
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="register-email"
          className="block text-sm font-medium text-ink-secondary"
        >
          Email
        </label>
        <input
          id="register-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="pemilik@usahaku.id"
          className="block w-full min-h-[48px] rounded-xl border border-control-border bg-card px-4 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
        />
        {renderFieldError("email")}
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="register-password"
          className="block text-sm font-medium text-ink-secondary"
        >
          Kata Sandi
        </label>
        <div className="relative">
          {/* Toggle tipe input antara `"password"` dan `"text"` sesuai tombol mata */}
          <input
            id="register-password"
            name="password"
            type={showPassword ? "text" : "password"}
            autoComplete="new-password"
            required
            minLength={8}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Minimal 8 karakter"
            className="block w-full min-h-12 rounded-xl border border-control-border bg-card pl-4 pr-12 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
          {/* Tombol ikon mata dengan atribut ARIA agar ramah pembaca layar */}
          <button
            type="button"
            onClick={() => setShowPassword((prev) => !prev)}
            aria-label={showPassword ? "Sembunyikan kata sandi" : "Tampilkan kata sandi"}
            aria-pressed={showPassword}
            className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {showPassword ? (
              <EyeOff className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Eye className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
        </div>
        {/* Tampilkan error Zod jika ada; bila tidak ada, tampilkan teks panduan minimal 8 karakter */}
        {renderFieldError("password") ?? (
          <p className="text-xs text-muted-foreground">
            Gunakan minimal 8 karakter.
          </p>
        )}
      </div>

      {/* Tombol dinonaktifkan selama proses submit untuk mencegah pengiriman ganda */}
      <button
        type="submit"
        disabled={isSubmitting}
        className="flex w-full min-h-12 items-center justify-center gap-2 rounded-xl bg-primary px-5 py-3 text-base font-semibold text-primary-foreground transition hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-secondary disabled:text-muted-foreground"
      >
        {isSubmitting ? (
          <>
            <Loader2 className="h-5 w-5 animate-spin" />
            <span>Membuat akun usaha...</span>
          </>
        ) : (
          <>
            <UserPlus className="h-5 w-5" />
            <span>Buat Akun Usaha</span>
          </>
        )}
      </button>

      <p className="text-center text-sm text-ink-secondary">
        Sudah punya akun?{" "}
        <Link
          href="/login"
          className="font-semibold text-primary underline-offset-4 hover:text-primary-hover hover:underline"
        >
          Masuk sekarang
        </Link>
      </p>
    </form>
  );
}