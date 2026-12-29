/**
 * @file Komponen input teks standar `Input` bergaya shadcn/ui.
 *
 * File ini tidak memakai `"use client"`, sehingga dapat dirender di Server
 * Component maupun Client Component. Menggunakan tinggi minimal `min-h-11` (44px)
 * agar ramah sentuhan, serta `text-base md:text-sm` agar browser mobile (terutama
 * iOS Safari) tidak melakukan auto-zoom saat kolom input difokuskan.
 */
import * as React from "react"
import { cn } from "cn"

/**
 * Elemen `<input>` terstandarisasi dengan gaya fokus, invalid, disabled, dan dark mode.
 *
 * @param props - Props standar elemen HTML `<input>`.
 * @param props.className - Kelas CSS tambahan yang digabung lewat `cn()`.
 * @param props.type - Tipe input HTML (misalnya `"text"`, `"email"`, `"password"`, `"number"`).
 * @returns Elemen `<input>` dengan atribut `data-slot="input"`.
 */
function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        "min-h-11 w-full min-w-0 rounded-lg border border-input bg-card px-3 py-2 text-base transition-colors outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 md:text-sm dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
        className
      )}
      {...props}
    />
  )
}

export { Input }
