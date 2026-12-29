/**
 * @file login/page.tsx
 * Halaman masuk (`/login`) pada Next.js 16 App Router (Server Component).
 *
 * Tugas Server Component ini:
 * - Memeriksa sesi aktif di server agar pengguna yang sudah masuk langsung diarahkan ke `/dashboard`.
 * - Mengecek status pendaftaran usaha (`isRegistrationOpen()`) dari database/config server,
 *   lalu meneruskannya sebagai prop ke Client Component `<LoginForm />`.
 */
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/auth/login-form";
import { BrandLogoMark } from "@/components/ui/brand-logo-mark";
import { getSession } from "@/lib/auth/session";
import { APP_NAME, APP_TAGLINE } from "@/lib/constants/brand";
import { isRegistrationOpen } from "@/services/auth.service";

/**
 * Wajib dirender per request karena status sesi pengguna dan ketersediaan pendaftaran
 * dapat berubah setiap saat saat aplikasi berjalan.
 */
export const dynamic = "force-dynamic";

/** Ringkasan fitur operasional singkat yang ditampilkan pada panel samping layar desktop. */
const OPERATIONAL_HIGHLIGHTS = [
  { value: "58/80 mm", label: "Cetak struk thermal" },
  { value: "2 Peran", label: "Pemilik & Kasir" },
  { value: "Permanen", label: "Riwayat stok & audit" },
];

/**
 * Komponen halaman login.
 * Berjalan secara `async` di server untuk memeriksa cookie sesi dan status pendaftaran
 * sebelum mengirim HTML ke browser.
 */
export default async function LoginPage() {
  const session = await getSession();
  if (session) {
    redirect("/dashboard");
  }

  // Pada mode 1 toko yang sudah memiliki tenant, nilai ini `false` sehingga tautan daftar disembunyikan.
  const registrationOpen = await isRegistrationOpen();

  return (
    <div className="flex min-h-screen flex-col bg-background lg:grid lg:grid-cols-12">
      {/* Header ringkas khusus layar mobile/tablet karena panel samping disembunyikan di bawah breakpoint `lg` */}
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
          Masuk ke akun usaha
        </p>
        <p className="mt-1 text-sm text-dark-panel-text">
          Catat penjualan cepat, pantau stok dan shift.
        </p>
      </header>

      {/* Panel informasi merek khusus desktop (5 dari 12 kolom grid) */}
      <aside
        aria-label={`Ringkasan ${APP_NAME}`}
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
            Catat penjualan cepat, pantau stok dan shift.
          </p>
          <p className="mt-4 max-w-md text-sm leading-relaxed text-dark-panel-text">
            Kelola kasir harian, riwayat transaksi, stok outlet, dan laporan
            usaha UMKM dalam satu sistem yang rapi.
          </p>

          <div className="my-8 border-t border-dark-panel-border" />

          <dl className="grid grid-cols-3 gap-4">
            {OPERATIONAL_HIGHLIGHTS.map((item) => (
              <div key={item.value} className="min-w-0">
                <dt className="font-mono text-sm font-bold text-dark-panel-accent">
                  {item.value}
                </dt>
                <dd className="mt-1 text-xs leading-snug text-dark-panel-text">
                  {item.label}
                </dd>
              </div>
            ))}
          </dl>
        </div>

        <p className="text-xs text-dark-panel-muted">
          {APP_NAME} · {APP_TAGLINE}
        </p>
      </aside>

      {/* Area utama berisi kartu form login interaktif (Client Component) */}
      <main className="flex min-w-0 flex-1 items-center justify-center px-4 py-8 sm:px-8 lg:col-span-7 lg:px-12">
        <div className="w-full max-w-md rounded-2xl border border-border bg-card p-6 sm:p-8">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            Masuk ke {APP_NAME}
          </h1>
          <p className="mt-1.5 text-sm text-ink-secondary">
            Masukkan email dan kata sandi akun usaha Anda.
          </p>

          <div className="mt-6">
            {/* Oper hasil cek server `registrationOpen` sebagai prop awal ke komponen klien */}
            <LoginForm registrationOpen={registrationOpen} />
          </div>
        </div>
      </main>
    </div>
  );
}