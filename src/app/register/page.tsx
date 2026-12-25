import { redirect } from "next/navigation";
import { RegisterForm } from "@/components/auth/register-form";
import { BrandLogoMark } from "@/components/ui/brand-logo-mark";
import { getSession } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

const SETUP_STEPS = [
  {
    step: "1",
    title: "Outlet utama otomatis aktif",
    description: "Outlet pusat siap menerima shift dan transaksi.",
  },
  {
    step: "2",
    title: "Satuan & metode bayar bawaan",
    description: "Pcs, porsi, kg, Tunai, QRIS, dan Transfer tersedia.",
  },
  {
    step: "3",
    title: "Akun Pemilik siap kelola tim",
    description: "Tambah Manajer dan Kasir kapan saja dari dasbor.",
  },
];

export default async function RegisterPage() {
  const session = await getSession();
  if (session) {
    redirect("/dashboard");
  }

  return (
    <div className="flex min-h-screen flex-col bg-background lg:grid lg:grid-cols-12">
      <header className="bg-foreground px-5 py-6 text-white lg:hidden">
        <div className="flex items-center gap-3">
          <BrandLogoMark
            size="md"
            className="border border-primary-border/40"
          />
          <span className="text-base font-bold tracking-tight text-white">
            KasirUMKM
          </span>
        </div>
        <p className="mt-4 text-xl font-bold tracking-tight text-white">
          Daftar Usaha Baru
        </p>
        <p className="mt-1 text-sm text-[#CBD5E1]">
          Struktur dasar outlet langsung siap dipakai.
        </p>
      </header>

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
            KasirUMKM
          </span>
        </div>

        <div className="my-12">
          <p className="text-3xl font-bold leading-tight tracking-tight text-white xl:text-4xl">
            Setup awal usaha dibuat otomatis.
          </p>
          <p className="mt-3 max-w-md text-sm leading-relaxed text-[#CBD5E1]">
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
                  <p className="mt-0.5 text-xs leading-relaxed text-[#CBD5E1]">
                    {item.description}
                  </p>
                </div>
              </li>
            ))}
          </ol>
        </div>

        <p className="text-xs text-[#94A3B8]">
          KasirUMKM · Sistem POS Multi-Tenant
        </p>
      </aside>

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