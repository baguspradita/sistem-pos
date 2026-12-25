import { ArrowLeft, Lock } from "lucide-react";
import Link from "next/link";
import { StateCard } from "@/components/ui/state-card";

interface ForbiddenViewProps {
  title?: string;
  description?: string;
}

export function ForbiddenView({
  title = "Akses Ditolak (403)",
  description = "Halaman ini hanya dapat diakses oleh Pemilik usaha.",
}: ForbiddenViewProps) {
  return (
    <StateCard
      tone="warning"
      icon={<Lock className="size-5" strokeWidth={1.75} />}
      title={title}
      description={description}
      className="mx-auto max-w-lg"
      actions={
        <Link
          href="/dashboard"
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
        >
          <ArrowLeft className="size-4" strokeWidth={1.75} />
          <span>Kembali ke Beranda</span>
        </Link>
      }
    />
  );
}