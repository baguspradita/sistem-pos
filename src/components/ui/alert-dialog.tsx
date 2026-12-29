"use client"

/**
 * @file Komponen dialog konfirmasi kritis `AlertDialog` (shadcn/ui di atas Radix UI).
 *
 * Berbeda dari `Dialog` biasa, `AlertDialog` dipakai untuk aksi berisiko seperti
 * menghapus data atau membatalkan transaksi yang menuntut konfirmasi eksplisit.
 * Karena memakai primitive interaktif `radix-ui`, file ini wajib `"use client"`.
 */
import * as React from "react"
import { cn } from "cn"
import { AlertDialog as AlertDialogPrimitive } from "radix-ui"

import { Button } from "@/components/ui/button"

/**
 * Wadah akar (state controller) untuk membuka dan menutup `AlertDialog`.
 *
 * @param props - Props bawaan `AlertDialogPrimitive.Root` (misalnya `open`, `onOpenChange`).
 * @returns Elemen root Radix `AlertDialog` dengan `data-slot="alert-dialog"`.
 */
function AlertDialog({
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Root>) {
  return <AlertDialogPrimitive.Root data-slot="alert-dialog" {...props} />
}

/**
 * Elemen pemicu (biasanya tombol) untuk membuka {@link AlertDialog}.
 *
 * @param props - Props bawaan `AlertDialogPrimitive.Trigger`.
 * @returns Elemen trigger Radix dengan `data-slot="alert-dialog-trigger"`.
 */
function AlertDialogTrigger({
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Trigger>) {
  return (
    <AlertDialogPrimitive.Trigger data-slot="alert-dialog-trigger" {...props} />
  )
}

/**
 * Portal yang merender konten dialog di luar hierarki DOM induk (biasanya ke
 * `document.body`) agar tidak terpotong oleh `overflow-hidden` atau z-index induk.
 *
 * @param props - Props bawaan `AlertDialogPrimitive.Portal`.
 * @returns Elemen portal Radix dengan `data-slot="alert-dialog-portal"`.
 */
function AlertDialogPortal({
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Portal>) {
  return (
    <AlertDialogPrimitive.Portal data-slot="alert-dialog-portal" {...props} />
  )
}

/**
 * Lapisan latar belakang semi-transparan di belakang kotak dialog.
 *
 * @param props - Props bawaan `AlertDialogPrimitive.Overlay`.
 * @returns Elemen overlay dengan efek blur ringan dan animasi buka/tutup.
 */
function AlertDialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Overlay>) {
  return (
    <AlertDialogPrimitive.Overlay
      data-slot="alert-dialog-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className
      )}
      {...props}
    />
  )
}

/**
 * Kotak konten utama dialog konfirmasi beserta portal dan overlay-nya.
 *
 * @param props - Props bawaan `AlertDialogPrimitive.Content` ditambah `size`.
 * @param props.className - Kelas CSS tambahan untuk kotak dialog.
 * @param props.size - Ukuran lebar dialog: `"default"` atau `"sm"` (bawaan: `"default"`).
 * @returns Portal berisi overlay dan konten dialog yang terpusat di layar.
 */
