"use client"

/**
 * @file Komponen modal `Dialog` bergaya shadcn/ui di atas Radix UI `Dialog`.
 *
 * Menyediakan dialog umum untuk formulir, detail data, atau konfirmasi ringan.
 * Dilengkapi penjaga `isSonnerToasterTarget` agar klik pada notifikasi toast
 * dari library Sonner tidak menutup modal yang sedang terbuka secara tidak sengaja.
 * Wajib memakai `"use client"` karena mengelola fokus, portal, dan interaksi modal.
 */
import * as React from "react"
import { cn } from "cn"
import { Dialog as DialogPrimitive } from "radix-ui"

import { Button } from "@/components/ui/button"
import { XIcon } from "lucide-react"

/**
 * Wadah akar pengelola status buka/tutup komponen `Dialog`.
 *
 * @param props - Props bawaan `DialogPrimitive.Root` (misalnya `open`, `onOpenChange`).
 * @returns Elemen root Radix `Dialog` dengan `data-slot="dialog"`.
 */
function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

/**
 * Elemen pemicu untuk membuka {@link Dialog}.
 *
 * @param props - Props bawaan `DialogPrimitive.Trigger`.
 * @returns Elemen trigger Radix dengan `data-slot="dialog-trigger"`.
 */
function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

/**
 * Portal yang merender konten dialog di luar pohon DOM induk (biasanya `document.body`).
 *
 * @param props - Props bawaan `DialogPrimitive.Portal`.
 * @returns Elemen portal Radix dengan `data-slot="dialog-portal"`.
 */
function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

/**
 * Tombol atau elemen penutup {@link Dialog}.
 *
 * @param props - Props bawaan `DialogPrimitive.Close`.
 * @returns Elemen close Radix dengan `data-slot="dialog-close"`.
 */
function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

/**
 * Lapisan gelap transparan di belakang kotak modal dialog.
 *
 * @param props - Props bawaan `DialogPrimitive.Overlay`.
 * @returns Elemen overlay dengan efek blur ringan dan animasi transisi.
 */
function DialogOverlay({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className
      )}
      {...props}
    />
  )
}

/**
 * Memeriksa apakah target interaksi pengguna berada di dalam wadah notifikasi Sonner.
 *
 * Radix Dialog secara bawaan menutup modal saat pengguna berinteraksi di luar
 * kotak dialog. Fungsi ini mencegah toast Sonner (yang dirender di luar portal
 * dialog) dianggap sebagai "klik di luar" sehingga dialog tetap terbuka saat
 * pengguna menekan atau menutup toast.
 *
 * @param target - Target event DOM (`EventTarget | null`) dari handler luar dialog.
 * @returns `true` jika target berada di dalam elemen `[data-sonner-toaster]`.
 */
function isSonnerToasterTarget(target: EventTarget | null) {
  // Jika target berupa text node (bukan `Element`), naik satu tingkat ke `parentElement`
  // agar metode `.closest()` tetap dapat dipanggil dengan aman.
  const element =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null
  return element?.closest("[data-sonner-toaster]") != null
}

/**
 * Konten utama modal dialog beserta portal, overlay, dan tombol tutup opsional.
 *
 * Meneruskan event `onPointerDownOutside` dan `onInteractOutside` milik pemanggil,
 * lalu membatalkan penutupan otomatis apabila interaksi mengenai toast Sonner.
 *
 * @param props - Props bawaan `DialogPrimitive.Content` ditambah `showCloseButton`.
 * @param props.className - Kelas CSS tambahan untuk kotak dialog.
 * @param props.children - Isi utama modal.
 * @param props.showCloseButton - Menampilkan tombol ikon `X` di pojok kanan atas (bawaan: `true`).
 * @param props.onPointerDownOutside - Callback saat pengguna menekan area di luar modal.
 * @param props.onInteractOutside - Callback saat terjadi interaksi fokus/klik di luar modal.
 * @returns Portal berisi overlay dan kotak dialog di tengah layar.
 */
function DialogContent({
  className,
  children,
  showCloseButton = true,
  onPointerDownOutside,
  onInteractOutside,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
}) {
  return (
    <DialogPortal>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        onPointerDownOutside={(event) => {
          onPointerDownOutside?.(event)
          // Cegah penutupan modal jika yang ditekan adalah toast Sonner.
          if (isSonnerToasterTarget(event.target)) {
            event.preventDefault()
          }
        }}
        onInteractOutside={(event) => {
          onInteractOutside?.(event)
          // Jaga perilaku serupa untuk interaksi fokus/pointer luar lainnya pada toast.
          if (isSonnerToasterTarget(event.target)) {
            event.preventDefault()
          }
        }}
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close data-slot="dialog-close" asChild>
            <Button
              variant="ghost"
              className="absolute top-2 right-2"
              size="icon"
            >
              <XIcon aria-hidden="true" />
              <span className="sr-only">Tutup</span>
            </Button>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

/**
 * Bagian atas dialog untuk menyusun {@link DialogTitle} dan {@link DialogDescription}.
 *
 * @param props - Props standar elemen `<div>`.
 * @returns Elemen `<div>` header dengan tata letak kolom (`flex-col`).
 */
function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2", className)}
      {...props}
    />
  )
}

/**
 * Bagian bawah dialog untuk tombol aksi, dengan opsi tombol tutup bawaan.
 *
 * @param props - Props standar elemen `<div>` ditambah `showCloseButton`.
 * @param props.showCloseButton - Jika `true`, tambahkan tombol outline "Tutup" (bawaan: `false`).
 * @param props.children - Elemen tombol aksi kustom dari pemanggil.
 * @returns Elemen `<div>` footer dialog responsif.
 */
function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Tutup</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

/**
 * Judul utama modal yang terhubung otomatis dengan atribut `aria-labelledby`.
 *
 * @param props - Props bawaan `DialogPrimitive.Title`.
 * @returns Elemen judul Radix dengan `data-slot="dialog-title"`.
 */
function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "font-heading text-base leading-none font-medium",
        className
      )}
      {...props}
    />
  )
}

/**
 * Deskripsi singkat modal yang terhubung otomatis dengan atribut `aria-describedby`.
 *
 * @param props - Props bawaan `DialogPrimitive.Description`.
 * @returns Elemen deskripsi Radix bernada sekunder.
 */
function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
