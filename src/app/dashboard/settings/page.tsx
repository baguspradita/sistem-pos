/**
 * @file Halaman Pengaturan Usaha (`/dashboard/settings`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router untuk mengelola
 * profil usaha, format struk, aktivasi modul (stok/shift), serta daftar metode
 * pembayaran.
 * - Gate RBAC: wajib login dan berperan `owner` (Pemilik usaha).
 * - Data awal: profil pengaturan tenant dan seluruh metode pembayaran (termasuk
 *   yang nonaktif) dimuat secara paralel di server.
 */
import { redirect } from "next/navigation";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import {
  PaymentMethodsManagement,
  type SerializedPaymentMethod,
} from "@/components/dashboard/payment-methods-management";
import {
  TenantSettingsForm,
  type SerializedTenantSettings,
} from "@/components/dashboard/tenant-settings-form";
import { getSession } from "@/lib/auth/session";
import { listPaymentMethods } from "@/services/payment-method.service";
import { toTenantContext } from "@/services/tenant-context";
import { getTenantSettings } from "@/services/tenant.service";

/**
 * Memaksa render dinamis pada setiap request agar pengaturan terbaru dan status
 * autentikasi tidak pernah diambil dari cache statis.
 */
export const dynamic = "force-dynamic";

/**
 * Komponen halaman Pengaturan Usaha berbasis server.
 *
 * Alur eksekusi:
 * 1. Ambil sesi aktif dengan `getSession()`; bila kosong, redirect ke `/login`.
 * 2. Pastikan peran pengguna adalah `owner`; jika bukan, tampilkan tampilan 403.
 * 3. Ambil pengaturan tenant dan seluruh metode pembayaran secara paralel.
 * 4. Petakan ke objek plain/serializable (termasuk konversi `Date` -> ISO string)
 *    sebelum dikirim ke dua Client Component di bawahnya.
 */
export default async function SettingsPage() {
  // Langkah 1: Guard sesi. Berbeda dari `requireAuth()`, `getSession()` langsung
  // mengembalikan `null` saat tidak ada sesi valid sehingga tidak butuh try/catch.
  const session = await getSession();
  if (!session) {
    redirect("/login");
  }

  // Langkah 2: Guard peran (RBAC) khusus Pemilik usaha.
  if (session.role !== "owner") {
    return (
      <ForbiddenView
        title="Akses Ditolak (403)"
        description="Pengaturan profil usaha, format struk, dan modul hanya dapat diubah oleh Pemilik usaha."
      />
    );
  }

  // Langkah 3: Jalankan kedua query secara paralel dengan konteks tenant pengguna.
  // `includeInactive: true` agar pemilik tetap dapat melihat dan mengaktifkan
  // kembali metode pembayaran yang sedang dinonaktifkan.
  const ctx = toTenantContext(session);
  const [settings, paymentMethods] = await Promise.all([
    getTenantSettings(ctx),
    listPaymentMethods(ctx, { includeInactive: true }),
  ]);

  // Langkah 4: Bentuk payload plain JSON eksplisit untuk `TenantSettingsForm`
  // agar hanya field yang diperlukan UI yang dikirim melintasi batas Server -> Client.
  const serializedSettings: SerializedTenantSettings = {
    id: settings.id,
    name: settings.name,
    businessType: settings.businessType,
    timezone: settings.timezone,
    currency: settings.currency,
    plan: settings.plan,
    maxOutlets: settings.maxOutlets,
    activeOutletCount: settings.activeOutletCount,
    isSingleStorePlan: settings.isSingleStorePlan,
    phone: settings.phone,
    address: settings.address,
    logoUrl: settings.logoUrl,
    qrisImageUrl: settings.qrisImageUrl,
    qrisPayload: settings.qrisPayload,
    receiptWidth: settings.receiptWidth,
    receiptHeader: settings.receiptHeader,
    receiptFooter: settings.receiptFooter,
    moduleStock: settings.moduleStock,
    moduleShift: settings.moduleShift,
  };

  // Konversi `createdAt` (`Date`) ke string ISO 8601 agar aman melewati payload RSC.
  const serializedPaymentMethods: SerializedPaymentMethod[] =
    paymentMethods.map((method) => ({
      id: method.id,
      tenantId: method.tenantId,
      name: method.name,
      type: method.type,
      isActive: method.isActive,
      requiresReference: method.requiresReference,
      sortOrder: method.sortOrder,
      createdAt: method.createdAt.toISOString(),
    }));

  return (
    <div className="mx-auto min-w-0 max-w-5xl space-y-8">
      {/* Formulir interaktif profil usaha, unggah logo/QRIS, struk, dan modul */}
      <TenantSettingsForm initialSettings={serializedSettings} />
      <div className="min-w-0 border-t border-border pt-8">
        {/* Panel interaktif tambah, ubah urutan, dan aktif/nonaktifkan metode bayar */}
        <PaymentMethodsManagement
          initialPaymentMethods={serializedPaymentMethods}
        />
      </div>
    </div>
  );
}