function AlertDialogContent({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Content> & {
  size?: "default" | "sm"
}) {
  return (
    <AlertDialogPortal>
      <AlertDialogOverlay />
      <AlertDialogPrimitive.Content
        data-slot="alert-dialog-content"
        data-size={size}
        className={cn(
          "group/alert-dialog-content fixed top-1/2 left-1/2 z-50 grid w-full -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl bg-popover p-4 text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none data-[size=default]:max-w-xs data-[size=sm]:max-w-xs data-[size=default]:sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className
        )}
        {...props}
      />
    </AlertDialogPortal>
  )
}

/**
 * Bagian kepala dialog untuk menyusun ikon media, judul, dan deskripsi.
 *
 * @param props - Props standar elemen `<div>`.
 * @returns Elemen `<div>` header dengan tata letak responsif.
 */
function AlertDialogHeader({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-header"
      className={cn(
        "grid grid-rows-[auto_1fr] place-items-center gap-1.5 text-center has-data-[slot=alert-dialog-media]:grid-rows-[auto_auto_1fr] has-data-[slot=alert-dialog-media]:gap-x-4 sm:group-data-[size=default]/alert-dialog-content:place-items-start sm:group-data-[size=default]/alert-dialog-content:text-left sm:group-data-[size=default]/alert-dialog-content:has-data-[slot=alert-dialog-media]:grid-rows-[auto_1fr]",
        className
      )}
      {...props}
    />
  )
}

/**
 * Bagian kaki dialog tempat menempatkan tombol batal dan konfirmasi.
 *
 * Di layar kecil tombol ditumpuk vertikal terbalik (`flex-col-reverse`) agar
 * tombol utama mudah dijangkau ibu jari; di desktop berjajar ke kanan.
 *
 * @param props - Props standar elemen `<div>`.
 * @returns Elemen `<div>` footer dengan garis pemisah atas dan latar lembut.
 */
function AlertDialogFooter({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 group-data-[size=sm]/alert-dialog-content:grid group-data-[size=sm]/alert-dialog-content:grid-cols-2 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    />
  )
}

/**
 * Wadah ikon atau elemen visual kecil di bagian header dialog konfirmasi.
 *
 * @param props - Props standar elemen `<div>`.
 * @returns Elemen `<div>` ikon berukuran 40x40px (`size-10`).
 */
function AlertDialogMedia({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-dialog-media"
      className={cn(
        "mb-2 inline-flex size-10 items-center justify-center rounded-md bg-muted sm:group-data-[size=default]/alert-dialog-content:row-span-2 *:[svg:not([class*='size-'])]:size-6",
        className
      )}
      {...props}
    />
  )
}

/**
 * Judul utama dialog konfirmasi yang otomatis terhubung ke `aria-labelledby`.
 *
 * @param props - Props bawaan `AlertDialogPrimitive.Title`.
 * @returns Elemen judul Radix dengan tipografi `font-heading`.
 */
function AlertDialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Title>) {
  return (
    <AlertDialogPrimitive.Title
      data-slot="alert-dialog-title"
      className={cn(
        "font-heading text-base font-medium sm:group-data-[size=default]/alert-dialog-content:group-has-data-[slot=alert-dialog-media]/alert-dialog-content:col-start-2",
        className
      )}
      {...props}
    />
  )
}

/**
 * Deskripsi penjelasan dampak aksi yang otomatis terhubung ke `aria-describedby`.
 *
 * @param props - Props bawaan `AlertDialogPrimitive.Description`.
 * @returns Elemen deskripsi Radix bernada teks sekunder (`text-muted-foreground`).
 */
function AlertDialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Description>) {
  return (
    <AlertDialogPrimitive.Description
      data-slot="alert-dialog-description"
      className={cn(
        "text-sm text-balance text-muted-foreground md:text-pretty *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

/**
 * Tombol konfirmasi utama di dalam {@link AlertDialog}.
 *
 * Dibungkus dengan `<Button asChild>` agar mewarisi gaya tombol proyek sekaligus
 * tetap mempertahankan perilaku aksesibilitas dan penutupan dari Radix.
 *
 * @param props - Props `AlertDialogPrimitive.Action` ditambah `variant` dan `size` tombol.
 * @param props.variant - Varian warna tombol (bawaan: `"default"`).
 * @param props.size - Ukuran tombol (bawaan: `"default"`).
 * @returns Tombol aksi konfirmasi.
 */
function AlertDialogAction({
  className,
  variant = "default",
  size = "default",
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Action> &
  Pick<React.ComponentProps<typeof Button>, "variant" | "size">) {
  return (
    <Button variant={variant} size={size} asChild>
      <AlertDialogPrimitive.Action
        data-slot="alert-dialog-action"
        className={cn(className)}
        {...props}
      />
    </Button>
  )
}

/**
 * Tombol batal untuk menutup {@link AlertDialog} tanpa menjalankan aksi kritis.
 *
 * @param props - Props `AlertDialogPrimitive.Cancel` ditambah `variant` dan `size` tombol.
 * @param props.variant - Varian warna tombol (bawaan: `"outline"`).
 * @param props.size - Ukuran tombol (bawaan: `"default"`).
 * @returns Tombol pembatalan dialog.
 */
function AlertDialogCancel({
  className,
  variant = "outline",
  size = "default",
  ...props
}: React.ComponentProps<typeof AlertDialogPrimitive.Cancel> &
  Pick<React.ComponentProps<typeof Button>, "variant" | "size">) {
  return (
    <Button variant={variant} size={size} asChild>
      <AlertDialogPrimitive.Cancel
        data-slot="alert-dialog-cancel"
        className={cn(className)}
        {...props}
      />
    </Button>
  )
}

export {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogMedia,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
  AlertDialogTrigger,
}
