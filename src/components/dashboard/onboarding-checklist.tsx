"use client";

import {
  AlertCircle,
  ArrowRight,
  Check,
  CheckCircle2,
  Circle,
  Loader2,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { OnboardingChecklistStatus } from "@/services/tenant.service";

interface OnboardingChecklistProps {
  status: OnboardingChecklistStatus;
  isOwner: boolean;
  canManageCatalog: boolean;
  canOperatePos: boolean;
}

export function OnboardingChecklist({
  status,
  isOwner,
  canManageCatalog,
  canOperatePos,
}: OnboardingChecklistProps) {
  const router = useRouter();
  const [isUpdating, setIsUpdating] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const steps = [
    {
      id: "account",
      title: "Akun usaha & outlet utama dibuat",
      description:
        "Outlet Utama, satuan dasar (pcs, porsi, kg, liter), dan metode bayar Tunai, QRIS, serta Transfer Bank telah disiapkan.",
      done: status.accountCreated,
      href: null as string | null,
      ctaLabel: null as string | null,
    },
    {
      id: "catalog",
      title: "Tambah produk atau jasa (manual / impor CSV)",
      description:
        status.itemCount > 0
          ? `${status.itemCount} item aktif sudah tersedia di katalog usaha Anda.`
          : "Tambahkan minimal satu produk atau jasa secara manual atau lewat impor CSV agar siap dijual di kasir.",
      done: status.itemCount > 0,
      href: canManageCatalog ? "/dashboard/catalog" : null,
      ctaLabel: "Kelola Katalog",
    },
    {
      id: "profile",
      title: "Lengkapi profil usaha & pengaturan struk",
      description:
        "Tambahkan nomor telepon, alamat, lebar kertas struk (58mm/80mm), dan header/footer struk.",
      done: status.profileConfigured,
      href: isOwner ? "/dashboard/settings" : null,
      ctaLabel: "Buka Pengaturan",
    },
    {
      id: "staff",
      title: "Tambah staf kasir atau manajer",
      description:
        status.staffCount > 0
          ? `${status.staffCount} staf telah terdaftar di usaha Anda.`
          : "Buat akun Kasir atau Manajer agar staf dapat masuk dengan perannya masing-masing.",
      done: status.staffAdded,
      href: isOwner ? "/dashboard/users" : null,
      ctaLabel: "Kelola Pengguna",
    },
    {
      id: "first-sale",
      title: "Coba transaksi pertama di Kasir",
      description:
        status.saleCount > 0
          ? `${status.saleCount} transaksi selesai telah tercatat di sistem.`
          : "Lakukan satu transaksi uji coba di layar Kasir untuk memastikan alur bayar dan struk berjalan lancar.",
      done: status.saleCount > 0,
      href: canOperatePos ? "/pos" : null,
      ctaLabel: "Buka Kasir",
    },
  ];

  const completedCount = steps.filter((step) => step.done).length;
  const progressPercentage = Math.round((completedCount / steps.length) * 100);

  async function handleToggleOnboarding() {
    if (isUpdating) {
      return;
    }

    setIsUpdating(true);
    setErrorMessage(null);
    try {
      const response = await fetch("/api/tenant/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          onboardingCompleted: !status.onboardingCompleted,
        }),
      });

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as {
          error?: string;
        };
        setErrorMessage(
          payload.error ?? "Gagal memperbarui status persiapan usaha.",
        );
        return;
      }

      router.refresh();
    } catch {
      setErrorMessage("Tidak dapat terhubung ke server.");
    } finally {
      setIsUpdating(false);
    }
  }

  return (
    <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <div className="flex min-w-0 flex-col gap-4 border-b border-slate-100 pb-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold text-slate-900">
              Panduan Persiapan Usaha
            </h2>
            {status.onboardingCompleted ? (
              <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-800">
                Selesai
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-sm text-slate-600">
            Ikuti 5 langkah berikut agar usaha Anda siap melayani transaksi.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800 tabular-nums">
            {completedCount} / {steps.length} selesai
          </span>
          {isOwner ? (
            <button
              type="button"
              onClick={handleToggleOnboarding}
              disabled={isUpdating}
              className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 ${
                status.onboardingCompleted
                  ? "border border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
                  : "bg-emerald-700 text-white hover:bg-emerald-800"
              } disabled:cursor-not-allowed disabled:opacity-60`}
            >
              {isUpdating ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Check className="h-4 w-4" />
              )}
              <span>
                {status.onboardingCompleted
                  ? "Buka Kembali Panduan"
                  : "Tandai Persiapan Selesai"}
              </span>
            </button>
          ) : null}
        </div>
      </div>

      <div
        role="progressbar"
        aria-label="Progres persiapan usaha"
        aria-valuenow={completedCount}
        aria-valuemin={0}
        aria-valuemax={steps.length}
        className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-slate-100"
      >
        <div
          className="h-full rounded-full bg-emerald-700 transition-all duration-300"
          style={{ width: `${progressPercentage}%` }}
        />
      </div>

      {!status.onboardingCompleted && status.itemCount === 0 ? (
        <Alert className="mt-4 border-amber-200 bg-amber-50 text-amber-900">
          <AlertCircle className="h-4 w-4 text-amber-700" />
          <AlertTitle className="font-semibold text-amber-900">
            Katalog masih kosong
          </AlertTitle>
          <AlertDescription className="text-amber-800">
            Disarankan menambahkan minimal satu produk atau jasa terlebih dahulu
            sebelum menandai persiapan selesai agar kasir langsung bisa
            mencatat transaksi.
          </AlertDescription>
        </Alert>
      ) : null}

      {errorMessage ? (
        <Alert variant="destructive" className="mt-4">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Gagal menyimpan status</AlertTitle>
          <AlertDescription>{errorMessage}</AlertDescription>
        </Alert>
      ) : null}

      <ul className="mt-5 divide-y divide-slate-100">
        {steps.map((step, index) => (
          <li
            key={step.id}
            className="flex min-w-0 flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex min-w-0 items-start gap-3">
              {step.done ? (
                <CheckCircle2
                  aria-hidden="true"
                  className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700"
                />
              ) : (
                <Circle
                  aria-hidden="true"
                  className="mt-0.5 h-5 w-5 shrink-0 text-slate-400"
                />
              )}
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900">
                  <span className="mr-1.5 tabular-nums text-slate-500">
                    {index + 1}.
                  </span>
                  {step.title}
                </p>
                <p className="mt-0.5 text-sm text-slate-600">
                  {step.description}
                </p>
              </div>
            </div>

            {step.href && step.ctaLabel ? (
              <Link
                href={step.href}
                className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-slate-50 px-4 py-2 text-sm font-semibold text-slate-800 transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2"
              >
                <span>{step.ctaLabel}</span>
                <ArrowRight className="h-4 w-4" />
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}