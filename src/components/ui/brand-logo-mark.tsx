/**
 * @file Komponen ikon logo merek Bagita (`BrandLogoMark`).
 *
 * Merender gambar `/icon-bagita.png` di dalam kotak membulat berwarna utama
 * (`bg-primary`). Sering dipakai sebagai identitas aplikasi sekaligus tampilan
 * cadangan oleh komponen lain (seperti header POS) ketika logo toko belum ada
 * atau gagal dimuat. Komponen ini sendiri tidak memiliki handler `onError`
 * internal, sehingga hanya mengandalkan wadah `bg-primary` dan aset lokal
 * `/icon-bagita.png`.
 */
import * as React from "react"
import { cn } from "cn"

/** Pilihan ukuran logo yang tersedia: kecil (`sm`), sedang (`md`), besar (`lg`). */
type BrandLogoMarkSize = "sm" | "md" | "lg"

/** Kelas ukuran dan radius sudut kotak pembungkus logo untuk setiap opsi `size`. */
const CONTAINER_SIZES: Record<BrandLogoMarkSize, string> = {
  sm: "size-7 rounded-lg",
  md: "size-9 rounded-[10px]",
  lg: "size-12 rounded-xl",
}

/**
 * Ukuran atribut HTML `width`/`height` gambar (dalam piksel).
 * Harus selaras dengan {@link ICON_SIZES} agar browser dapat memesan ruang
 * gambar sebelum file dimuat dan mencegah pergeseran tata letak (CLS).
 */
const ICON_PIXELS: Record<BrandLogoMarkSize, number> = {
  sm: 16,
  md: 22,
  lg: 28,
}

/** Kelas ukuran Tailwind CSS untuk elemen `<img>` di dalam kotak logo. */
const ICON_SIZES: Record<BrandLogoMarkSize, string> = {
  sm: "size-4",
  md: "size-[22px]",
  lg: "size-7",
}

/** Props untuk komponen {@link BrandLogoMark}. */
interface BrandLogoMarkProps {
  /** Ukuran logo merek (bawaan: `"md"`). */
  size?: BrandLogoMarkSize
  /** Kelas CSS tambahan untuk menyesuaikan posisi atau warna wadah luar. */
  className?: string
}

/**
 * Menampilkan tanda logo merek Bagita dalam wadah persegi membulat.
 *
 * Atribut `alt=""` dan `aria-hidden="true"` dipakai karena ikon ini bersifat
 * dekoratif dan biasanya ditampilkan berdampingan dengan teks nama merek.
 *
 * @param props - Ukuran logo (`size`) dan kelas CSS opsional (`className`).
 * @param props.size - Pilihan ukuran: `"sm"`, `"md"`, atau `"lg"` (bawaan: `"md"`).
 * @param props.className - Kelas CSS tambahan yang digabung ke elemen pembungkus.
 * @returns Elemen `<span>` berisi ikon logo Bagita.
 */
function BrandLogoMark({ size = "md", className }: BrandLogoMarkProps) {
  return (
    <span
      data-slot="brand-logo-mark"
      data-size={size}
      className={cn(
        "inline-flex shrink-0 items-center justify-center bg-primary text-primary-foreground",
        CONTAINER_SIZES[size],
        className
      )}
    >
      {/* Komentar `eslint-disable-next-line` harus tetap tepat di atas `<img>` karena ikon statis lokal memakai tag native, bukan `next/image`. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/icon-bagita.png"
        alt=""
        aria-hidden="true"
        width={ICON_PIXELS[size]}
        height={ICON_PIXELS[size]}
        className={cn("object-contain select-none", ICON_SIZES[size])}
      />
    </span>
  )
}

export { BrandLogoMark, type BrandLogoMarkProps }
