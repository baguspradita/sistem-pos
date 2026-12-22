import { ArrowLeft, ShieldAlert } from "lucide-react";
import Link from "next/link";

interface ForbiddenViewProps {
  title?: string;
  description?: string;
}

export function ForbiddenView({
  title = "Akses Ditolak (403)",
  description = "Halaman ini hanya dapat diakses oleh Pemilik usaha.",
}: ForbiddenViewProps) {
  return (
    <div className="mx-auto max-w-lg rounded-2xl border border-rose-200 bg-white p-8 text-center shadow-sm">
      <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-rose-50 text-rose-600">
        <ShieldAlert className="h-7 w-7" />
      </div>
      <h1 className="text-xl font-bold text-slate-900">{title}</h1>
      <p className="mt-2 text-sm text-slate-600">{description}</p>
      <div className="mt-6">
        <Link
          href="/dashboard"
          className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Kembali ke Beranda</span>
        </Link>
      </div>
    </div>
  );
}