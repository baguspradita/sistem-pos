/**
 * @file Layout bersama untuk seluruh halaman dashboard (`/dashboard/*`).
 *
 * File ini adalah **Server Component** di Next.js 16 App Router yang membungkus
 * setiap `page.tsx` di dalam folder `src/app/dashboard/`.
 * Peran utamanya:
 * - Memeriksa sesi login pengguna sebelum kerangka dashboard dirender.
 * - Meneruskan data `session` ke Client Component `DashboardShell` (sidebar,
 *   header, dan navigasi responsif).
 *
 * Catatan keamanan: pengecekan sesi di layout berfungsi sebagai gerbang tampilan,
 * namun setiap `page.tsx` dan endpoint API tetap wajib memeriksa autentikasi serta
 * RBAC secara mandiri (defense-in-depth).
 */
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { getSession } from "@/lib/auth/session";

/**
 * Memaksa Next.js merender layout secara dinamis pada setiap request agar status
 * sesi pengguna selalu segar dan tidak pernah ter-cache statis saat build.
 */
export const dynamic = "force-dynamic";

/**
 * Komponen pembungkus root untuk semua rute di bawah `/dashboard`.
 *
 * Alur eksekusi:
 * 1. Ambil sesi aktif melalui `getSession()`.
 * 2. Jika belum login (`null`), hentikan render dan redirect ke `/login`.
 * 3. Bungkus konten halaman (`children`) dengan `DashboardShell`.
 */
export default async function DashboardLayout({
  children,
}: {
  children: ReactNode;
}) {
  // Guard sesi: `getSession()` mengembalikan `null` jika cookie sesi kosong,
  // tidak valid, atau kedaluwarsa; `redirect()` langsung mengarahkan ke `/login`.
  const session = await getSession();
  if (!session) {
    redirect("/login");
  }

  // `DashboardShell` adalah Client Component yang menerima `session` dari server
  // lalu merender navigasi/header di sekeliling halaman aktif (`children`).
  return <DashboardShell session={session}>{children}</DashboardShell>;
}