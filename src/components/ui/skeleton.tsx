/**
 * @file Komponen placeholder pemuatan (`Skeleton`) bergaya shadcn/ui.
 *
 * File ini tidak memakai `"use client"`, sehingga dapat dirender langsung
 * sebagai Server Component maupun Client Component. Komponen sengaja memakai
 * latar statis (`bg-muted`) tanpa animasi loop dekoratif seperti `animate-pulse`
 * agar tampilan saat menunggu data tetap tenang dan nyaman dilihat.
 */
import { cn } from "cn"

/**
 * Menampilkan blok placeholder berbentuk persegi panjang membulat selama data dimuat.
 *
 * Atur lebar dan tinggi placeholder melalui prop `className` (contoh: `h-4 w-32`).
 *
 * @param props - Props standar elemen `<div>` termasuk `className`.
 * @returns Elemen `<div>` penanda posisi konten yang sedang dimuat.
 */
function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      className={cn("rounded-md bg-muted", className)}
      {...props}
    />
  )
}

export { Skeleton }
