/**
 * @file use-pos-viewport.ts
 * Kumpulan custom React hook ringan untuk mendeteksi ukuran layar desktop dan
 * status render sisi klien (hydration-safe) pada komponen POS.
 *
 * Mengapa memakai `useSyncExternalStore` alih-alih `useState` + `useEffect`?
 * Karena `useSyncExternalStore` menyediakan snapshot terpisah untuk server (SSR)
 * dan browser (klien), sehingga mencegah hydration mismatch di Next.js App Router
 * sekaligus mengikuti perubahan ukuran jendela/breakpoint secara reaktif.
 */
"use client";

import { useSyncExternalStore } from "react";

/**
 * Mendaftarkan listener perubahan media query desktop (`min-width: 768px`).
 * Browser akan memanggil `callback` saat pengguna mengubah ukuran jendela
 * atau memutar perangkat melewati batas `768px`.
 *
 * @param callback Fungsi pemicu re-render dari `useSyncExternalStore`.
 * @returns Fungsi pembersih untuk melepas event listener saat komponen unmount.
 */
function subscribeDesktopMedia(callback: () => void): () => void {
  const media = window.matchMedia("(min-width: 768px)");
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

/**
 * Mengambil status saat ini apakah viewport browser memenuhi lebar desktop (`>= 768px`).
 *
 * @returns `true` jika layar selebar desktop/tablet landscape, `false` jika mobile.
 */
function getDesktopSnapshot(): boolean {
  return window.matchMedia("(min-width: 768px)").matches;
}

/**
 * Snapshot default saat render di server (SSR), tempat objek `window` belum tersedia.
 * Mengembalikan `true` agar struktur awal konsisten memakai layout Dialog desktop.
 *
 * @returns Nilai fallback desktop (`true`).
 */
function getDesktopServerSnapshot(): boolean {
  return true;
}

/**
 * Menentukan apakah modal POS harus dirender sebagai `Dialog` tengah (desktop `>= 768px`)
 * atau sebagai `Sheet` bottom drawer (mobile `< 768px`).
 *
 * @returns `true` untuk tampilan desktop (`Dialog`), `false` untuk mobile (`Sheet`).
 */
export function useIsDesktopModal(): boolean {
  return useSyncExternalStore(
    subscribeDesktopMedia,
    getDesktopSnapshot,
    getDesktopServerSnapshot,
  );
}

/**
 * Fungsi subscribe kosong untuk `useIsClient` karena status "sudah berada di browser"
 * tidak berubah lagi setelah hydration selesai.
 *
 * @returns Fungsi cleanup kosong.
 */
function subscribeNoop(): () => void {
  return () => {};
}

/**
 * Mengetahui apakah komponen sudah aktif di browser (client-side).
 * Berguna untuk menjaga API khusus browser seperti `createPortal(..., document.body)`
 * agar tidak dieksekusi saat server-side rendering (SSR).
 *
 * @returns `true` saat berjalan di browser, `false` saat SSR.
 */
export function useIsClient(): boolean {
  return useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );
}