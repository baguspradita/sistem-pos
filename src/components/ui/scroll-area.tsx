/**
 * @file Komponen area gulir kustom (`ScrollArea`) bergaya shadcn/ui.
 *
 * File ini memakai `"use client"` karena membungkus primitif interaktif
 * `ScrollArea` dari Radix UI untuk mengatur tampilan scrollbar yang konsisten
 * di berbagai browser sekaligus tetap mendukung gulir native dan aksesibilitas.
 */
"use client"

import * as React from "react"
import { cn } from "cn"
import { ScrollArea as ScrollAreaPrimitive } from "radix-ui"

/**
 * Pembungkus konten yang menampilkan area gulir dengan scrollbar kustom.
 *
 * Komponen ini otomatis merender `Viewport` (area konten yang bisa digulir
 * dengan fokus keyboard `focus-visible`), komponen {@link ScrollBar}, dan
 * `Corner` (sudut pertemuan scrollbar vertikal dan horizontal).
 *
 * @param props - Props standar `ScrollAreaPrimitive.Root` seperti `className` dan `children`.
 * @returns Elemen area gulir kustom berbasis Radix UI.
 */
function ScrollArea({
  className,
  children,
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.Root>) {
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("relative", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        data-slot="scroll-area-viewport"
        className="size-full rounded-[inherit] transition-[color,box-shadow] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1"
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      <ScrollBar />
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  )
}

/**
 * Bilah scrollbar kustom untuk {@link ScrollArea}.
 *
 * Tinggi atau lebar bilah menyesuaikan nilai `orientation` melalui atribut
 * `data-horizontal` dan `data-vertical`, lalu menampilkan pegangan (`Thumb`).
 *
 * @param props - Props standar `ScrollAreaPrimitive.ScrollAreaScrollbar`.
 * @param props.orientation - Arah scrollbar: `"vertical"` (bawaan) atau `"horizontal"`.
 * @returns Elemen scrollbar beserta thumb penggesernya.
 */
function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.ScrollAreaScrollbar>) {
  return (
    <ScrollAreaPrimitive.ScrollAreaScrollbar
      data-slot="scroll-area-scrollbar"
      data-orientation={orientation}
      orientation={orientation}
      className={cn(
        "flex touch-none p-px transition-colors select-none data-horizontal:h-2.5 data-horizontal:flex-col data-horizontal:border-t data-horizontal:border-t-transparent data-vertical:h-full data-vertical:w-2.5 data-vertical:border-l data-vertical:border-l-transparent",
        className
      )}
      {...props}
    >
      <ScrollAreaPrimitive.ScrollAreaThumb
        data-slot="scroll-area-thumb"
        className="relative flex-1 rounded-full bg-border"
      />
    </ScrollAreaPrimitive.ScrollAreaScrollbar>
  )
}

export { ScrollArea, ScrollBar }
