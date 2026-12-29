/**
 * @file Halaman Log Audit (`/dashboard/audit`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router yang menampilkan
 * riwayat aktivitas penting usaha (perubahan katalog, stok, transaksi, pengguna,
 * dan pengaturan) untuk keperluan pelacakan dan keamanan.
 * - Gate RBAC: wajib login dan memiliki izin `audit:view` (khusus Pemilik usaha).
 * - Data awal: pengaturan tenant dan halaman pertama log audit (25 baris terbaru)
 *   dimuat secara paralel di server agar tabel langsung tampil tanpa loading awal.
 */
import { redirect } from "next/navigation";
import {
  AuditLogsView,
  type SerializedAuditLogListResult,
} from "@/components/dashboard/audit-logs-view";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import { canAccess } from "@/lib/auth/permissions";
import { AuthError, requireAuth } from "@/lib/auth/rbac";
import { listAuditLogs } from "@/services/audit.service";
import { toTenantContext } from "@/services/tenant-context";
import { getTenantSettings } from "@/services/tenant.service";

/**
 * Memaksa halaman selalu dirender dinamis pada setiap request karena sesi,
 * izin RBAC, dan isi log audit berubah sewaktu-waktu.
 */
export const dynamic = "force-dynamic";

/**
 * Mengambil sesi pengguna terautentikasi di sisi server.
 *
 * `AuthError` diubah menjadi `null` agar pemanggil dapat melakukan redirect rapi
 * ke `/login`, sedangkan error tak terduga (mis. gangguan database) tetap dilempar
 * ke error boundary Next.js.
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
 * Komponen halaman Log Audit berbasis server.
 *
 * Alur eksekusi:
 * 1. Verifikasi sesi; bila belum login, redirect ke `/login`.
 * 2. Verifikasi izin `audit:view`; bila tidak berizin, tampilkan tampilan 403.
 * 3. Ambil pengaturan tenant dan 25 log audit pertama secara paralel (`Promise.all`).
 * 4. Ubah `createdAt` (`Date`) menjadi string ISO sebelum dikirim ke Client Component.
 */
export default async function AuditPage() {
  // Langkah 1: Guard autentikasi; pengguna tanpa sesi dialihkan ke `/login`.
  const session = await resolveAuthenticatedSession();
  if (!session) {
    redirect("/login");
  }

  // Langkah 2: Guard otorisasi RBAC; hanya Pemilik yang boleh melihat log audit.
  if (!canAccess(session.role, "audit:view")) {
    return (
      <ForbiddenView
        title="Akses Ditolak (403)"
        description="Log audit hanya dapat diakses oleh Pemilik usaha."
      />
    );
  }

  // Langkah 3: Isolasi query berdasarkan tenant aktif lalu jalankan kedua service
  // secara paralel dengan `Promise.all` agar tidak terjadi request waterfall.
  const ctx = toTenantContext(session);
  const [settings, initialResult] = await Promise.all([
    getTenantSettings(ctx),
    listAuditLogs(ctx, { page: 1, limit: 25 }),
  ]);

  // Langkah 4: Serialisasi batas Server -> Client. Objek `Date` dikonversi ke
  // string ISO 8601 agar aman melewati payload React Server Components (RSC).
  const serializedResult: SerializedAuditLogListResult = {
    ...initialResult,
    items: initialResult.items.map((item) => ({
      ...item,
      createdAt: item.createdAt.toISOString(),
    })),
  };

  return (
    <div className="mx-auto max-w-6xl">
      {/* Client Component menangani filter, pencarian, dan paginasi log audit */}
      <AuditLogsView
        tenantName={settings.name}
        timezone={settings.timezone}
        initialData={serializedResult}
      />
    </div>
  );
}