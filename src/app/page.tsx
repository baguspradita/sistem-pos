/**
 * @file page.tsx
 * Halaman akar (`/`) pada Next.js 16 App Router (Server Component).
 *
 * File ini tidak merender tampilan UI apa pun, melainkan langsung mengarahkan pengguna
 * berdasarkan status sesi login yang diperiksa di sisi server.
 */
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";

/**
 * Memaksa halaman selalu dirender dinamis pada setiap request (bukan di-cache statis saat build),
 * karena arah redirect bergantung pada cookie sesi pengguna yang sedang mengakses.
 */
export const dynamic = "force-dynamic";

/**
 * Gerbang masuk utama aplikasi (`/`).
 * Jika cookie sesi valid ditemukan di server, arahkan ke `/dashboard`.
 * Jika belum masuk, arahkan ke `/login`.
 */
export default async function HomePage() {
  const session = await getSession();
  if (session) {
    // Di Next.js App Router, `redirect()` melempar exception internal sehingga eksekusi langsung berhenti.
    redirect("/dashboard");
  }
  redirect("/login");
}
