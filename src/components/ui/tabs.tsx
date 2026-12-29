/**
 * @file Komponen navigasi tab (`Tabs`) bergaya shadcn/ui berbasis Radix UI.
 *
 * File ini memakai `"use client"` karena mengelola perpindahan tab aktif dan
 * navigasi keyboard (panah kiri/kanan atau atas/bawah) di browser. Mendukung
 * orientasi horizontal/vertikal serta dua varian tampilan daftar tab (`default`
 * dan `line`).
 */
"use client"

import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Tabs as TabsPrimitive } from "radix-ui"

/**
 * Komponen akar yang menyimpan state tab aktif dan arah tata letak (`orientation`).
 *
 * Memakai `group/tabs` sehingga komponen anak dapat menyesuaikan gaya otomatis
 * berdasarkan `data-orientation` (`horizontal` atau `vertical`).
 *
 * @param props - Props standar `TabsPrimitive.Root`.
 * @param props.orientation - Arah susunan tab: `"horizontal"` (bawaan) atau `"vertical"`.
 * @returns Provider root navigasi tab.
 */
function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      className={cn(
        "group/tabs flex gap-2 data-horizontal:flex-col",
        className
      )}
      {...props}
    />
  )
}

/**
 * Definisi varian CSS (`class-variance-authority`) untuk komponen {@link TabsList}.
 *
 * - `"default"`: tab berbentuk pill di atas wadah berlatar `bg-muted`.
 * - `"line"`: tab minimalis transparan dengan garis indikator aktif di bawah/samping.
 */
const tabsListVariants = cva(
  "group/tabs-list inline-flex w-fit items-center justify-center rounded-lg p-1 text-muted-foreground group-data-horizontal/tabs:min-h-11 group-data-horizontal/tabs:h-auto group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col data-[variant=line]:rounded-none",
  {
    variants: {
      variant: {
        default: "bg-muted",
        line: "gap-1 bg-transparent",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

/**
 * Baris atau kolom wadah untuk kumpulan tombol {@link TabsTrigger}.
 *
 * Menetapkan `min-h-11` (44px) pada orientasi horizontal agar nyaman disentuh.
 *
 * @param props - Props standar `TabsPrimitive.List` ditambah varian visual.
 * @param props.variant - Pilihan gaya daftar tab: `"default"` (bawaan) atau `"line"`.
 * @returns Kontainer daftar pemicu tab.
 */
function TabsList({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> &
  VariantProps<typeof tabsListVariants>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(tabsListVariants({ variant }), className)}
      {...props}
    />
  )
}

/**
 * Satu tombol pemicu untuk mengaktifkan panel {@link TabsContent} yang sesuai (`value`).
 *
 * Menggunakan `min-h-11` (44px) sebagai target sentuh ramah mobile, serta
 * pseudo-elemen `after:` untuk menggambar garis aktif khusus varian `"line"`.
 *
 * @param props - Props standar `TabsPrimitive.Trigger` (wajib menyertakan `value`).
 * @returns Elemen tombol tab.
 */
function TabsTrigger({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-3 py-2 text-sm font-medium whitespace-nowrap text-foreground/75 transition-all group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start hover:text-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 dark:text-muted-foreground dark:hover:text-foreground group-data-[variant=default]/tabs-list:data-active:shadow-sm group-data-[variant=line]/tabs-list:data-active:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        "group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:data-active:bg-transparent dark:group-data-[variant=line]/tabs-list:data-active:border-transparent dark:group-data-[variant=line]/tabs-list:data-active:bg-transparent",
        "data-active:bg-background data-active:text-foreground dark:data-active:border-input dark:data-active:bg-input/30 dark:data-active:text-foreground",
        "after:absolute after:bg-foreground after:opacity-0 after:transition-opacity group-data-horizontal/tabs:after:inset-x-0 group-data-horizontal/tabs:after:bottom-[-5px] group-data-horizontal/tabs:after:h-0.5 group-data-vertical/tabs:after:inset-y-0 group-data-vertical/tabs:after:-right-1 group-data-vertical/tabs:after:w-0.5 group-data-[variant=line]/tabs-list:data-active:after:opacity-100",
        className
      )}
      {...props}
    />
  )
}

/**
 * Panel konten yang hanya ditampilkan ketika tab dengan `value` yang sama sedang aktif.
 *
 * @param props - Props standar `TabsPrimitive.Content` (wajib menyertakan `value`).
 * @returns Elemen isi tab.
 */
function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("flex-1 text-sm outline-none", className)}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants }
