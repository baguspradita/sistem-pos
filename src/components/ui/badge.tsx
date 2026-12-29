/**
 * @file Komponen lencana status `Badge` bergaya shadcn/ui berbasis CVA dan Radix `Slot`.
 *
 * File ini tidak memakai `"use client"`, sehingga aman dipakai di Server Component
 * maupun Client Component. Cocok untuk menampilkan status transaksi, peran pengguna,
 * atau label kategori singkat.
 */
import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

/**
 * Definisi variasi warna dan bentuk `Badge` menggunakan `cva`.
 *
 * Menyediakan varian standar shadcn (`default`, `secondary`, `destructive`,
 * `outline`, `ghost`, `link`) serta varian semantik proyek (`success`,
 * `warning`, `danger`, `info`, `neutral`).
 */
const badgeVariants = cva(
  "group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-4xl border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-all focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground [a]:hover:bg-primary/80",
        secondary:
          "bg-secondary text-secondary-foreground [a]:hover:bg-secondary/80",
        destructive:
          "bg-destructive/10 text-destructive focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:focus-visible:ring-destructive/40 [a]:hover:bg-destructive/20",
        outline:
          "border-border text-foreground [a]:hover:bg-muted [a]:hover:text-muted-foreground",
        ghost:
          "hover:bg-muted hover:text-muted-foreground dark:hover:bg-muted/50",
        link: "text-primary underline-offset-4 hover:underline",
        success: "border-emerald-800/40 bg-emerald-50 text-emerald-900",
        warning: "border-amber-700/50 bg-amber-50 text-amber-900",
        danger: "border-rose-700/50 bg-rose-50 text-rose-800",
        info: "border-primary-border bg-primary-soft text-primary",
        neutral: "border-border bg-secondary text-muted-foreground",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

/**
 * Menampilkan label lencana kecil untuk status, tag, atau kategori.
 *
 * Jika `asChild` bernilai `true`, komponen memakai `Slot.Root` dari Radix agar
 * gaya badge langsung diterapkan pada elemen anak (misalnya `<a>` atau `<Link>`)
 * tanpa membungkusnya dengan `<span>` tambahan.
 *
 * @param props - Props standar `<span>`, varian `badgeVariants`, dan `asChild`.
 * @param props.className - Kelas CSS tambahan yang digabung lewat `cn()`.
 * @param props.variant - Varian visual badge (bawaan: `"default"`).
 * @param props.asChild - Jika `true`, teruskan gaya ke elemen anak (bawaan: `false`).
 * @returns Elemen `<span>` atau elemen anak yang diberi gaya badge.
 */
function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  // Pilih elemen pembungkus: `Slot.Root` untuk mode `asChild`, atau `<span>` standar.
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
