/**
 * Halaman Manajemen Katalog (`/dashboard/catalog`).
 *
 * File ini adalah **Server Component** di Next.js 16 App Router (secara default
 * seluruh komponen di dalam `src/app/` berjalan di server tanpa directive `"use client"`).
 * Keuntungannya:
 * - Kode autentikasi, RBAC, dan pemanggilan service database tetap berada di server
 *   dan tidak pernah dikirim ke bundle JavaScript browser.
 * - Halaman dapat langsung berupa fungsi `async` dan memuat data awal sebelum HTML
 *   dikirim ke pengguna sehingga tampilan awal cepat tanpa layar loading tambahan.
 * - Hanya data hasil serialisasi yang dibutuhkan yang diteruskan sebagai props ke
 *   Client Component (`CatalogManagement`).
 */
import { redirect } from "next/navigation";
import { CatalogManagement } from "@/components/dashboard/catalog-management";
import type {
  SerializedCategory,
  SerializedItemSummary,
  SerializedUnit,
} from "@/components/dashboard/catalog-types";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import { AuthError, canAccess, requireAuth } from "@/lib/auth/rbac";
import {
  listCategories,
  listItems,
  listUnits,
} from "@/services/catalog.service";
import { toTenantContext } from "@/services/tenant-context";
import { getTenantSettings } from "@/services/tenant.service";

/**
 * Konfigurasi segmen rute Next.js: memaksa halaman dirender ulang secara dinamis
 * pada setiap request (tanpa prerender statis saat build).
 *
 * Hal ini penting untuk halaman dashboard privat karena data sesi pengguna, hak
 * akses (RBAC), dan isi katalog berubah sewaktu-waktu. Catatan Next.js 16: opsi
 * `dynamic` dipakai pada model caching klasik ketika fitur `cacheComponents` tidak
 * diaktifkan.
 */
export const dynamic = "force-dynamic";

/**
 * Mengambil sesi pengguna yang sedang login dari cookie/token server.
 *
 * Helper ini membungkus `requireAuth()` untuk membedakan dua jenis error:
 * - `AuthError` (sesi kosong, tidak valid, atau kedaluwarsa): diubah menjadi `null`
 *   agar pemanggil dapat mengarahkan pengguna ke `/login` secara rapi.
 * - Error lain (mis. gangguan jaringan atau database): tetap dilempar ulang supaya
 *   ditangani oleh error boundary Next.js dan tidak disamarkan sebagai gagal login.
 */
async function resolveAuthenticatedSession() {
  try {
    return await requireAuth();
  } catch (error) {
    if (error instanceof AuthError) {
      return null;
    }
    throw error;
  }
}

/**
 * Komponen halaman utama katalog berbasis server.
 *
 * Alur end-to-end setiap kali pengguna membuka `/dashboard/catalog`:
 * 1. Verifikasi autentikasi sesi; bila belum login, redirect ke `/login`.
 * 2. Verifikasi otorisasi RBAC (`items:view`); bila tidak berizin, tampilkan 403.
 * 3. Muat item, kategori, satuan, dan pengaturan usaha secara paralel (`Promise.all`).
 * 4. Ubah nilai `Date` menjadi string ISO agar aman melewati batas Server -> Client.
 * 5. Teruskan data awal dan bendera hak ubah (`canEdit`) ke Client Component.
 */
export default async function CatalogPage() {
  // Langkah 1: Autentikasi. `redirect()` di Server Component menghentikan eksekusi
  // render dan langsung mengirim respons pengalihan HTTP ke `/login`.
  const session = await resolveAuthenticatedSession();
  if (!session) {
    redirect("/login");
  }

  // Langkah 2: Otorisasi (RBAC). Pengguna sudah login, tetapi perannya belum tentu
  // boleh membuka katalog. Mengembalikan komponen tampilan 403 mencegah kebocoran data.
  if (!canAccess(session.role, "items:view")) {
    return (
      <ForbiddenView
        title="Akses Ditolak (403)"
        description="Anda tidak memiliki izin untuk mengakses halaman katalog."
      />
    );
  }

  // Langkah 3: Ambil konteks tenant dari sesi agar seluruh query otomatis terisolasi
  // pada data usaha milik pengguna tersebut (multi-tenant scoping).
  const ctx = toTenantContext(session);

  // `Promise.all` menjalankan keempat query secara paralel di server, bukan berurutan.
  // Pola ini menghindari request waterfall sehingga total waktu tunggu mendekati
  // durasi query paling lambat, bukan jumlah seluruh durasi query.
  const [itemsList, categoriesList, unitsList, tenantSettings] =
    await Promise.all([
      listItems(ctx),
      listCategories(ctx),
      listUnits(ctx),
      getTenantSettings(ctx),
    ]);

  // Langkah 4: Serialisasi batas Server Component -> Client Component.
  // Payload RSC (React Server Components) paling aman dan konsisten mengirim nilai
  // primitif/plain JSON. Objek `Date` diubah menjadi string ISO 8601 (`.toISOString()`)
  // agar cocok dengan tipe `Serialized*` dan tidak menimbulkan mismatch hidrasi.
  const serializedItems: SerializedItemSummary[] = itemsList.map((item) => ({
    ...item,
    createdAt: item.createdAt.toISOString(),
    updatedAt: item.updatedAt.toISOString(),
  }));

  const serializedCategories: SerializedCategory[] = categoriesList.map(
    (category) => ({
      ...category,
      createdAt: category.createdAt.toISOString(),
    }),
  );

  const serializedUnits: SerializedUnit[] = unitsList.map((unit) => ({
    ...unit,
    createdAt: unit.createdAt.toISOString(),
  }));

  // Bendera hak edit untuk menyesuaikan tampilan kontrol UI (mis. tombol tambah/ubah).
  // Catatan keamanan: pengecekan di UI hanya demi pengalaman pengguna; validasi izin
  // yang sesungguhnya tetap wajib ditegakkan kembali pada setiap API endpoint server.
  const canEdit = session.role === "owner";

  return (
    <div className="mx-auto max-w-6xl">
      {/*
        Batas Server -> Client: seluruh interaktivitas (pencarian, filter, dialog
        tambah/edit item, mutasi API) ditangani oleh Client Component ini dengan data
        awal yang sudah siap pakai dari server (tanpa flicker kosong saat mount).
      */}
      <CatalogManagement
        initialItems={serializedItems}
        initialCategories={serializedCategories}
        initialUnits={serializedUnits}
        moduleStock={tenantSettings.moduleStock}
        timezone={tenantSettings.timezone}
        canEdit={canEdit}
      />
    </div>
  );
}
