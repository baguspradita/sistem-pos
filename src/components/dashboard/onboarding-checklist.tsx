"use client";

import {
  AlertCircle,
  AlertTriangle,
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
import { Badge } from "@/components/ui/badge";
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
    <section
      aria-label="Checklist persiapan usaha"
      className="min-w-0 rounded-xl border border-border bg-card p-5"
    >
      <div className="space-y-3 border-b border-border pb-4">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-bold text-foreground">
              Checklist Persiapan Usaha
            </h2>
            {status.onboardingCompleted ? (
              <Badge variant="success">
                <Check className="size-3" strokeWidth={2} />
                <span>Selesai</span>
              </Badge>
            ) : null}
          </div>
          <p className="text-sm text-ink-secondary">
            Ikuti 5 langkah berikut agar usaha Anda siap melayani transaksi.
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <span className="shrink-0 rounded-full bg-primary-soft px-3 py-1 text-xs font-semibold text-primary tabular-nums">
            {completedCount} / {steps.length} selesai
          </span>
          {isOwner ? (
            <button
              type="button"
              onClick={handleToggleOnboarding}
              disabled={isUpdating}
              className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${
                status.onboardingCompleted
                  ? "border border-control-border bg-card text-foreground hover:bg-secondary"
                  : "bg-primary text-primary-foreground hover:bg-primary-hover"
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
        className="mt-4 h-2.5 w-full overflow-hidden rounded-full bg-secondary"
      >
        <div
          className="h-full rounded-full bg-primary transition-all duration-300"
          style={{ width: `${progressPercentage}%` }}
        />
      </div>

      {!status.onboardingCompleted && status.itemCount === 0 ? (
        <Alert variant="warning" className="mt-4 min-w-0">
          <AlertTriangle className="size-4" strokeWidth={1.75} />
          <AlertTitle>Katalog masih kosong</AlertTitle>
          <AlertDescription>
            Disarankan menambahkan minimal satu produk atau jasa terlebih dahulu
            sebelum menandai persiapan selesai agar kasir langsung bisa
            mencatat transaksi.
          </AlertDescription>
        </Alert>
      ) : null}

      {errorMessage ? (
        <Alert variant="destructive" className="mt-4 min-w-0">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Gagal menyimpan status</AlertTitle>
          <AlertDescription>{errorMessage}</AlertDescription>
        </Alert>
      ) : null}

      <ul className="mt-5 divide-y divide-border">
        {steps.map((step, index) => (
          <li
            key={step.id}
            className="flex min-w-0 flex-col gap-3 py-3.5 first:pt-0 last:pb-0 xl:flex-row xl:items-center xl:justify-between"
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
                  className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground"
                />
              )}
              <div className="min-w-0">
                <p className="text-sm font-semibold text-foreground">
                  <span className="mr-1.5 tabular-nums text-muted-foreground">
                    {index + 1}.
                  </span>
                  {step.title}
                </p>
                <p className="mt-0.5 text-sm text-ink-secondary">
                  {step.description}
                </p>
              </div>
            </div>

            {step.href && step.ctaLabel ? (
              <Link
                href={step.href}
                className="inline-flex min-h-11 w-fit shrink-0 items-center justify-center gap-1.5 rounded-lg border border-control-border bg-secondary px-3.5 py-2 text-sm font-semibold text-foreground transition hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary sm:ml-8 xl:ml-0"
              >
                <span>{step.ctaLabel}</span>
                <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0" />
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}