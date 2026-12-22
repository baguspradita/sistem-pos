"use client";

import { AlertCircle, Eye, EyeOff, Loader2, UserPlus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { BusinessType, TenantTimezone } from "@/db/schema.mysql";
import {
  BUSINESS_TYPE_OPTIONS,
  TIMEZONE_OPTIONS,
} from "@/lib/constants/business";

interface ApiErrorPayload {
  error?: string;
  details?: Record<string, string[]>;
}

export function RegisterForm() {
  const router = useRouter();
  const [businessName, setBusinessName] = useState("");
  const [businessType, setBusinessType] = useState<BusinessType>("retail");
  const [timezone, setTimezone] = useState<TenantTimezone>("Asia/Jakarta");
  const [ownerName, setOwnerName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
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

      const payload = (await response.json().catch(() => ({}))) as ApiErrorPayload;

      if (!response.ok) {
        setErrorMessage(
          payload.error ?? "Pendaftaran gagal. Periksa kembali data Anda.",
        );
        if (payload.details) {
          setFieldErrors(payload.details);
        }
        return;
      }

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

  function renderFieldError(field: string) {
    const messages = fieldErrors[field];
    if (!messages || messages.length === 0) {
      return null;
    }
    return <p className="text-xs font-medium text-rose-600">{messages[0]}</p>;
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {errorMessage ? (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800"
        >
          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-rose-600" />
          <p className="font-medium">{errorMessage}</p>
        </div>
      ) : null}

      <div className="space-y-1.5">
        <label
          htmlFor="register-business-name"
          className="block text-sm font-medium text-slate-700"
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
          className="block w-full min-h-[48px] rounded-xl border border-slate-300 bg-white px-4 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
        />
        {renderFieldError("businessName")}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label
            htmlFor="register-business-type"
            className="block text-sm font-medium text-slate-700"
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
            className="block w-full min-h-[48px] rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
          >
            {BUSINESS_TYPE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          {renderFieldError("businessType")}
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="register-timezone"
            className="block text-sm font-medium text-slate-700"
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
            className="block w-full min-h-[48px] rounded-xl border border-slate-300 bg-white px-3.5 text-base text-slate-900 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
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
          className="block text-sm font-medium text-slate-700"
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
          className="block w-full min-h-[48px] rounded-xl border border-slate-300 bg-white px-4 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
        />
        {renderFieldError("ownerName")}
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="register-email"
          className="block text-sm font-medium text-slate-700"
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
          className="block w-full min-h-[48px] rounded-xl border border-slate-300 bg-white px-4 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
        />
        {renderFieldError("email")}
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="register-password"
          className="block text-sm font-medium text-slate-700"
        >
          Kata Sandi
        </label>
        <div className="relative">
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
            className="block w-full min-h-[48px] rounded-xl border border-slate-300 bg-white pl-4 pr-12 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20"
          />
          <button
            type="button"
            onClick={() => setShowPassword((prev) => !prev)}
            aria-label={showPassword ? "Sembunyikan kata sandi" : "Lihat kata sandi"}
            className="absolute right-1.5 top-1/2 -translate-y-1/2 flex h-10 w-10 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-700"
          >
            {showPassword ? (
              <EyeOff className="h-5 w-5" />
            ) : (
              <Eye className="h-5 w-5" />
            )}
          </button>
        </div>
        {renderFieldError("password") ?? (
          <p className="text-xs text-slate-500">Gunakan minimal 8 karakter.</p>
        )}
      </div>

      <button
        type="submit"
        disabled={isSubmitting}
        className="flex w-full min-h-[48px] items-center justify-center gap-2 rounded-xl bg-emerald-600 px-5 py-3 text-base font-semibold text-white shadow-sm transition hover:bg-emerald-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-500"
      >
        {isSubmitting ? (
          <>
            <Loader2 className="h-5 w-5 animate-spin" />
            <span>Mendaftarkan usaha...</span>
          </>
        ) : (
          <>
            <UserPlus className="h-5 w-5" />
            <span>Daftar & Mulai Usaha</span>
          </>
        )}
      </button>

      <p className="text-center text-sm text-slate-600">
        Sudah punya akun?{" "}
        <Link
          href="/login"
          className="font-semibold text-emerald-700 hover:text-emerald-800 hover:underline"
        >
          Masuk di sini
        </Link>
      </p>
    </form>
  );
}