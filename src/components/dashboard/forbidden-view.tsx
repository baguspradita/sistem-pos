/**
 * @file Komponen tampilan akses ditolak (HTTP 403) untuk halaman dashboard.
 *
 * File ini tidak memakai `"use client"`, sehingga dapat dirender langsung
 * sebagai **Server Component** maupun diimpor oleh komponen lain tanpa menambah
 * ukuran JavaScript di browser. Komponen ini dipakai ketika pengguna sudah
 * login, tetapi perannya (`role`) tidak memiliki izin untuk membuka halaman
 * tertentu (contoh: kasir mencoba membuka halaman khusus Pemilik usaha).
 */
import { ArrowLeft, Lock } from "lucide-react";
import Link from "next/link";
import { StateCard } from "@/components/ui/state-card";

/**
 * Props untuk mengatur teks pesan pada komponen {@link ForbiddenView}.
 */
interface ForbiddenViewProps {
  /** Judul utama kartu peringatan. Jika dikosongkan, memakai teks bawaan 403. */
  title?: string;
  /** Penjelasan alasan akses ditolak bagi pengguna. */
  description?: string;
}

/**
 * Menampilkan kartu peringatan akses ditolak beserta tombol kembali ke Beranda.
 *
 * @param props - Judul dan deskripsi opsional untuk menyesuaikan konteks halaman.
 * @param props.title - Judul peringatan (bawaan: `"Akses Ditolak (403)"`).
 * @param props.description - Penjelasan hak akses (bawaan: khusus Pemilik usaha).
 * @returns Elemen kartu `StateCard` bernada peringatan dengan tautan ke `/dashboard`.
 */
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
        // Menggunakan `<Link>` dari Next.js agar navigasi kembali ke `/dashboard`
        // berlangsung cepat secara client-side tanpa memuat ulang seluruh halaman.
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