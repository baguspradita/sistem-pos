/**
 * @file Komponen kartu status serbaguna (`StateCard`) untuk halaman dashboard dan POS.
 *
 * File ini tidak memakai `"use client"`, sehingga aman dirender sebagai Server
 * Component maupun Client Component. Digunakan untuk menampilkan kondisi data
 * kosong (*empty state*), kegagalan muat/error, peringatan, maupun halaman akses
 * ditolak (contoh: `ForbiddenView` di `src/components/dashboard/forbidden-view.tsx`).
 */
import * as React from "react"
import { cn } from "cn"

/**
 * Nada warna visual untuk latar dan ikon pada {@link StateCard}.
 *
 * - `"neutral"`: kondisi kosong atau informasi biasa.
 * - `"warning"`: peringatan atau akses terbatas.
 * - `"danger"`: error atau kegagalan proses.
 */
type StateCardTone = "neutral" | "warning" | "danger"

/**
 * Pemetaan kelas warna Tailwind untuk kotak ikon sesuai {@link StateCardTone}.
 */
const ICON_TONE_CLASSES: Record<StateCardTone, string> = {
  neutral: "bg-secondary text-ink-secondary",
  warning: "bg-amber-50 text-amber-800",
  danger: "bg-rose-50 text-rose-700",
}

/**
 * Props untuk mengatur isi dan gaya komponen {@link StateCard}.
 */
interface StateCardProps {
  /** Elemen ikon utama yang ditampilkan di bagian atas kartu. */
  icon: React.ReactNode
  /** Nada warna kotak ikon (bawaan: `"neutral"`). */
  tone?: StateCardTone
  /** Judul singkat status yang mudah dipindai pengguna. */
  title: string
  /** Penjelasan lanjutan mengenai kondisi atau langkah yang perlu diambil. */
  description: string
  /** Tombol atau tautan aksi opsional di bawah deskripsi (contoh: Muat Ulang atau Kembali). */
  actions?: React.ReactNode
  /** Kelas Tailwind tambahan untuk menyesuaikan ukuran atau posisi kartu. */
  className?: string
  /** Jika `true`, memakai padding lebih ringkas (`p-6`) dibanding bawaan (`p-8`). */
  compact?: boolean
}

/**
 * Menampilkan kartu kondisi kosong, error, peringatan, atau akses ditolak.
 *
 * Memakai `min-w-0` agar konten tidak memicu overflow horizontal di dalam layout
 * flex yang sempit (seperti layar mobile 375px). Wadah ikon diberi
 * `aria-hidden="true"` karena informasi utama sudah dijelaskan oleh `title` dan `description`.
 *
 * @param props - Pengaturan ikon, nada warna, judul, deskripsi, aksi, dan kerapatan padding.
 * @returns Elemen kartu status yang terpusat dan responsif.
 */
function StateCard({
  icon,
  tone = "neutral",
  title,
  description,
  actions,
  className,
  compact = false,
}: StateCardProps) {
  return (
    <div
      data-slot="state-card"
      data-tone={tone}
      className={cn(
        "flex min-w-0 flex-col items-center justify-center rounded-xl border border-border bg-card text-center",
        compact ? "p-6" : "p-8",
        className
      )}
    >
      <div
        aria-hidden="true"
        className={cn(
          "mb-4 inline-flex size-10 shrink-0 items-center justify-center rounded-[10px] [&_svg:not([class*='size-'])]:size-5",
          ICON_TONE_CLASSES[tone]
        )}
      >
        {icon}
      </div>
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      <p className="mt-1.5 max-w-md text-sm text-ink-secondary">{description}</p>
      {/* Slot aksi hanya dirender jika pemanggil menyediakan tombol/tautan tindak lanjut. */}
      {actions ? (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
          {actions}
        </div>
      ) : null}
    </div>
  )
}

export { StateCard, type StateCardProps, type StateCardTone }
