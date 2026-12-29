/**
 * @file Komponen panel geser (`Sheet` / drawer) bergaya shadcn/ui berbasis Radix Dialog.
 *
 * File ini memakai `"use client"` karena mengelola fokus, layer overlay,
 * penutupan tombol `Escape`, serta interaksi di luar panel. Komponen ini dipakai
 * misalnya untuk menampilkan keranjang POS di mobile atau panel formulir samping.
 */
"use client"

import * as React from "react"
import { cn } from "cn"
import { Dialog as SheetPrimitive } from "radix-ui"

import { Button } from "@/components/ui/button"
import { XIcon } from "lucide-react"

/**
 * Komponen akar untuk menyimpan state buka/tutup panel `Sheet`.
 *
 * @param props - Props standar `SheetPrimitive.Root` (`open`, `onOpenChange`, dll.).
 * @returns Provider root drawer berbasis Radix Dialog.
 */
function Sheet({ ...props }: React.ComponentProps<typeof SheetPrimitive.Root>) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />
}

/**
 * Elemen pemicu (misalnya tombol) yang membuka panel `Sheet` saat ditekan.
 *
 * @param props - Props standar `SheetPrimitive.Trigger`.
 * @returns Elemen pemicu drawer.
 */
function SheetTrigger({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

/**
 * Tombol atau elemen interaktif untuk menutup panel `Sheet`.
 *
 * @param props - Props standar `SheetPrimitive.Close`.
 * @returns Elemen penutup drawer.
 */
function SheetClose({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

/**
 * Portal untuk merender overlay dan panel `Sheet` langsung di `document.body`.
 *
 * @param props - Props standar `SheetPrimitive.Portal`.
 * @returns Kontainer portal drawer.
 */
function SheetPortal({
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
}

/**
 * Lapisan latar semi-transparan di belakang panel `Sheet` yang menutup layar utama.
 *
 * @param props - Props standar `SheetPrimitive.Overlay`.
 * @returns Elemen overlay layar penuh.
 */
function SheetOverlay({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Overlay>) {
  return (
    <SheetPrimitive.Overlay
      data-slot="sheet-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-foreground/30 will-change-[opacity]",
        className
      )}
      {...props}
    />
  )
}

/**
 * Mengecek apakah target interaksi berada di dalam toast notifikasi Sonner.
 *
 * Target event browser bisa berupa `Element` langsung atau `Node` anak (seperti
 * teks), sehingga perlu ditelusuri ke elemen induk sebelum memanggil
 * `closest("[data-sonner-toaster]")`. Guard ini mencegah `Sheet` ikut tertutup
 * ketika pengguna menekan atau menutup toast Sonner saat drawer sedang terbuka.
 *
 * @param target - Properti `event.target` dari event pointer atau interaksi di luar panel.
 * @returns `true` jika interaksi berasal dari dalam container toaster Sonner.
 */
function isSonnerToasterTarget(target: EventTarget | null) {
  const element =
    target instanceof Element
      ? target
      : target instanceof Node
        ? target.parentElement
        : null
  return element?.closest("[data-sonner-toaster]") != null
}

/**
 * Isi utama panel geser `Sheet` lengkap dengan portal, overlay, dan tombol tutup opsional.
 *
 * Selain meneruskan callback `onPointerDownOutside` dan `onInteractOutside`
 * dari pemanggil, komponen ini membatalkan penutupan otomatis ketika pengguna
 * berinteraksi dengan notifikasi Sonner melalui {@link isSonnerToasterTarget}.
 *
 * @param props - Props standar `SheetPrimitive.Content` beserta opsi posisi dan tombol tutup.
 * @param props.side - Sisi kemunculan panel: `"top"`, `"right"` (bawaan), `"bottom"`, atau `"left"`.
 * @param props.showCloseButton - Tampilkan tombol ikon silang di pojok kanan atas (bawaan: `true`).
 * @returns Elemen panel drawer yang sudah dibungkus `SheetPortal` dan `SheetOverlay`.
 */
function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  onPointerDownOutside,
  onInteractOutside,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Content> & {
  side?: "top" | "right" | "bottom" | "left"
  showCloseButton?: boolean
}) {
  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Content
        data-slot="sheet-content"
        data-side={side}
        onPointerDownOutside={(event) => {
          onPointerDownOutside?.(event)
          // Jangan tutup drawer saat pengguna mengklik toast Sonner.
          if (isSonnerToasterTarget(event.target)) {
            event.preventDefault()
          }
        }}
        onInteractOutside={(event) => {
          onInteractOutside?.(event)
          // Menangani juga interaksi non-pointer (misalnya fokus/ketuk luar) pada toast Sonner.
          if (isSonnerToasterTarget(event.target)) {
            event.preventDefault()
          }
        }}
        className={cn(
          "fixed z-50 flex flex-col gap-4 bg-popover bg-clip-padding text-sm text-popover-foreground shadow-lg will-change-transform data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:border-t data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:border-r data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:border-l data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-[side=left]:sm:max-w-sm data-[side=right]:sm:max-w-sm",
          className
        )}
        {...props}
      >
        {children}
        {/* Tombol tutup opsional dengan ikon dekoratif dan teks khusus pembaca layar. */}
        {showCloseButton && (
          <SheetPrimitive.Close data-slot="sheet-close" asChild>
            <Button
              variant="ghost"
              className="absolute top-3 right-3"
              size="icon"
            >
              <XIcon strokeWidth={1.75} aria-hidden="true" />
              <span className="sr-only">Close</span>
            </Button>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Content>
    </SheetPortal>
  )
}

/**
 * Bagian kepala panel `Sheet`, biasanya berisi {@link SheetTitle} dan {@link SheetDescription}.
 *
 * @param props - Props standar elemen `<div>`.
 * @returns Kontainer header panel drawer.
 */
function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex flex-col gap-0.5 p-4", className)}
      {...props}
    />
  )
}

/**
 * Bagian kaki panel `Sheet` yang menempel di bawah (`mt-auto`) untuk tombol aksi.
 *
 * @param props - Props standar elemen `<div>`.
 * @returns Kontainer footer panel drawer.
 */
function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4", className)}
      {...props}
    />
  )
}

/**
 * Judul panel `Sheet` yang otomatis terhubung dengan `aria-labelledby` oleh Radix Dialog.
 *
 * @param props - Props standar `SheetPrimitive.Title`.
 * @returns Elemen judul drawer.
 */
function SheetTitle({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn(
        "font-heading text-base font-medium text-foreground",
        className
      )}
      {...props}
    />
  )
}

/**
 * Deskripsi singkat panel `Sheet` yang terhubung dengan `aria-describedby` untuk aksesibilitas.
 *
 * @param props - Props standar `SheetPrimitive.Description`.
 * @returns Elemen deskripsi drawer.
 */
function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}
