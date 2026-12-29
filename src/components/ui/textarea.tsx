/**
 * @file Komponen input teks multi-baris (`Textarea`) bergaya shadcn/ui.
 *
 * File ini tidak memakai `"use client"`, sehingga dapat digunakan di Server
 * Component maupun Client Component. Kelas `field-sizing-content` membuat tinggi
 * otomatis mengikuti isi teks pada browser yang mendukung, sedangkan ukuran
 * font `text-base md:text-sm` mencegah zoom otomatis pada input di iOS Safari.
 */
import * as React from "react"
import { cn } from "cn"

/**
 * Merender elemen `<textarea>` dengan styling fokus, nonaktif, dan validasi (`aria-invalid`).
 *
 * @param props - Props standar elemen HTML `<textarea>`.
 * @returns Elemen input multi-baris siap pakai.
 */
function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-24 w-full rounded-lg border border-input bg-card px-3 py-2.5 text-base transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
