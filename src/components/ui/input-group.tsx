"use client"

/**
 * @file Kumpulan komponen gabungan input `InputGroup` bergaya shadcn/ui.
 *
 * Memungkinkan ikon, teks awalan/akhiran (seperti `"Rp"`), atau tombol aksi
 * ditempatkan menyatu di dalam satu bingkai batas yang sama dengan `<input>`
 * atau `<textarea>`. Wajib `"use client"` karena `InputGroupAddon` memiliki
 * event handler `onClick` untuk meneruskan fokus ke kolom input.
 */
import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

/**
 * Wadah luar berkontur tunggal yang mengelilingi kontrol input dan addon-nya.
 *
 * Mengelola warna batas dan cincin fokus (`focus-visible`) terpadu melalui
 * selektor CSS `has-*` sehingga fokus maupun status `aria-invalid` pada input
 * di dalamnya tercermin di seluruh bingkai grup.
 *
 * @param props - Props standar elemen `<div>`.
 * @returns Elemen `<div>` dengan `role="group"` dan `data-slot="input-group"`.
 */
function InputGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="input-group"
      role="group"
      className={cn(
        "group/input-group relative flex min-h-11 w-full min-w-0 items-center rounded-lg border border-input transition-colors outline-none in-data-[slot=combobox-content]:focus-within:border-inherit in-data-[slot=combobox-content]:focus-within:ring-0 has-[>[data-align=block-end]]:h-auto has-[>[data-align=block-end]]:flex-col has-[>[data-align=block-start]]:h-auto has-[>[data-align=block-start]]:flex-col has-[>textarea]:h-auto dark:bg-input/30 has-disabled:[&:not(:has([popover]_:disabled))]:bg-input/50 has-disabled:[&:not(:has([popover]_:disabled))]:opacity-50 dark:has-disabled:[&:not(:has([popover]_:disabled))]:bg-input/80 has-[[data-slot=input-group-control]:focus-visible]:[&:not(:has([popover]_[data-slot=input-group-control]:focus-visible))]:border-ring has-[[data-slot=input-group-control]:focus-visible]:[&:not(:has([popover]_[data-slot=input-group-control]:focus-visible))]:ring-3 has-[[data-slot=input-group-control]:focus-visible]:[&:not(:has([popover]_[data-slot=input-group-control]:focus-visible))]:ring-ring/50 has-[[data-slot][aria-invalid=true]]:[&:not(:has([popover]_[data-slot][aria-invalid=true]))]:border-destructive has-[[data-slot][aria-invalid=true]]:[&:not(:has([popover]_[data-slot][aria-invalid=true]))]:ring-3 has-[[data-slot][aria-invalid=true]]:[&:not(:has([popover]_[data-slot][aria-invalid=true]))]:ring-destructive/20 dark:has-[[data-slot][aria-invalid=true]]:[&:not(:has([popover]_[data-slot][aria-invalid=true]))]:ring-destructive/40 has-[>[data-align=block-end]]:[&>input]:pt-3 has-[>[data-align=block-start]]:[&>input]:pb-3 has-[>[data-align=inline-end]]:[&>input]:pr-1.5 has-[>[data-align=inline-start]]:[&>input]:pl-1.5",
        className
      )}
      {...props}
    />
  )
}

/**
 * Variasi posisi tata letak untuk komponen {@link InputGroupAddon}.
 *
 * - `inline-start` / `inline-end`: menempel di kiri/kanan baris input.
 * - `block-start` / `block-end`: membentang penuh di atas/bawah kontrol.
 */
const inputGroupAddonVariants = cva(
  "flex h-auto cursor-text items-center justify-center gap-2 py-1.5 text-sm font-medium text-muted-foreground select-none group-data-[disabled=true]/input-group:opacity-50 [&>kbd]:rounded-[calc(var(--radius)-5px)] [&>svg:not([class*='size-'])]:size-4",
  {
    variants: {
      align: {
        "inline-start":
          "order-first pl-2 has-[>button]:ml-[-0.3rem] has-[>kbd]:ml-[-0.15rem]",
        "inline-end":
          "order-last pr-2 has-[>button]:mr-[-0.3rem] has-[>kbd]:mr-[-0.15rem]",
        "block-start":
          "order-first w-full justify-start px-2.5 pt-2 group-has-[>input]/input-group:pt-2 [.border-b]:pb-2",
        "block-end":
          "order-last w-full justify-start px-2.5 pb-2 group-has-[>input]/input-group:pb-2 [.border-t]:pt-2",
      },
    },
    defaultVariants: {
      align: "inline-start",
    },
  }
)

/**
 * Wadah elemen tambahan (ikon, teks prefiks/sufiks, atau tombol) di dalam `InputGroup`.
 *
 * Klik pada area non-tombol di addon otomatis memfokuskan elemen `<input>` di
 * dalam grup yang sama agar terasa seperti satu kesatuan area input.
 *
 * @param props - Props standar `<div>` ditambah opsi `align`.
 * @param props.className - Kelas CSS tambahan yang digabung lewat `cn()`.
 * @param props.align - Posisi addon terhadap kontrol (bawaan: `"inline-start"`).
 * @returns Elemen `<div>` addon dengan `data-slot="input-group-addon"`.
 */
