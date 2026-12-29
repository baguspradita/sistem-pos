"use client"

/**
 * @file Komponen label formulir `Label` bergaya shadcn/ui di atas Radix UI `Label`.
 *
 * Mempermudah aksesibilitas formulir karena mengklik label akan memfokuskan
 * input yang terhubung lewat `htmlFor`/`id`, serta otomatis meredup ketika
 * grup atau input pasangannya (`peer`) berstatus nonaktif. Wajib `"use client"`
 * karena mengimpor primitive dari `radix-ui`.
 */
import * as React from "react"
import { cn } from "cn"
import { Label as LabelPrimitive } from "radix-ui"

/**
 * Menampilkan teks label yang terhubung secara aksesibel ke kontrol formulir.
 *
 * @param props - Props bawaan `LabelPrimitive.Root` (termasuk `htmlFor`).
 * @param props.className - Kelas CSS tambahan yang digabung lewat `cn()`.
 * @returns Elemen label Radix dengan `data-slot="label"`.
 */
function Label({
  className,
  ...props
}: React.ComponentProps<typeof LabelPrimitive.Root>) {
  return (
    <LabelPrimitive.Root
      data-slot="label"
      className={cn(
        "flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
        className
      )}
      {...props}
    />
  )
}

export { Label }
