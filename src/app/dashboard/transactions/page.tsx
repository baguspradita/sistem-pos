/**
 * @file Halaman Riwayat Transaksi (`/dashboard/transactions`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router untuk melihat daftar
 * penjualan, detail struk, serta melakukan pembatalan (void) bila diizinkan.
 * - Gate RBAC: wajib login dan memiliki izin `sales:read` (ditambah pengecekan
 *   `sales:void` untuk menentukan apakah kontrol pembatalan ditampilkan).
 * - Data awal: `searchParams.outletId`, daftar outlet pengguna, dan pengaturan
 *   tenant dimuat secara paralel; setelah outlet awal tervalidasi, transaksi
 *   outlet tersebut dimuat di server.
 */
import { redirect } from "next/navigation";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import { TransactionsManagement } from "@/components/dashboard/transactions-management";
import type {
  SerializedSaleListItem,
  TransactionOutletOption,
} from "@/components/dashboard/transactions-types";
import type { PosTenantInfo } from "@/components/pos/pos-types";
import { AuthError, canAccess, requireAuth } from "@/lib/auth/rbac";
import { listUserOutlets } from "@/services/outlet-context";
import { listSales } from "@/services/sale.service";
import { toTenantContext } from "@/services/tenant-context";
import { getTenantSettings } from "@/services/tenant.service";

/**
 * Memaksa render dinamis pada setiap request agar riwayat transaksi, filter
 * `outletId`, dan sesi pengguna selalu aktual.
 */
export const dynamic = "force-dynamic";

/**
 * Mengambil sesi pengguna terautentikasi di sisi server.
 *
 * `AuthError` diubah menjadi `null` supaya pemanggil dapat mengarahkan ke `/login`,
 * sedangkan error selain masalah autentikasi tetap dilempar ulang ke error boundary.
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
 * Komponen halaman Riwayat Transaksi berbasis server.
 *
 * Di Next.js 16 App Router, `searchParams` berupa `Promise` sehingga di-resolve
 * bersama query awal di dalam `Promise.all`.
 */
export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<{ outletId?: string }>;
}) {
  // Langkah 1: Guard autentikasi; alihkan ke `/login` bila belum login.
  const session = await resolveAuthenticatedSession();
  if (!session) {
    redirect("/login");
  }

  // Langkah 2: Guard otorisasi RBAC untuk hak baca riwayat penjualan.
  if (!canAccess(session.role, "sales:read")) {
    return (
      <ForbiddenView
        title="Akses Ditolak (403)"
        description="Role ini tidak memiliki izin untuk melihat riwayat transaksi."
      />
    );
  }

  // Langkah 3: Jalankan pembacaan `searchParams`, daftar outlet pengguna, dan
  // pengaturan tenant secara paralel untuk menghindari request waterfall.
  const ctx = toTenantContext(session);
  const [resolvedParams, userOutletsList, tenantSettings] = await Promise.all([
    searchParams,
    listUserOutlets(ctx),
    getTenantSettings(ctx),
  ]);

  const outletOptions: TransactionOutletOption[] = userOutletsList.map(
    (outlet) => ({
      id: outlet.id,
      name: outlet.name,
    }),
  );

  // Validasi `outletId` dari URL agar hanya outlet yang boleh diakses pengguna
  // yang terpilih; jika tidak valid, fallback ke outlet pertama.
  const requestedOutletId =
    typeof resolvedParams.outletId === "string"
      ? resolvedParams.outletId
      : undefined;
  const initialOutletId =
    outletOptions.find((outlet) => outlet.id === requestedOutletId)?.id ??
    outletOptions[0]?.id ??
    "";

  let serializedSales: SerializedSaleListItem[] = [];
  if (initialOutletId) {
    // Langkah 4: Muat transaksi setelah outlet awal diketahui, lalu serialisasi
    // seluruh field `Date` ke string ISO 8601 sebelum menyeberang ke Client Component.
    const salesResult = await listSales(ctx, { outletId: initialOutletId });
    serializedSales = salesResult.sales.map((sale) => ({
      ...sale,
      voidedAt: sale.voidedAt ? sale.voidedAt.toISOString() : null,
      soldAt: sale.soldAt.toISOString(),
      createdAt: sale.createdAt.toISOString(),
    }));
  }

  // Ambil hanya field tenant yang dibutuhkan komponen struk dan modal transaksi
  // agar payload Server -> Client tetap ringkas.
  const tenantInfo: PosTenantInfo = {
    id: tenantSettings.id,
    name: tenantSettings.name,
    address: tenantSettings.address,
    phone: tenantSettings.phone,
    logoUrl: tenantSettings.logoUrl,
    qrisImageUrl: tenantSettings.qrisImageUrl,
    qrisPayload: tenantSettings.qrisPayload,
    timezone: tenantSettings.timezone,
    receiptWidth: tenantSettings.receiptWidth,
    receiptHeader: tenantSettings.receiptHeader,
    receiptFooter: tenantSettings.receiptFooter,
    moduleStock: tenantSettings.moduleStock,
    moduleShift: tenantSettings.moduleShift,
  };

  return (
    <div className="mx-auto max-w-6xl">
      {/*
        Client Component menangani filter, pratinjau/cetak struk, dan dialog void.
        Bendera `canVoid` hanya mengatur tampilan UI; izin void tetap diverifikasi
        ulang oleh endpoint API server.
      */}
      <TransactionsManagement
        outlets={outletOptions}
        initialOutletId={initialOutletId}
        initialSales={serializedSales}
        tenant={tenantInfo}
        canVoid={canAccess(session.role, "sales:void")}
      />
    </div>
  );
}