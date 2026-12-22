import { CheckCircle2, Store } from "lucide-react";
import { redirect } from "next/navigation";
import { RegisterForm } from "@/components/auth/register-form";
import { getSession } from "@/lib/auth/session";

export const dynamic = "force-dynamic";

const SETUP_HIGHLIGHTS = [
  "Outlet utama otomatis siap dipakai",
  "Satuan dasar (pcs, porsi, kg, liter) langsung tersedia",
  "Metode bayar Tunai, QRIS, dan Transfer Bank langsung aktif",
  "Kelola peran Pemilik, Manajer, dan Kasir dengan aman",
];

export default async function RegisterPage() {
  const session = await getSession();
  if (session) {
    redirect("/dashboard");
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-8 sm:px-6 lg:px-8">
      <div className="grid w-full max-w-5xl grid-cols-1 gap-8 lg:grid-cols-12 lg:items-center">
        <div className="space-y-6 lg:col-span-5">
          <div className="inline-flex items-center gap-3">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-600 text-white shadow-sm">
              <Store className="h-6 w-6" />
            </div>
            <div>
              <p className="text-lg font-bold text-slate-900">KasirUMKM</p>
              <p className="text-xs font-medium text-emerald-700">
                Sistem POS Usaha Indonesia
              </p>
            </div>
          </div>

          <div className="space-y-3">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              Daftarkan usaha Anda dalam 1 menit
            </h1>
            <p className="text-sm leading-relaxed text-slate-600 sm:text-base">
              Dirancang khusus untuk toko retail, kuliner, jasa, hingga produk
              segar di Indonesia.
            </p>
          </div>

          <ul className="space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            {SETUP_HIGHLIGHTS.map((highlight) => (
              <li
                key={highlight}
                className="flex items-start gap-2.5 text-sm text-slate-700"
              >
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                <span>{highlight}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="lg:col-span-7">
          <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8">
            <div className="mb-6">
              <h2 className="text-xl font-semibold text-slate-900">
                Buat Akun Usaha Baru
              </h2>
              <p className="mt-1 text-sm text-slate-600">
                Lengkapi informasi usaha dan akun pemilik di bawah ini.
              </p>
            </div>
            <RegisterForm />
          </div>
        </div>
      </div>
    </main>
  );
}