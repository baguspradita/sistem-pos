/**
 * @file Komponen keterangan melayang (`Tooltip`) bergaya shadcn/ui berbasis Radix UI.
 *
 * File ini memakai `"use client"` karena mengelola state hover/fokus dan posisi
 * popup dinamis di browser. Konten tooltip dirender lewat `Portal` agar tidak
 * terpotong oleh pembungkus yang memakai `overflow-hidden`.
 */
"use client"

import * as React from "react"
import { cn } from "cn"
import { Tooltip as TooltipPrimitive } from "radix-ui"

/**
 * Penyedia konfigurasi global untuk seluruh {@link Tooltip} di dalam pohon komponen.
 *
 * Nilai bawaan `delayDuration = 0` membuat tooltip muncul langsung saat pointer
 * diarahkan atau fokus keyboard masuk ke elemen pemicu.
 *
 * @param props - Props standar `TooltipPrimitive.Provider`.
 * @param props.delayDuration - Jeda kemunculan tooltip dalam milidetik (bawaan: `0`).
 * @returns Provider konteks tooltip.
 */
function TooltipProvider({
  delayDuration = 0,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot="tooltip-provider"
      delayDuration={delayDuration}
      {...props}
    />
  )
}

/**
 * Komponen akar untuk satu pasangan {@link TooltipTrigger} dan {@link TooltipContent}.
 *
 * @param props - Props standar `TooltipPrimitive.Root`.
 * @returns Root tooltip Radix UI.
 */
function Tooltip({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

/**
 * Elemen pemicu yang menampilkan tooltip saat di-hover atau difokuskan keyboard.
 *
 * @param props - Props standar `TooltipPrimitive.Trigger`.
 * @returns Elemen pemicu tooltip.
 */
function TooltipTrigger({
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

/**
 * Balon teks keterangan yang dirender melalui `Portal` di dekat elemen pemicu.
 *
 * @param props - Props standar `TooltipPrimitive.Content`.
 * @param props.sideOffset - Jarak (piksel) antara tooltip dan elemen pemicu (bawaan: `0`).
 * @returns Kontainer isi tooltip lengkap dengan panah penunjuk (`Arrow`).
 */
function TooltipContent({
  className,
  sideOffset = 0,
  children,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        className={cn(
          "z-50 inline-flex w-fit max-w-xs origin-(--radix-tooltip-content-transform-origin) items-center gap-1.5 rounded-md bg-foreground px-3 py-1.5 text-xs text-background has-data-[slot=kbd]:pr-1.5 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm data-[state=delayed-open]:animate-in data-[state=delayed-open]:fade-in-0 data-[state=delayed-open]:zoom-in-95 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
          className
        )}
        {...props}
      >
        {children}
        {/* Panah penunjuk berbentuk persegi diputar 45 derajat menuju elemen pemicu. */}
        <TooltipPrimitive.Arrow className="z-50 size-2.5 translate-y-[calc(-50%_-_2px)] rotate-45 rounded-[2px] bg-foreground fill-foreground" />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger }
