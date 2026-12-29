/**
 * @file layout.tsx
 * Root Layout (Server Component) di Next.js 16 App Router.
 *
 * Peran file ini:
 * - Menjadi kerangka HTML (`<html>` dan `<body>`) yang membungkus seluruh halaman aplikasi.
 * - Memuat font Google melalui `next/font/google` dan menempelkan variabel CSS-nya ke `<html>`.
 * - Memasang komponen notifikasi global `<Toaster />` agar semua halaman dapat memicu toast.
 *
 * Karena tidak memiliki directive `"use client"`, file ini dirender di server secara default.
 */
import type { Metadata } from "next";
import { JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import { Toaster } from "@/components/ui/sonner";
import { APP_PAGE_TITLE } from "@/lib/constants/brand";
import "./globals.css";

/**
 * Font utama antarmuka (Plus Jakarta Sans).
 * `variable` menghasilkan class CSS yang mengikat nilai `--font-plus-jakarta-sans`
 * untuk dipakai oleh tema Tailwind di `globals.css` (`--font-sans` dan `--font-heading`).
 */
const plusJakartaSans = Plus_Jakarta_Sans({
  variable: "--font-plus-jakarta-sans",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

/**
 * Font monospace (JetBrains Mono) untuk angka, kode, SKU, nominal, dan countdown
 * agar lebar tiap digit sejajar dan mudah dibaca kasir.
 */
const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
});

/**
 * Metadata dokumen bawaan aplikasi (Next.js Metadata API).
 * Nilai ini otomatis dirender menjadi tag `<title>` dan `<meta name="description">`
 * kecuali ditimpa oleh `metadata` pada halaman turunan tertentu.
 */
export const metadata: Metadata = {
  title: APP_PAGE_TITLE,
  description:
    "Aplikasi kasir digital, manajemen staf, dan pengaturan usaha untuk UMKM Indonesia.",
};

/**
 * Komponen tata letak akar yang membungkus setiap route di bawah `src/app`.
 *
 * @param props Properti layout dari Next.js.
 * @param props.children Konten halaman atau layout bersarang yang sedang diakses pengguna.
 */
export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="id"
      // Menghindari peringatan hydration mismatch jika atribut HTML diubah ekstensi browser atau tema di klien.
      suppressHydrationWarning
      // Gabungkan variabel CSS kedua font, tinggi penuh, dan perataan teks halus (antialiased).
      className={`${plusJakartaSans.variable} ${jetbrainsMono.variable} h-full antialiased`}
    >
      <body
        suppressHydrationWarning
        className="min-h-full flex flex-col bg-background text-foreground"
      >
        {/* Area konten utama dari route aktif yang sedang dibuka */}
        {children}
        {/* Container toast global berbasis Sonner (Client Component) untuk notifikasi seluruh aplikasi */}
        <Toaster />
      </body>
    </html>
  );
}
