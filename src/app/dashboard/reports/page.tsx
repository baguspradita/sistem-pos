/**
 * @file Halaman Laporan Penjualan (`/dashboard/reports`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router yang menyajikan
 * ringkasan kinerja penjualan, metode pembayaran, produk terlaris, dan rekap
 * shift kasir.
 * - Gate RBAC: wajib login dan memiliki izin `reports:view` (khusus Pemilik).
 * - Data awal: pengaturan usaha, daftar outlet yang dapat diakses pengguna, serta
 *   laporan ringkasan awal dimuat secara paralel di server.
 */
import { redirect } from "next/navigation";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import {
  ReportsView,
  type ReportOutletOption,
  type SerializedBusinessReportDto,
} from "@/components/dashboard/reports-view";
import { db } from "@/db";
import { canAccess } from "@/lib/auth/permissions";
import { AuthError, requireAuth } from "@/lib/auth/rbac";
import { listActiveOutletsByTenant } from "@/repositories/outlet.repository";
import { listUserOutlets } from "@/services/outlet-context";
import { getBusinessReport } from "@/services/report.service";
import { toTenantContext } from "@/services/tenant-context";
import { getTenantSettings } from "@/services/tenant.service";

/**
 * Memaksa render dinamis pada setiap request agar data laporan dan pemeriksaan
 * hak akses selalu mencerminkan kondisi terbaru di server.
 */
export const dynamic = "force-dynamic";

/**
 * Mengambil sesi pengguna terautentikasi di sisi server.
 *
 * `AuthError` diubah menjadi `null` untuk memicu redirect ke `/login`, sedangkan
 * error teknis lain tetap dilempar ulang agar ditangani error boundary Next.js.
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
 * Komponen halaman Laporan Penjualan berbasis server.
 *
 * Alur eksekusi:
 * 1. Verifikasi sesi pengguna; bila belum login, redirect ke `/login`.
 * 2. Verifikasi izin `reports:view`; bila ditolak, tampilkan halaman 403.
 * 3. Muat pengaturan tenant, daftar outlet pengguna, dan laporan ringkasan awal
 *    secara paralel (`Promise.all`).
 * 4. Jika Pemilik belum terhubung ke baris `user_outlets`, ambil seluruh outlet
 *    aktif milik tenant sebagai fallback pilihan filter.
 * 5. Serialisasi nilai `Date` pada daftar shift menjadi string ISO sebelum dikirim
 *    ke Client Component `ReportsView`.
 */
export default async function ReportsPage() {
  // Langkah 1: Guard autentikasi; arahkan ke `/login` jika sesi tidak tersedia.
  const session = await resolveAuthenticatedSession();
  if (!session) {
    redirect("/login");
  }

  // Langkah 2: Guard otorisasi RBAC untuk memastikan hanya Pemilik yang dapat
  // mengakses data omzet dan laporan bisnis.
  if (!canAccess(session.role, "reports:view")) {
    return (
      <ForbiddenView
        title="Akses Ditolak (403)"
        description="Laporan penjualan hanya dapat diakses oleh Pemilik."
      />
    );
  }

  // Langkah 3: Ambil konteks tenant lalu jalankan ketiga query secara paralel.
  // `recordViewEvent: true` menandakan pembukaan awal halaman dicatat sebagai event
  // analitik laporan.
  const ctx = toTenantContext(session);
  const [settings, userOutletsList, initialReport] = await Promise.all([
    getTenantSettings(ctx),
    listUserOutlets(ctx),
    getBusinessReport(ctx, { reportType: "summary", recordViewEvent: true }),
  ]);

  let outletOptions: ReportOutletOption[] = userOutletsList.map((outlet) => ({
    id: outlet.id,
    name: outlet.name,
  }));

  // Fallback untuk Pemilik: tetap sediakan seluruh outlet aktif milik tenant
  // apabila akun pemilik belum memiliki pemetaan eksplisit di `user_outlets`.
  if (outletOptions.length === 0 && ctx.role === "owner") {
    const tenantOutlets = await listActiveOutletsByTenant(db, ctx.tenantId);
    outletOptions = tenantOutlets.map((outlet) => ({
      id: outlet.id,
      name: outlet.name,
    }));
  }

  // Langkah 4: Serialisasi batas Server -> Client. Properti `Date` (`openedAt`
  // dan `closedAt`) diubah menjadi string ISO 8601 agar aman melewati payload RSC.
  const serializedReport: SerializedBusinessReportDto = {
    ...initialReport,
    shifts: initialReport.shifts.map((shift) => ({
      ...shift,
      openedAt: shift.openedAt.toISOString(),
      closedAt: shift.closedAt ? shift.closedAt.toISOString() : null,
    })),
  };

  return (
    <div className="mx-auto max-w-6xl">
      {/* Client Component menangani filter rentang tanggal, outlet, tab, dan ekspor */}
      <ReportsView
        tenantName={settings.name}
        outlets={outletOptions}
        initialReport={serializedReport}
      />
    </div>
  );
}