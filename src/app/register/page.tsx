/**
 * @file register/page.tsx
 * Halaman pendaftaran usaha baru (`/register`) pada Next.js 16 App Router (Server Component).
 *
 * Tugas Server Component ini:
 * - Mengarahkan pengguna ke `/dashboard` bila sudah memiliki sesi login aktif.
 * - Menjaga akses registrasi menggunakan `isRegistrationOpen()`: pada mode 1 toko
 *   (*single-tenant*), halaman akan menampilkan pesan penutupan jika toko pertama sudah terdaftar.
 * - Jika pendaftaran terbuka, merender tata letak info setup awal beserta Client Component `<RegisterForm />`.
 */
import { Lock } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { RegisterForm } from "@/components/auth/register-form";
import { BrandLogoMark } from "@/components/ui/brand-logo-mark";
import { buttonVariants } from "@/components/ui/button";
import { StateCard } from "@/components/ui/state-card";
import { getSession } from "@/lib/auth/session";
import { APP_NAME, APP_TAGLINE } from "@/lib/constants/brand";
import { isRegistrationOpen } from "@/services/auth.service";

/**
 * Halaman harus dirender dinamis pada setiap request karena status sesi dan
 * apakah sudah ada tenant di database dicek langsung saat request masuk.
 */
export const dynamic = "force-dynamic";

/** Daftar ringkas tahapan setup otomatis yang dijelaskan pada panel samping desktop. */
const SETUP_STEPS = [
  {
    step: "1",
    title: "Akun toko langsung siap",
    description: "Toko, kasir, dan pengaturan dasar dibuat otomatis.",
  },
  {
    step: "2",
    title: "Satuan & metode bayar bawaan",
    description: "Pcs, porsi, kg, Tunai, QRIS, dan Transfer tersedia.",
  },
  {
    step: "3",
    title: "Akun Pemilik siap kelola tim",
    description: "Tambah Kasir kapan saja dari dasbor.",
  },
];

/**
 * Komponen halaman registrasi usaha baru dan pembuatan akun Pemilik pertama.
 */
export default async function RegisterPage() {
  const session = await getSession();
  if (session) {
    redirect("/dashboard");
  }

  // Penjaga sisi server: mencegah form tampil saat mode 1 toko sudah memiliki tenant terdaftar.
  // Validasi serupa juga tetap ditegakkan di API `/api/auth/register` agar tidak bisa dilewati lewat request langsung.
  const registrationOpen = await isRegistrationOpen();
  if (!registrationOpen) {
    return (
      <main className="flex min-h-screen min-w-0 items-center justify-center bg-background px-4 py-8 sm:px-8">
        <div className="w-full max-w-md space-y-6">
          <div className="flex items-center justify-center gap-3">
            <BrandLogoMark
              size="md"
              className="border border-primary-border/40"
            />
            <span className="text-lg font-bold tracking-tight text-foreground">
              {APP_NAME}
            </span>
          </div>
          {/* Kartu informasi penutupan pendaftaran beserta tautan kembali ke login */}
          <StateCard
            tone="warning"
            icon={<Lock className="size-5" strokeWidth={1.75} />}
            title="Pendaftaran Usaha Ditutup"
            description="Sistem ini berjalan pada mode 1 toko dan akun pemilik sudah terdaftar. Hubungi pemilik toko untuk menambahkan akun staf."
            actions={
              <Link
                href="/login"
                className={buttonVariants({ size: "default" })}
              >
                Kembali ke Halaman Masuk
              </Link>
            }
          />
        </div>
      </main>
    );
  }

  return (
    <div className="flex min-h-screen flex-col bg-background lg:grid lg:grid-cols-12">
      {/* Header ringkas khusus mobile/tablet ketika panel samping disembunyikan */}
      <header className="bg-foreground px-5 py-6 text-white lg:hidden">
        <div className="flex items-center gap-3">
          <BrandLogoMark
            size="md"
            className="border border-primary-border/40"
          />
          <span className="text-base font-bold tracking-tight text-white">
            {APP_NAME}
          </span>
        </div>
        <p className="mt-4 text-xl font-bold tracking-tight text-white">
          Daftar Usaha Baru
        </p>
        <p className="mt-1 text-sm text-dark-panel-text">
          Struktur dasar outlet langsung siap dipakai.
        </p>
      </header>

      {/* Panel langkah setup otomatis khusus layar desktop */}
      <aside
        aria-label="Langkah setup usaha"
        className="hidden min-w-0 bg-foreground px-10 py-12 text-white lg:col-span-5 lg:flex lg:flex-col lg:justify-between xl:px-14"
      >
        <div className="flex items-center gap-3">
          <BrandLogoMark
            size="md"
            className="border border-primary-border/40"
          />
          <span className="text-lg font-bold tracking-tight text-white">
            {APP_NAME}
          </span>
        </div>

        <div className="my-12">
          <p className="text-3xl font-bold leading-tight tracking-tight text-white xl:text-4xl">
            Setup awal usaha dibuat otomatis.
          </p>
          <p className="mt-3 max-w-md text-sm leading-relaxed text-dark-panel-text">
            Begitu akun dibuat, struktur dasar outlet langsung siap dipakai
            untuk mulai mencatat penjualan.
          </p>

          <ol className="mt-8 space-y-4">
            {SETUP_STEPS.map((item) => (
              <li key={item.step} className="flex items-start gap-3">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary text-xs font-bold text-white">
                  {item.step}
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white">
                    {item.title}
                  </p>
                  <p className="mt-0.5 text-xs leading-relaxed text-dark-panel-text">
                    {item.description}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>

        <p className="text-xs text-dark-panel-muted">
          {APP_NAME} · {APP_TAGLINE}
        </p>
      </aside>

      {/* Area utama berisi kartu form registrasi interaktif (Client Component) */}
      <main className="flex min-w-0 flex-1 items-center justify-center px-4 py-8 sm:px-8 lg:col-span-7 lg:px-12">
        <div className="w-full max-w-lg rounded-2xl border border-border bg-card p-6 sm:p-8">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            Daftar Usaha Baru
          </h1>
          <p className="mt-1.5 text-sm text-ink-secondary">
            Isi profil singkat usaha Anda untuk membuat akun Pemilik.
          </p>

          <div className="mt-6">
            <RegisterForm />
          </div>
        </div>
      </main>
    </div>
  );
}