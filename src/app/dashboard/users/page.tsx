/**
 * @file Halaman Manajemen Pengguna dan Staf (`/dashboard/users`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router untuk mengelola akun
 * staf, peran (role), status aktif, serta penugasan outlet.
 * - Gate RBAC: wajib login dan berperan `owner` (Pemilik usaha).
 * - Data awal: daftar pengguna milik tenant dan daftar outlet tenant dimuat secara
 *   paralel di server sebelum dikirim ke Client Component `UsersManagementClient`.
 */
import { redirect } from "next/navigation";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import {
  UsersManagementClient,
  type SerializedStaffUser,
} from "@/components/dashboard/users-management";
import { getSession } from "@/lib/auth/session";
import { toTenantContext } from "@/services/tenant-context";
import { listTenantOutlets, listUsers } from "@/services/user.service";

/**
 * Memaksa render dinamis pada setiap request karena daftar staf dan status sesi
 * bersifat privat dan dapat berubah sewaktu-waktu.
 */
export const dynamic = "force-dynamic";

/**
 * Komponen halaman Manajemen Pengguna berbasis server.
 *
 * Alur eksekusi:
 * 1. Ambil sesi aktif lewat `getSession()`; bila belum login, redirect ke `/login`.
 * 2. Pastikan peran pengguna adalah `owner`; jika bukan, tampilkan halaman 403.
 * 3. Ambil daftar pengguna dan daftar outlet secara paralel (`Promise.all`).
 * 4. Serialisasi `createdAt` dan `updatedAt` (`Date`) ke string ISO untuk batas RSC.
 */
export default async function UsersPage() {
  // Langkah 1: Guard sesi; `getSession()` mengembalikan `null` saat tidak login
  // atau cookie sesi sudah kedaluwarsa.
  const session = await getSession();
  if (!session) {
    redirect("/login");
  }

  // Langkah 2: Guard peran (RBAC) khusus Pemilik usaha.
  if (session.role !== "owner") {
    return (
      <ForbiddenView
        title="Akses Ditolak (403)"
        description="Manajemen pengguna dan staf hanya dapat diakses oleh Pemilik usaha."
      />
    );
  }

  // Langkah 3: Jalankan kedua query secara paralel pada konteks tenant aktif
  // untuk menghindari request waterfall.
  const ctx = toTenantContext(session);
  const [usersList, outlets] = await Promise.all([
    listUsers(ctx),
    listTenantOutlets(ctx),
  ]);

  // Langkah 4: Serialisasi batas Server -> Client. Objek `Date` diubah ke string
  // ISO 8601 agar konsisten dengan payload RSC dan menghindari error hidrasi.
  const serializedUsers: SerializedStaffUser[] = usersList.map((user) => ({
    ...user,
    createdAt: user.createdAt.toISOString(),
    updatedAt: user.updatedAt.toISOString(),
  }));

  return (
    <div className="mx-auto max-w-5xl">
      {/* Client Component menangani tambah/edit staf, ganti status, dan reset akses */}
      <UsersManagementClient
        initialUsers={serializedUsers}
        outlets={outlets}
        currentUserId={session.userId}
      />
    </div>
  );
}