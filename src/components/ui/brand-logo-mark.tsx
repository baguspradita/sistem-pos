/**
 * @file Komponen ikon dan lockup logo merek bagita POS (`BrandLogoMark`, `BrandLogoLockup`).
 *
 * - `BrandLogoMark` merender ikon huruf `b` (`/icon-bagita.png`) di dalam kotak
 *   membulat berlatar putih (`bg-white border border-border/80`) agar warna biru
 *   dongker merek tetap kontras dan tajam. Dipakai sebagai identitas aplikasi
 *   sekaligus tampilan cadangan ketika logo toko belum ada atau gagal dimuat.
 * - `BrandLogoLockup` merender logo horizontal lengkap (`b bagita POS`) untuk
 *   latar terang (`/logo-bagita-pos.png`) maupun latar gelap
 *   (`/logo-bagita-pos-light.png`).
 */
import * as React from "react"
import { cn } from "cn"
import { APP_NAME } from "@/lib/constants/brand"

/** Pilihan ukuran ikon logo kotak: kecil (`sm`), sedang (`md`), besar (`lg`). */
type BrandLogoMarkSize = "sm" | "md" | "lg"

/** Pilihan tema latar untuk logo horizontal: `"light"` (untuk latar terang) atau `"dark"` (untuk latar gelap). */
type BrandLogoLockupTone = "light" | "dark"

/** Pilihan ukuran tinggi logo horizontal: kecil (`sm`) atau sedang (`md`). */
type BrandLogoLockupSize = "sm" | "md"

/** Kelas ukuran dan radius sudut kotak pembungkus ikon untuk setiap opsi `size`. */
const CONTAINER_SIZES: Record<BrandLogoMarkSize, string> = {
  sm: "size-7 rounded-lg",
  md: "size-9 rounded-[10px]",
  lg: "size-11 rounded-xl",
}

/**
 * Ukuran atribut HTML `width`/`height` gambar ikon (dalam piksel).
 * Harus selaras dengan {@link ICON_SIZES} agar browser memesan ruang sebelum
 * file dimuat dan mencegah pergeseran tata letak (CLS).
 */
const ICON_PIXELS: Record<BrandLogoMarkSize, number> = {
  sm: 20,
  md: 26,
  lg: 32,
}

/** Kelas ukuran Tailwind CSS untuk elemen `<img>` di dalam kotak ikon. */
const ICON_SIZES: Record<BrandLogoMarkSize, string> = {
  sm: "size-5",
  md: "size-[26px]",
  lg: "size-8",
}

/** Dimensi piksel asli aset PNG lockup horizontal agar rasio aspek tetap presisi. */
const LOCKUP_INTRINSIC_WIDTH = 550
const LOCKUP_INTRINSIC_HEIGHT = 128

/** Sumber file PNG lockup horizontal sesuai warna latar belakang wadahnya. */
const LOCKUP_SOURCES: Record<BrandLogoLockupTone, string> = {
  light: "/logo-bagita-pos.png",
  dark: "/logo-bagita-pos-light.png",
}

/** Kelas tinggi Tailwind CSS untuk logo horizontal (`w-auto` menjaga rasio aspek). */
const LOCKUP_SIZES: Record<BrandLogoLockupSize, string> = {
  sm: "h-7",
  md: "h-8",
}

/** Props untuk komponen {@link BrandLogoMark}. */
interface BrandLogoMarkProps {
  /** Ukuran ikon logo merek (bawaan: `"md"`). */
  size?: BrandLogoMarkSize
  /** Kelas CSS tambahan untuk menyesuaikan posisi atau tampilan wadah luar. */
  className?: string
}

/** Props untuk komponen {@link BrandLogoLockup}. */
interface BrandLogoLockupProps {
  /** Tema latar belakang tempat logo ditampilkan: `"light"` (latar terang) atau `"dark"` (latar gelap). */
  tone?: BrandLogoLockupTone
  /** Ukuran tinggi logo horizontal: `"sm"` (28px) atau `"md"` (32px). */
  size?: BrandLogoLockupSize
  /** Kelas CSS tambahan untuk elemen `<img>`. */
  className?: string
}

/**
 * Menampilkan tanda ikon logo `b` bagita POS dalam wadah persegi membulat putih.
 *
 * Atribut `alt=""` dan `aria-hidden="true"` dipakai karena ikon ini bersifat
 * dekoratif dan biasanya ditampilkan berdampingan dengan teks nama merek/toko.
 *
 * @param props - Ukuran logo (`size`) dan kelas CSS opsional (`className`).
 * @param props.size - Pilihan ukuran: `"sm"`, `"md"`, atau `"lg"` (bawaan: `"md"`).
 * @param props.className - Kelas CSS tambahan yang digabung ke elemen pembungkus.
 * @returns Elemen `<span>` berisi ikon logo bagita POS.
 */
function BrandLogoMark({ size = "md", className }: BrandLogoMarkProps) {
  return (
    <span
      data-slot="brand-logo-mark"
      data-size={size}
      className={cn(
        "inline-flex shrink-0 items-center justify-center border border-border/80 bg-white",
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
        decoding="async"
        className={cn("object-contain select-none", ICON_SIZES[size])}
      />
    </span>
  )
}

/**
 * Menampilkan lockup logo horizontal lengkap `b bagita POS`.
 *
 * Pilih `tone="light"` pada latar terang (kartu putih/abu muda) dan
 * `tone="dark"` pada latar gelap (panel navigasi/header navy).
 *
 * @param props - Tema latar (`tone`), ukuran tinggi (`size`), dan kelas CSS opsional.
 * @param props.tone - Pilihan kontras logo: `"light"` atau `"dark"` (bawaan: `"light"`).
 * @param props.size - Pilihan tinggi logo: `"sm"` atau `"md"` (bawaan: `"md"`).
 * @param props.className - Kelas CSS tambahan yang digabung ke elemen `<img>`.
 * @returns Elemen `<img>` berisi logo horizontal bagita POS.
 */
function BrandLogoLockup({
  tone = "light",
  size = "md",
  className,
}: BrandLogoLockupProps) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      data-slot="brand-logo-lockup"
      data-tone={tone}
      data-size={size}
      src={LOCKUP_SOURCES[tone]}
      alt={APP_NAME}
      width={LOCKUP_INTRINSIC_WIDTH}
      height={LOCKUP_INTRINSIC_HEIGHT}
      decoding="async"
      className={cn(
        "w-auto shrink-0 object-contain select-none",
        LOCKUP_SIZES[size],
        className
      )}
    />
  )
}

export {
  BrandLogoLockup,
  BrandLogoMark,
  type BrandLogoLockupProps,
  type BrandLogoMarkProps,
}
