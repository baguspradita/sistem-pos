/**
 * @file Kumpulan primitif tabel HTML semantik (`Table`) bergaya shadcn/ui.
 *
 * File ini memakai `"use client"` mengikuti konvensi shadcn/ui. Komponen
 * utamanya (`Table`) membungkus `<table>` dengan wadah `overflow-x-auto` agar
 * tabel lebar tetap bisa digulir ke samping pada layar mobile tanpa merusak
 * lebar tata letak halaman.
 */
"use client"

import * as React from "react"
import { cn } from "cn"

/**
 * Pembungkus utama tabel dengan area gulir horizontal responsif (`overflow-x-auto`).
 *
 * @param props - Props standar elemen `<table>`.
 * @returns Elemen `<table>` di dalam kontainer `data-slot="table-container"`.
 */
function Table({ className, ...props }: React.ComponentProps<"table">) {
  return (
    <div
      data-slot="table-container"
      className="relative w-full overflow-x-auto"
    >
      <table
        data-slot="table"
        className={cn("w-full caption-bottom text-sm", className)}
        {...props}
      />
    </div>
  )
}

/**
 * Bagian kepala tabel (`<thead>`) yang memberi garis bawah pada setiap baris judul kolom.
 *
 * @param props - Props standar elemen `<thead>`.
 * @returns Elemen `<thead>`.
 */
function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={cn("[&_tr]:border-b", className)}
      {...props}
    />
  )
}

/**
 * Bagian isi utama tabel (`<tbody>`) dengan penghapusan garis bawah pada baris terakhir.
 *
 * @param props - Props standar elemen `<tbody>`.
 * @returns Elemen `<tbody>`.
 */
function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn("[&_tr:last-child]:border-0", className)}
      {...props}
    />
  )
}

/**
 * Bagian ringkasan/kaki tabel (`<tfoot>`), misalnya untuk menampilkan baris total angka.
 *
 * @param props - Props standar elemen `<tfoot>`.
 * @returns Elemen `<tfoot>` dengan latar lembut dan teks tebal (`font-medium`).
 */
function TableFooter({ className, ...props }: React.ComponentProps<"tfoot">) {
  return (
    <tfoot
      data-slot="table-footer"
      className={cn(
        "border-t bg-muted/50 font-medium [&>tr]:last:border-b-0",
        className
      )}
      {...props}
    />
  )
}

/**
 * Satu baris tabel (`<tr>`) dengan efek sorot saat hover, baris ter-expand, atau terpilih.
 *
 * @param props - Props standar elemen `<tr>`.
 * @returns Elemen `<tr>`.
 */
function TableRow({ className, ...props }: React.ComponentProps<"tr">) {
  return (
    <tr
      data-slot="table-row"
      className={cn(
        "border-b transition-colors hover:bg-muted/50 has-aria-expanded:bg-muted/50 data-[state=selected]:bg-muted",
        className
      )}
      {...props}
    />
  )
}

/**
 * Sel judul kolom (`<th>`) dengan tinggi `h-11` (44px) dan teks satu baris (`whitespace-nowrap`).
 *
 * @param props - Props standar elemen `<th>`.
 * @returns Elemen `<th>` yang rapi untuk header maupun kolom checkbox.
 */
function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "h-11 px-3 text-left align-middle font-medium whitespace-nowrap text-foreground [&:has([role=checkbox])]:pr-0",
        className
      )}
      {...props}
    />
  )
}

/**
 * Sel data biasa (`<td>`) dengan padding seimbang dan penyejajaran vertikal di tengah.
 *
 * @param props - Props standar elemen `<td>`.
 * @returns Elemen `<td>`.
 */
function TableCell({ className, ...props }: React.ComponentProps<"td">) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "px-3 py-3 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0",
        className
      )}
      {...props}
    />
  )
}

/**
 * Keterangan atau judul deskriptif tabel (`<caption>`) yang tampil di bawah tabel (`caption-bottom`).
 *
 * @param props - Props standar elemen `<caption>`.
 * @returns Elemen `<caption>`.
 */
function TableCaption({
  className,
  ...props
}: React.ComponentProps<"caption">) {
  return (
    <caption
      data-slot="table-caption"
      className={cn("mt-4 text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
}