function InputGroupAddon({
  className,
  align = "inline-start",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof inputGroupAddonVariants>) {
  return (
    <div
      role="group"
      data-slot="input-group-addon"
      data-align={align}
      className={cn(inputGroupAddonVariants({ align }), className)}
      onClick={(e) => {
        // Biarkan klik tombol di dalam addon berjalan normal tanpa mengalihkan fokus.
        if ((e.target as HTMLElement).closest("button")) {
          return
        }
        // Klik pada teks/ikon di sekitar input akan memfokuskan `<input>` saudara.
        e.currentTarget.parentElement?.querySelector("input")?.focus()
      }}
      {...props}
    />
  )
}

/**
 * Variasi ukuran ringkas untuk {@link InputGroupButton} agar pas di dalam kolom input.
 */
const inputGroupButtonVariants = cva(
  "flex items-center gap-2 text-sm shadow-none",
  {
    variants: {
      size: {
        xs: "h-6 gap-1 rounded-[calc(var(--radius)-3px)] px-1.5 [&>svg:not([class*='size-'])]:size-3.5",
        sm: "",
        "icon-xs":
          "size-6 rounded-[calc(var(--radius)-3px)] p-0 has-[>svg]:p-0",
        "icon-sm": "size-8 p-0 has-[>svg]:p-0",
      },
    },
    defaultVariants: {
      size: "xs",
    },
  }
)

/**
 * Tombol kecil khusus di dalam {@link InputGroupAddon} (misalnya hapus pencarian
 * atau tampil/sembunyi kata sandi).
 *
 * Menggunakan `type="button"` sebagai bawaan agar tidak memicu submit `<form>`
 * secara tidak sengaja.
 *
 * @param props - Props `Button` (kecuali `size`) ditambah ukuran `inputGroupButtonVariants`.
 * @param props.type - Tipe tombol HTML (bawaan: `"button"`).
 * @param props.variant - Varian warna tombol (bawaan: `"ghost"`).
 * @param props.size - Ukuran kompak tombol: `"xs"`, `"sm"`, `"icon-xs"`, atau `"icon-sm"`.
 * @returns Elemen `Button` dengan gaya tanpa bayangan (`shadow-none`).
 */
function InputGroupButton({
  className,
  type = "button",
  variant = "ghost",
  size = "xs",
  ...props
}: Omit<React.ComponentProps<typeof Button>, "size"> &
  VariantProps<typeof inputGroupButtonVariants>) {
  return (
    <Button
      type={type}
      data-size={size}
      variant={variant}
      className={cn(inputGroupButtonVariants({ size }), className)}
      {...props}
    />
  )
}

/**
 * Pembungkus teks atau ikon statis (misalnya simbol mata uang `"Rp"`) di dalam addon.
 *
 * @param props - Props standar elemen `<span>`.
 * @returns Elemen `<span>` berwarna `text-muted-foreground`.
 */
function InputGroupText({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      className={cn(
        "flex items-center gap-2 text-sm text-muted-foreground [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    />
  )
}

/**
 * Versi {@link Input} tanpa batas dan latar sendiri untuk dipakai di dalam `InputGroup`.
 *
 * Atribut `data-slot="input-group-control"` dipakai oleh CSS `InputGroup` untuk
 * memindahkan indikator fokus dan error ke bingkai luar.
 *
 * @param props - Props standar elemen `<input>`.
 * @returns Elemen `Input` transparan yang mengisi sisa lebar fleksibel (`flex-1`).
 */
function InputGroupInput({
  className,
  ...props
}: React.ComponentProps<"input">) {
  return (
    <Input
      data-slot="input-group-control"
      className={cn(
        "flex-1 rounded-none border-0 bg-transparent shadow-none ring-0 focus-visible:ring-0 disabled:bg-transparent aria-invalid:ring-0 dark:bg-transparent dark:disabled:bg-transparent",
        className
      )}
      {...props}
    />
  )
}

/**
 * Versi {@link Textarea} tanpa batas dan latar sendiri untuk dipakai di dalam `InputGroup`.
 *
 * @param props - Props standar elemen `<textarea>`.
 * @returns Elemen `Textarea` transparan tanpa handle resize (`resize-none`).
 */
function InputGroupTextarea({
  className,
  ...props
}: React.ComponentProps<"textarea">) {
  return (
    <Textarea
      data-slot="input-group-control"
      className={cn(
        "flex-1 resize-none rounded-none border-0 bg-transparent py-2 shadow-none ring-0 focus-visible:ring-0 disabled:bg-transparent aria-invalid:ring-0 dark:bg-transparent dark:disabled:bg-transparent",
        className
      )}
      {...props}
    />
  )
}

export {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupText,
  InputGroupInput,
  InputGroupTextarea,
}
