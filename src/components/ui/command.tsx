"use client"

/**
 * @file Komponen palet perintah dan pencarian cepat `Command` (shadcn/ui di atas `cmdk`).
 *
 * Dipakai untuk pencarian interaktif berbasis keyboard (misalnya pintasan `Ctrl+K`)
 * atau dropdown pemilih dengan filter teks. Menggabungkan library `cmdk` dengan
 * komponen `Dialog` dan `InputGroup` milik proyek sehingga wajib `"use client"`.
 */
import * as React from "react"
import { Command as CommandPrimitive } from "cmdk"
import { cn } from "cn"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  InputGroup,
  InputGroupAddon,
} from "@/components/ui/input-group"
import { SearchIcon, CheckIcon } from "lucide-react"

/**
 * Wadah akar daftar perintah dan state filter milik `cmdk`.
 *
 * @param props - Props bawaan `CommandPrimitive`.
 * @returns Elemen `CommandPrimitive` dengan `data-slot="command"`.
 */
function Command({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive>) {
  return (
    <CommandPrimitive
      data-slot="command"
      className={cn(
        "flex size-full flex-col overflow-hidden rounded-xl! bg-popover p-1 text-popover-foreground",
        className
      )}
      {...props}
    />
  )
}

/**
 * Membungkus palet {@link Command} di dalam modal `Dialog`.
 *
 * Judul dan deskripsi diberi kelas `sr-only` agar tetap terbaca pembaca layar
 * tanpa memakan ruang visual di bagian atas modal pencarian.
 *
 * @param props - Props `Dialog` ditambah judul, deskripsi, `className`, dan `showCloseButton`.
 * @param props.title - Judul aksesibilitas dialog (bawaan: `"Command Palette"`).
 * @param props.description - Deskripsi aksesibilitas dialog.
 * @param props.children - Biasanya berisi komponen `<Command>` lengkap.
 * @param props.className - Kelas CSS tambahan untuk `DialogContent`.
 * @param props.showCloseButton - Menampilkan tombol silang penutup (bawaan: `false`).
 * @returns Modal dialog pencarian perintah.
 */
function CommandDialog({
  title = "Command Palette",
  description = "Search for a command to run...",
  children,
  className,
  showCloseButton = false,
  ...props
}: React.ComponentProps<typeof Dialog> & {
  title?: string
  description?: string
  className?: string
  showCloseButton?: boolean
}) {
  return (
    <Dialog {...props}>
      <DialogHeader className="sr-only">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
      </DialogHeader>
      <DialogContent
        className={cn(
          "top-1/3 translate-y-0 overflow-hidden rounded-xl! p-0",
          className
        )}
        showCloseButton={showCloseButton}
      >
        {children}
      </DialogContent>
    </Dialog>
  )
}

/**
 * Input pencarian `cmdk` yang dibungkus `InputGroup` beserta ikon kaca pembesar.
 *
 * @param props - Props bawaan `CommandPrimitive.Input`.
 * @returns Input teks pencarian dengan tinggi minimal 44px (`min-h-11`).
 */
function CommandInput({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Input>) {
  return (
    <div data-slot="command-input-wrapper" className="p-2 pb-1">
      <InputGroup className="min-h-11 rounded-lg border-input bg-card shadow-none *:data-[slot=input-group-addon]:pl-3">
        <CommandPrimitive.Input
          data-slot="command-input"
          className={cn(
            "min-h-11 w-full text-sm outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
            className
          )}
          {...props}
        />
        <InputGroupAddon>
          <SearchIcon className="size-4 shrink-0 opacity-60" />
        </InputGroupAddon>
      </InputGroup>
    </div>
  )
}

/**
 * Area daftar hasil perintah yang dapat digulir secara vertikal.
 *
 * @param props - Props bawaan `CommandPrimitive.List`.
 * @returns Daftar gulir hasil perintah dengan tinggi maksimum `max-h-72`.
 */
function CommandList({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.List>) {
  return (
    <CommandPrimitive.List
      data-slot="command-list"
      className={cn(
        "no-scrollbar max-h-72 scroll-py-1 overflow-x-hidden overflow-y-auto outline-none",
        className
      )}
      {...props}
    />
  )
}

/**
 * Tampilan pesan kosong yang otomatis muncul saat filter tidak menemukan hasil.
 *
 * @param props - Props bawaan `CommandPrimitive.Empty`.
 * @returns Elemen pesan kosong terpusat.
 */
function CommandEmpty({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return (
    <CommandPrimitive.Empty
      data-slot="command-empty"
      className={cn("py-6 text-center text-sm", className)}
      {...props}
    />
  )
}

/**
 * Pengelompokan item perintah beserta gaya heading kelompok (`[cmdk-group-heading]`).
 *
 * @param props - Props bawaan `CommandPrimitive.Group`.
 * @returns Wadah grup item perintah.
 */
function CommandGroup({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        "overflow-hidden p-1 text-foreground **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

/**
 * Garis pemisah horizontal tipis di antara dua grup perintah.
 *
 * @param props - Props bawaan `CommandPrimitive.Separator`.
 * @returns Elemen garis pemisah `1px`.
 */
function CommandSeparator({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Separator>) {
  return (
    <CommandPrimitive.Separator
      data-slot="command-separator"
      className={cn("-mx-1 h-px bg-border", className)}
      {...props}
    />
  )
}

/**
 * Satu baris opsi yang dapat dipilih dengan klik atau keyboard.
 *
 * Menyertakan ikon centang (`CheckIcon`) yang hanya tampak ketika item memiliki
 * atribut `data-checked="true"` dan tidak memiliki elemen `CommandShortcut`.
 *
 * @param props - Props bawaan `CommandPrimitive.Item`.
 * @returns Elemen baris item dengan target sentuh minimal 44px (`min-h-11`).
 */
function CommandItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        "group/command-item relative flex min-h-11 cursor-default items-center gap-2 rounded-lg px-3 py-2 text-sm outline-hidden select-none data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-muted data-selected:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-selected:*:[svg]:text-foreground",
        className
      )}
      {...props}
    >
      {children}
      <CheckIcon className="ml-auto opacity-0 group-has-data-[slot=command-shortcut]/command-item:hidden group-data-[checked=true]/command-item:opacity-100" />
    </CommandPrimitive.Item>
  )
}

/**
 * Label pintasan keyboard (misalnya `Ctrl+K`) di sisi kanan baris item perintah.
 *
 * @param props - Props standar elemen `<span>`.
 * @returns Elemen `<span>` yang otomatis rata kanan (`ml-auto`).
 */
function CommandShortcut({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="command-shortcut"
      className={cn(
        "ml-auto text-xs tracking-widest text-muted-foreground group-data-selected/command-item:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
}
