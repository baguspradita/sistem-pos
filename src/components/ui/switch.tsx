/**
 * @file Komponen sakelar aktif/nonaktif (`Switch`) bergaya shadcn/ui berbasis Radix UI.
 *
 * File ini memakai `"use client"` karena mengelola state toggle dan interaksi
 * keyboard/pointer di browser. Pseudo-elemen `after:-inset-x-0.5 after:-inset-y-2.5`
 * memperluas area sentuh tak kasat mata agar sakelar tetap mudah diketuk di layar
 * mobile tanpa memperbesar bentuk visualnya.
 */
"use client"

import * as React from "react"
import { cn } from "cn"
import { Switch as SwitchPrimitive } from "radix-ui"

/**
 * Tombol sakelar biner (on/off) yang aksesibel untuk pengaturan aplikasi.
 *
 * Menggunakan utilitas `group/switch` dan atribut `data-size` supaya elemen
 * `Thumb` (bulatan di dalam sakelar) bergeser sesuai ukuran dan status
 * `data-checked`/`data-unchecked`.
 *
 * @param props - Props standar `SwitchPrimitive.Root` beserta ukuran tambahan.
 * @param props.size - `"default"` (`h-6 w-11`) atau `"sm"` (`h-4 w-7`).
 * @returns Elemen sakelar toggle berbasis Radix Switch.
 */
function Switch({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof SwitchPrimitive.Root> & {
  size?: "sm" | "default"
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch relative inline-flex shrink-0 items-center rounded-full border border-transparent transition-all outline-none group-has-[:focus-visible]/field-label:border-transparent group-has-[:focus-visible]/field-label:ring-0 after:absolute after:-inset-x-0.5 after:-inset-y-2.5 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 data-[size=default]:h-6 data-[size=default]:w-11 data-[size=sm]:h-4 data-[size=sm]:w-7 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:bg-primary data-unchecked:bg-input dark:data-unchecked:bg-input/80 data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className
      )}
      {...props}
    >
      {/* Bulatan indikator posisi yang bergeser otomatis mengikuti data-checked dan data-size. */}
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block rounded-full bg-background ring-0 transition-transform group-data-[size=default]/switch:size-5 group-data-[size=sm]/switch:size-3 group-data-[size=default]/switch:data-checked:translate-x-5 group-data-[size=sm]/switch:data-checked:translate-x-3 dark:data-checked:bg-primary-foreground group-data-[size=default]/switch:data-unchecked:translate-x-0.5 group-data-[size=sm]/switch:data-unchecked:translate-x-0.5 dark:data-unchecked:bg-foreground"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
