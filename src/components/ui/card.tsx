/**
 * @file Kumpulan komponen tata letak kartu `Card` bergaya shadcn/ui.
 *
 * Semua komponen di sini hanya membungkus elemen `<div>` dengan kelas Tailwind CSS
 * dan variabel `--card-spacing`, tanpa state JavaScript, sehingga aman dirender di
 * Server Component maupun Client Component.
 */
import * as React from "react"
import { cn } from "cn"

/**
 * Wadah utama kartu yang mengatur jarak dalam otomatis lewat variabel `--card-spacing`.
 *
 * @param props - Props standar `<div>` ditambah opsi `size`.
 * @param props.className - Kelas CSS tambahan yang digabung lewat `cn()`.
 * @param props.size - Kerapatan padding kartu: `"default"` atau `"sm"` (bawaan: `"default"`).
 * @returns Elemen `<div>` kartu dengan `data-slot="card"`.
 */
function Card({
  className,
  size = "default",
  ...props
}: React.ComponentProps<"div"> & { size?: "default" | "sm" }) {
  return (
    <div
      data-slot="card"
      data-size={size}
      className={cn(
        "group/card flex flex-col gap-(--card-spacing) overflow-hidden rounded-xl bg-card py-(--card-spacing) text-sm text-card-foreground ring-1 ring-foreground/10 [--card-spacing:--spacing(4)] has-data-[slot=card-footer]:pb-0 has-[>img:first-child]:pt-0 data-[size=sm]:[--card-spacing:--spacing(3)] data-[size=sm]:has-data-[slot=card-footer]:pb-0 *:[img:first-child]:rounded-t-xl *:[img:last-child]:rounded-b-xl",
        className
      )}
      {...props}
    />
  )
}

/**
 * Bagian kepala kartu untuk judul, deskripsi, dan aksi kanan opsional (`CardAction`).
 *
 * @param props - Props standar elemen `<div>`.
 * @returns Elemen `<div>` header dengan tata letak grid otomatis.
 */
function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "group/card-header @container/card-header grid auto-rows-min items-start gap-1 rounded-t-xl px-(--card-spacing) has-data-[slot=card-action]:grid-cols-[1fr_auto] has-data-[slot=card-description]:grid-rows-[auto_auto] [.border-b]:pb-(--card-spacing)",
        className
      )}
      {...props}
    />
  )
}

/**
 * Judul utama pada bagian header {@link Card}.
 *
 * Ukuran teks otomatis mengecil ketika `Card` memakai `size="sm"`.
 *
 * @param props - Props standar elemen `<div>`.
 * @returns Elemen `<div>` judul dengan `data-slot="card-title"`.
 */
function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-title"
      className={cn(
        "font-heading text-base leading-snug font-medium group-data-[size=sm]/card:text-sm",
        className
      )}
      {...props}
    />
  )
}

/**
 * Teks keterangan singkat di bawah {@link CardTitle}.
 *
 * @param props - Props standar elemen `<div>`.
 * @returns Elemen `<div>` deskripsi dengan warna `text-muted-foreground`.
 */
function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

/**
 * Slot aksi (misalnya tombol atau menu) di pojok kanan atas {@link CardHeader}.
 *
 * @param props - Props standar elemen `<div>`.
 * @returns Elemen `<div>` aksi yang sejajar di kolom kedua grid header.
 */
function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn(
        "col-start-2 row-span-2 row-start-1 self-start justify-self-end",
        className
      )}
      {...props}
    />
  )
}

/**
 * Area isi utama kartu yang diberi padding horizontal sesuai `--card-spacing`.
 *
 * @param props - Props standar elemen `<div>`.
 * @returns Elemen `<div>` konten dengan `data-slot="card-content"`.
 */
function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("px-(--card-spacing)", className)}
      {...props}
    />
  )
}

/**
 * Bagian bawah kartu untuk ringkasan atau tombol aksi dengan batas atas (`border-t`).
 *
 * @param props - Props standar elemen `<div>`.
 * @returns Elemen `<div>` footer dengan latar belakang lembut (`bg-muted/50`).
 */
function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "flex items-center rounded-b-xl border-t bg-muted/50 p-(--card-spacing)",
        className
      )}
      {...props}
    />
  )
}

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
}
