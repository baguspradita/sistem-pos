/**
 * @file Halaman Manajemen Stok (`/dashboard/stock`).
 *
 * File ini adalah **Server Component** Next.js 16 App Router untuk memantau
 * saldo stok dan riwayat pergerakan stok (ledger) per outlet.
 * - Gate RBAC: wajib login dan memiliki izin `stock:manage`.
 * - Data awal: parameter query `outletId`, daftar outlet aktif yang diizinkan
 *   bagi pengguna, serta pengaturan tenant dimuat secara paralel; setelah outlet
 *   awal tervalidasi, ringkasan stok dan ledger outlet tersebut dimuat di server.
 */
import { and, asc, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import {
  StockManagement,
  type SerializedStockItem,
  type SerializedStockLedgerEntry,
  type StockOutletOption,
} from "@/components/dashboard/stock-management";
import { db } from "@/db";
import { outlets, userOutlets } from "@/db/schema.mysql";
import { AuthError, canAccess, requireAuth } from "@/lib/auth/rbac";
import { listStockOverview } from "@/services/stock.service";
import { toTenantContext } from "@/services/tenant-context";
import { getTenantSettings } from "@/services/tenant.service";

/**
 * Memaksa render dinamis pada setiap request agar saldo stok, query string
 * `outletId`, dan validasi sesi selalu mutakhir.
 */
export const dynamic = "force-dynamic";

/**
 * Mengambil sesi pengguna terautentikasi di sisi server.
 *
 * `AuthError` diubah menjadi `null` supaya halaman dapat redirect ke `/login`,
 * sedangkan error selain masalah autentikasi tetap dilempar ke error boundary.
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
 * Komponen halaman Manajemen Stok berbasis server.
 *
 * Di Next.js 16 App Router, `searchParams` bertipe `Promise` sehingga perlu
 * di-`await` (di sini dijalankan paralel bersama query awal di `Promise.all`).
 */
export default async function StockPage({
  searchParams,
}: {
  searchParams: Promise<{ outletId?: string }>;
}) {
  // Langkah 1: Guard autentikasi; arahkan pengguna yang belum login ke `/login`.
  const session = await resolveAuthenticatedSession();
  if (!session) {
    redirect("/login");
  }

  // Langkah 2: Guard otorisasi RBAC untuk hak pengelolaan stok.
  if (!canAccess(session.role, "stock:manage")) {
    return (
      <ForbiddenView
        title="Akses Ditolak (403)"
        description="Anda tidak memiliki izin untuk mengakses halaman manajemen stok."
      />
    );
  }

  // Langkah 3: Muat `searchParams`, daftar outlet aktif milik pengguna, dan
  // pengaturan tenant secara paralel agar tidak terjadi request waterfall.
  const ctx = toTenantContext(session);
  const [resolvedParams, userOutletRows, tenantSettings] = await Promise.all([
    searchParams,
    // Query di-scope oleh `tenantId` dan `userId` lewat join `userOutlets` ->
    // `outlets` sehingga pengguna hanya melihat outlet aktif yang memang ditugaskan.
    db
      .select({
        id: outlets.id,
        name: outlets.name,
      })
      .from(userOutlets)
      .innerJoin(
        outlets,
        and(
          eq(outlets.id, userOutlets.outletId),
          eq(outlets.tenantId, userOutlets.tenantId),
        ),
      )
      .where(
        and(
          eq(userOutlets.tenantId, ctx.tenantId),
          eq(userOutlets.userId, ctx.userId),
          eq(outlets.isActive, true),
        ),
      )
      .orderBy(asc(outlets.createdAt)),
    getTenantSettings(ctx),
  ]);

  // Validasi `outletId` dari URL terhadap daftar outlet yang benar-benar boleh
  // diakses pengguna; jika tidak cocok/kosong, fallback ke outlet pertama.
  const outletOptions: StockOutletOption[] = userOutletRows;
  const requestedOutletId =
    typeof resolvedParams.outletId === "string"
      ? resolvedParams.outletId
      : undefined;
  const initialOutletId =
    outletOptions.find((outlet) => outlet.id === requestedOutletId)?.id ??
    outletOptions[0]?.id ??
    "";

  let serializedItems: SerializedStockItem[] = [];
  let serializedLedger: SerializedStockLedgerEntry[] = [];

  // Langkah 4: Query lanjutan dijalankan setelah `initialOutletId` tervalidasi.
  // Nilai `Date` (`updatedAt` nullable dan `createdAt`) diubah menjadi string ISO
  // 8601 sebelum melewati batas Server Component -> Client Component.
  if (initialOutletId) {
    const overview = await listStockOverview(ctx, {
      outletId: initialOutletId,
    });

    serializedItems = overview.items.map((item) => ({
      ...item,
      updatedAt: item.updatedAt ? item.updatedAt.toISOString() : null,
    }));

    serializedLedger = overview.ledger.map((entry) => ({
      ...entry,
      createdAt: entry.createdAt.toISOString(),
    }));
  }

  return (
    <div className="mx-auto max-w-6xl">
      {/* Client Component menangani pemilihan outlet, penyesuaian stok, dan filter */}
      <StockManagement
        outlets={outletOptions}
        initialOutletId={initialOutletId}
        initialItems={serializedItems}
        initialLedger={serializedLedger}
        moduleStock={tenantSettings.moduleStock}
        timezone={tenantSettings.timezone}
      />
    </div>
  );
}