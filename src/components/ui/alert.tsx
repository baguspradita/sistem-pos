/**
 * @file Komponen notifikasi/peringatan `Alert` bergaya shadcn/ui berbasis CVA.
 *
 * File ini tidak memakai `"use client"`, sehingga dapat dipakai langsung di
 * Server Component maupun Client Component. Komponen menyediakan wadah pesan
 * informasi, sukses, peringatan, atau error lengkap dengan judul, deskripsi,
 * aksi opsional, serta pemilihan atribut `role` ARIA secara otomatis.
 */
import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

/**
 * Definisi kelas Tailwind CSS berbasis `cva` (Class Variance Authority) untuk
 * setiap variasi tampilan komponen {@link Alert}.
 *
 * - `default` / `info`: informasi netral dengan aksen warna utama.
 * - `warning`: peringatan bernuansa kuning/amber.
 * - `destructive`: pesan error atau bahaya bernuansa merah/rose.
 * - `success`: pesan keberhasilan bernuansa hijau/emerald.
 */
const alertVariants = cva(
  "group/alert relative grid w-full gap-1 rounded-xl border px-4 py-3 text-left text-sm has-data-[slot=alert-action]:relative has-data-[slot=alert-action]:pr-18 has-[>svg]:grid-cols-[auto_1fr] has-[>svg]:gap-x-3 *:[svg]:row-span-2 *:[svg]:translate-y-0.5 *:[svg]:text-current *:[svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "border-border bg-secondary text-foreground [&>svg]:text-primary",
        info: "border-border bg-secondary text-foreground [&>svg]:text-primary",
        warning:
          "border-amber-700/60 bg-amber-50 text-amber-950 [&>svg]:text-amber-800 *:data-[slot=alert-description]:text-amber-950",
        destructive:
          "border-rose-700/60 bg-rose-50 text-rose-950 [&>svg]:text-rose-700 *:data-[slot=alert-description]:text-rose-950",
        success:
          "border-emerald-800/50 bg-emerald-50 text-emerald-950 [&>svg]:text-emerald-800 *:data-[slot=alert-description]:text-emerald-950",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

/**
 * Menampilkan wadah pesan alert dengan `role` aksesibilitas otomatis.
 *
 * Jika prop `role` tidak dikirim, komponen menetapkan `"alert"` untuk varian
 * `destructive` dan `warning` (dibacakan segera oleh pembaca layar), serta
 * `"status"` untuk varian lain (dibacakan saat jeda pembaca layar).
 *
 * @param props - Props standar elemen `<div>` ditambah `variant` dan `role`.
 * @param props.className - Kelas CSS tambahan yang digabung lewat `cn()`.
 * @param props.variant - Variasi warna alert (bawaan: `"default"`).
 * @param props.role - Override atribut ARIA `role` jika diperlukan.
 * @returns Elemen `<div>` alert dengan atribut `data-slot="alert"` dan `role`.
 */
function Alert({
  className,
  variant,
  role,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  // Pakai operator nullish coalescing (`??`) agar `role` dari pemanggil selalu
  // diprioritaskan; tanpa itu, tentukan tingkat urgensi berdasarkan `variant`.
  const resolvedRole =
    role ??
    (variant === "destructive" || variant === "warning" ? "alert" : "status")

  return (
    <div
      data-slot="alert"
      role={resolvedRole}
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  )
}

/**
 * Judul singkat di dalam komponen {@link Alert}.
 *
 * Otomatis bergeser ke kolom kedua grid jika `Alert` memiliki ikon `<svg>`.
 *
 * @param props - Props standar elemen `<div>`.
 * @returns Elemen `<div>` judul dengan `data-slot="alert-title"`.
 */
function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        "font-medium group-has-[>svg]/alert:col-start-2 [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

/**
 * Teks penjelasan detail di bawah judul pada komponen {@link Alert}.
 *
 * @param props - Props standar elemen `<div>`.
 * @returns Elemen `<div>` deskripsi dengan `data-slot="alert-description"`.
 */
function AlertDescription({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "text-sm text-balance text-ink-secondary md:text-pretty [&_a]:underline [&_a]:underline-offset-3 [&_a]:hover:text-foreground [&_p:not(:last-child)]:mb-4",
        className
      )}
      {...props}
    />
  )
}

/**
 * Area aksi (misalnya tombol tutup atau tautan tindakan) di pojok kanan atas
 * komponen {@link Alert}.
 *
 * @param props - Props standar elemen `<div>`.
 * @returns Elemen `<div>` aksi dengan `data-slot="alert-action"`.
 */
function AlertAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-action"
      className={cn("absolute top-2 right-2", className)}
      {...props}
    />
  )
}

export { Alert, AlertTitle, AlertDescription, AlertAction }
