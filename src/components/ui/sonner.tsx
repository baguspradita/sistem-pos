/**
 * @file Komponen pembungkus notifikasi toast (`Toaster`) berbasis Sonner v2.
 *
 * File ini memakai `"use client"` karena toast dirender dan dikelola secara
 * dinamis di browser. Pengaturan default di sini menyesuaikan kebutuhan aplikasi:
 * - Posisi kanan atas (`top-right`) dengan jarak aman dari topbar `h-16`.
 * - Label ARIA Bahasa Indonesia untuk wadah toast dan tombol tutup.
 * - Gaya visual, ukuran tombol tutup `44x44px`, dan `min-height: 44px` untuk
 *   tombol aksi toast diatur berpasangan di `src/app/globals.css`
 *   (selektor `[data-sonner-toaster]`, `[data-close-button]`, dan `[data-button]`).
 */
"use client"

import { Toaster as Sonner, type ToasterProps } from "sonner"
import {
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
  OctagonXIcon,
  Loader2Icon,
  XIcon,
} from "lucide-react"

// Jarak desktop: melewati topbar h-16 (64px) dengan ruang 12px di atas dan 20px di kanan.
const DEFAULT_TOASTER_OFFSET: ToasterProps["offset"] = { top: 76, right: 20 }
// Jarak mobile: melewati header h-16 (64px) dengan ruang 8px di atas serta margin samping 16px di layar 375px.
const DEFAULT_MOBILE_TOASTER_OFFSET: ToasterProps["mobileOffset"] = {
  top: 72,
  left: 16,
  right: 16,
}
// Lama toast tampil otomatis sebelum menghilang (3,8 detik).
const DEFAULT_TOAST_DURATION_MS = 3800
// Batas jumlah toast yang terlihat bersamaan agar layar tetap rapi.
const DEFAULT_VISIBLE_TOASTS = 4
// Jarak vertikal antar toast (dalam piksel).
const DEFAULT_TOAST_GAP = 10
// Arah geser jari/pointer untuk menutup toast secara manual.
const DEFAULT_SWIPE_DIRECTIONS: ToasterProps["swipeDirections"] = [
  "right",
  "top",
]

/**
 * Merender wadah global notifikasi toast Sonner dengan konfigurasi standar POS UMKM.
 *
 * Memasang ikon Lucide bertanda `aria-hidden="true"` (makna status disampaikan
 * lewat teks toast), menyambungkan variabel warna tema CSS (`--card`,
 * `--foreground`, `--control-border`, `--radius`), serta mempertahankan
 * `pointer-events-auto` agar toast tetap interaktif meski ada dialog terbuka.
 * Ikon `Loader2Icon` memakai `animate-spin` hanya untuk status proses loading aktif.
 *
 * @param props - Props standar `ToasterProps` dari Sonner untuk menimpa nilai bawaan bila perlu.
 * @returns Elemen `Toaster` Sonner yang sudah dikonfigurasi.
 */
const Toaster = ({
  theme = "light",
  position = "top-right",
  offset = DEFAULT_TOASTER_OFFSET,
  mobileOffset = DEFAULT_MOBILE_TOASTER_OFFSET,
  visibleToasts = DEFAULT_VISIBLE_TOASTS,
  gap = DEFAULT_TOAST_GAP,
  swipeDirections = DEFAULT_SWIPE_DIRECTIONS,
  duration = DEFAULT_TOAST_DURATION_MS,
  closeButton = true,
  containerAriaLabel = "Notifikasi",
  className,
  icons,
  style,
  toastOptions,
  ...props
}: ToasterProps) => {
  return (
    <Sonner
      theme={theme}
      position={position}
      offset={offset}
      mobileOffset={mobileOffset}
      visibleToasts={visibleToasts}
      gap={gap}
      swipeDirections={swipeDirections}
      duration={duration}
      closeButton={closeButton}
      containerAriaLabel={containerAriaLabel}
      className={
        className
          ? `toaster group pointer-events-auto ${className}`
          : "toaster group pointer-events-auto"
      }
      icons={{
        success: (
          <CircleCheckIcon
            className="size-4"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        ),
        info: (
          <InfoIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
        ),
        warning: (
          <TriangleAlertIcon
            className="size-4"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        ),
        error: (
          <OctagonXIcon
            className="size-4"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        ),
        loading: (
          <Loader2Icon
            className="size-4 animate-spin"
            strokeWidth={1.75}
            aria-hidden="true"
          />
        ),
        close: (
          <XIcon className="size-4" strokeWidth={1.75} aria-hidden="true" />
        ),
        ...icons,
      }}
      style={
        {
          "--normal-bg": "var(--card)",
          "--normal-text": "var(--foreground)",
          "--normal-border": "var(--control-border)",
          "--border-radius": "var(--radius)",
          ...style,
        } as React.CSSProperties
      }
      toastOptions={{
        ...toastOptions,
        // Menjamin label tombol tutup tetap berbahasa Indonesia jika pemanggil tidak mengirim nilai khusus.
        closeButtonAriaLabel:
          toastOptions?.closeButtonAriaLabel ?? "Tutup notifikasi",
        classNames: {
          toast: "cn-toast",
          ...toastOptions?.classNames,
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
