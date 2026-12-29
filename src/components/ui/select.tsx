/**
 * @file Komponen dropdown pilihan (`Select`) bergaya shadcn/ui berbasis Radix UI.
 *
 * File ini memakai `"use client"` karena mengelola state buka/tutup menu,
 * navigasi keyboard (panah atas/bawah, Enter, Escape), dan portal popup di browser.
 * Ukuran pemicu bawaan dan setiap item menggunakan `min-h-11` (44px) agar nyaman
 * disentuh pada layar mobile atau tablet kasir.
 */
"use client"

import * as React from "react"
import { cn } from "cn"
import { Select as SelectPrimitive } from "radix-ui"
import { ChevronDownIcon, CheckIcon, ChevronUpIcon } from "lucide-react"

/**
 * Komponen akar yang menyimpan state nilai terpilih dan status buka/tutup dropdown.
 *
 * @param props - Props standar `SelectPrimitive.Root` (`value`, `onValueChange`, dll.).
 * @returns Provider root dropdown Radix Select.
 */
function Select({
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Root>) {
  return <SelectPrimitive.Root data-slot="select" {...props} />
}

/**
 * Mengelompokkan beberapa opsi di dalam dropdown (biasanya berpasangan dengan {@link SelectLabel}).
 *
 * @param props - Props standar `SelectPrimitive.Group`.
 * @returns Elemen grup opsi dropdown.
 */
function SelectGroup({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Group>) {
  return (
    <SelectPrimitive.Group
      data-slot="select-group"
      className={cn("scroll-my-1 p-1", className)}
      {...props}
    />
  )
}

/**
 * Menampilkan teks label dari opsi yang sedang dipilih di dalam {@link SelectTrigger}.
 *
 * @param props - Props standar `SelectPrimitive.Value` (termasuk `placeholder`).
 * @returns Elemen nilai terpilih.
 */
function SelectValue({
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Value>) {
  return <SelectPrimitive.Value data-slot="select-value" {...props} />
}

/**
 * Tombol pemicu untuk membuka atau menutup daftar opsi dropdown.
 *
 * @param props - Props standar `SelectPrimitive.Trigger` beserta ukuran tambahan.
 * @param props.size - `"default"` (`min-h-11` = 44px untuk layar sentuh) atau `"sm"` (`min-h-9`).
 * @returns Tombol pemicu lengkap dengan ikon panah bawah dekoratif.
 */
function SelectTrigger({
  className,
  size = "default",
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger> & {
  size?: "sm" | "default"
}) {
  return (
    <SelectPrimitive.Trigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        "flex w-fit items-center justify-between gap-2 rounded-lg border border-input bg-card py-2 pr-2.5 pl-3 text-sm whitespace-nowrap transition-colors outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 data-placeholder:text-muted-foreground data-[size=default]:min-h-11 data-[size=sm]:min-h-9 data-[size=sm]:rounded-[min(var(--radius-md),10px)] *:data-[slot=select-value]:line-clamp-1 *:data-[slot=select-value]:flex *:data-[slot=select-value]:items-center *:data-[slot=select-value]:gap-1.5 dark:bg-input/30 dark:hover:bg-input/50 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      {children}
      {/* Ikon penanda dropdown dibungkus SelectPrimitive.Icon agar terkelola otomatis. */}
      <SelectPrimitive.Icon asChild>
        <ChevronDownIcon className="pointer-events-none size-4 text-muted-foreground" />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  )
}

/**
 * Kontainer popup daftar opsi yang dirender lewat `Portal` agar tidak terpotong `overflow-hidden`.
 *
 * @param props - Props standar `SelectPrimitive.Content`.
 * @param props.position - `"item-aligned"` (bawaan, sejajar dengan item aktif) atau `"popper"` (mengikuti posisi trigger).
 * @param props.align - Perataan popup terhadap trigger (bawaan: `"center"`).
 * @returns Panel popup dropdown lengkap dengan tombol gulir atas dan bawah.
 */
function SelectContent({
  className,
  children,
  position = "item-aligned",
  align = "center",
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-slot="select-content"
        data-align-trigger={position === "item-aligned"}
        className={cn("relative z-50 max-h-(--radix-select-content-available-height) min-w-36 origin-(--radix-select-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 data-[align-trigger=true]:animate-none data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95", position ==="popper"&&"data-[side=bottom]:translate-y-1 data-[side=left]:-translate-x-1 data-[side=right]:translate-x-1 data-[side=top]:-translate-y-1", className )}
        position={position}
        align={align}
        {...props}
      >
        <SelectScrollUpButton />
        <SelectPrimitive.Viewport
          data-position={position}
          className={cn(
            "data-[position=popper]:h-(--radix-select-trigger-height) data-[position=popper]:w-full data-[position=popper]:min-w-(--radix-select-trigger-width)",
            position === "popper" && ""
          )}
        >
          {children}
        </SelectPrimitive.Viewport>
        <SelectScrollDownButton />
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  )
}

/**
 * Judul kecil non-interaktif untuk memberi nama kelompok opsi di dalam {@link SelectGroup}.
 *
 * @param props - Props standar `SelectPrimitive.Label`.
 * @returns Elemen label grup.
 */
function SelectLabel({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Label>) {
  return (
    <SelectPrimitive.Label
      data-slot="select-label"
      className={cn("px-1.5 py-1 text-xs text-muted-foreground", className)}
      {...props}
    />
  )
}

/**
 * Satu baris opsi yang dapat dipilih pengguna di dalam {@link SelectContent}.
 *
 * Menggunakan tinggi minimal `min-h-11` (44px) agar mudah diketuk, serta
 * menampilkan tanda centang di sisi kanan saat opsi sedang aktif.
 *
 * @param props - Props standar `SelectPrimitive.Item` (wajib menyertakan `value`).
 * @returns Elemen opsi dropdown.
 */
function SelectItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      data-slot="select-item"
      className={cn(
        "relative flex min-h-11 w-full cursor-default items-center gap-2 rounded-md py-2 pr-8 pl-2.5 text-sm outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 *:[span]:last:flex *:[span]:last:items-center *:[span]:last:gap-2",
        className
      )}
      {...props}
    >
      {/* Wadah absolut di kanan untuk menampilkan ikon centang saat item ini terpilih. */}
      <span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <CheckIcon className="pointer-events-none" />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  )
}

/**
 * Garis pemisah horizontal tipis antar kelompok opsi di dalam dropdown.
 *
 * @param props - Props standar `SelectPrimitive.Separator`.
 * @returns Elemen garis pemisah.
 */
function SelectSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Separator>) {
  return (
    <SelectPrimitive.Separator
      data-slot="select-separator"
      className={cn("pointer-events-none -mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  )
}

/**
 * Tombol panah atas yang muncul otomatis saat daftar opsi melampaui tinggi maksimal ke atas.
 *
 * @param props - Props standar `SelectPrimitive.ScrollUpButton`.
 * @returns Tombol gulir ke atas.
 */
function SelectScrollUpButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollUpButton>) {
  return (
    <SelectPrimitive.ScrollUpButton
      data-slot="select-scroll-up-button"
      className={cn(
        "z-10 flex cursor-default items-center justify-center bg-popover py-1 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <ChevronUpIcon
      />
    </SelectPrimitive.ScrollUpButton>
  )
}

/**
 * Tombol panah bawah yang muncul otomatis saat daftar opsi masih bisa digulir ke bawah.
 *
 * @param props - Props standar `SelectPrimitive.ScrollDownButton`.
 * @returns Tombol gulir ke bawah.
 */
function SelectScrollDownButton({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.ScrollDownButton>) {
  return (
    <SelectPrimitive.ScrollDownButton
      data-slot="select-scroll-down-button"
      className={cn(
        "z-10 flex cursor-default items-center justify-center bg-popover py-1 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <ChevronDownIcon
      />
    </SelectPrimitive.ScrollDownButton>
  )
}

export {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectScrollDownButton,
  SelectScrollUpButton,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
}
