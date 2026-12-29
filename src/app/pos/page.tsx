/**
 * @file pos/page.tsx
 * Halaman layar kasir (`/pos`) pada Next.js 16 App Router (Server Component).
 *
 * Alur kerja Server Component ini:
 * 1. Memverifikasi autentikasi pengguna dan izin RBAC `pos:operate`.
 * 2. Memuat data awal kasir secara paralel di server lewat `Promise.all`
 *    (daftar outlet, pengaturan toko, katalog produk, kategori, metode bayar, shift aktif, dan stok).
 * 3. Mengonversi data yang tidak bisa langsung diserialisasi ke klien (seperti objek `Date`
 *    dan string stok desimal) menjadi objek polos siap kirim.
 * 4. Merender Client Component `<PosWorkspace />` dengan seluruh data awal tersebut.
 */
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ForbiddenView } from "@/components/dashboard/forbidden-view";
import type {
  PosCatalogItem,
  PosCategoryOption,
  PosOutletOption,
  PosPaymentMethod,
  PosTenantInfo,
  SerializedShift,
} from "@/components/pos/pos-types";
import { PosWorkspace } from "@/components/pos/pos-workspace";
import { AuthError, canAccess, requireAuth } from "@/lib/auth/rbac";
import { APP_NAME } from "@/lib/constants/brand";
import { quantityToMillis } from "@/lib/money";
import { listCategories, listItems } from "@/services/catalog.service";
import { listUserOutlets, resolveOutlet } from "@/services/outlet-context";
import { listPaymentMethods } from "@/services/payment-method.service";
import { getCurrentShift } from "@/services/shift.service";
import { listStockOverview } from "@/services/stock.service";
import { toTenantContext } from "@/services/tenant-context";
import { getTenantSettings } from "@/services/tenant.service";

/**
 * Selalu render secara dinamis per request karena stok, shift aktif, dan sesi kasir
 * harus selalu memakai kondisi terbaru dari database.
 */
export const dynamic = "force-dynamic";

/** Metadata judul tab browser khusus halaman kasir (menimpa title bawaan `RootLayout`). */
export const metadata: Metadata = {
  title: `Kasir | ${APP_NAME}`,
};

/**
 * Membungkus `requireAuth()` agar kegagalan autentikasi (`AuthError`) diubah menjadi `null`
 * sehingga halaman dapat mengarahkan pengguna ke `/login`, sementara error sistem lain
 * (misalnya gangguan database) tetap diteruskan ke error boundary Next.js.
 *
 * @returns Data sesi pengguna aktif, atau `null` bila belum terautentikasi.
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
 * Komponen utama halaman kasir (`/pos`).
 *
 * Di Next.js 16 App Router, prop `searchParams` berupa `Promise` sehingga perlu
 * di-`await` sebelum membaca query parameter seperti `?outletId=...`.
 *
 * @param props Properti halaman yang disediakan Next.js App Router.
 * @param props.searchParams Promise query string URL yang opsional memuat `outletId`.
 */
export default async function PosPage({
  searchParams,
}: {
  searchParams: Promise<{ outletId?: string }>;
}) {
  const session = await resolveAuthenticatedSession();
  if (!session) {
    redirect("/login");
  }

  // Pemeriksaan otorisasi peran (RBAC) di server sebelum memuat data katalog atau stok.
  if (!canAccess(session.role, "pos:operate")) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-4">
        <ForbiddenView
          title="Akses Ditolak (403)"
          description="Role ini tidak memiliki izin untuk membuka layar kasir."
        />
      </div>
    );
  }

  // Ubah sesi autentikasi menjadi konteks tenant terisolasi agar semua query service ter-scope ke toko ini.
  const ctx = toTenantContext(session);

  // Tahap preload paralel 1: ambil query URL, daftar outlet milik user, dan pengaturan tenant bersamaan.
  const [resolvedParams, userOutletsList, tenantSettings] = await Promise.all([
    searchParams,
    listUserOutlets(ctx),
    getTenantSettings(ctx),
  ]);

  // Cegah akses layar kasir jika akun belum ditugaskan ke outlet aktif mana pun.
  if (userOutletsList.length === 0) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background p-4">
        <ForbiddenView
          title="Outlet Belum Tersedia"
          description="Akun belum terdaftar di outlet aktif mana pun. Hubungi Pemilik usaha."
        />
      </div>
    );
  }

  // Pastikan `outletId` dari query string benar-benar termasuk outlet yang boleh diakses user;
  // jika tidak ada atau tidak cocok, gunakan outlet pertama sebagai fallback aman.
  const requestedOutletId =
    typeof resolvedParams.outletId === "string"
      ? resolvedParams.outletId
      : undefined;
  const candidateOutletId =
    userOutletsList.find((outlet) => outlet.id === requestedOutletId)?.id ??
    userOutletsList[0].id;
  const initialOutletId = await resolveOutlet(ctx, candidateOutletId);

  // Tahap preload paralel 2: semua data operasional outlet dijalankan sekaligus agar
  // waktu tunggu total hanya mengikuti query paling lambat, bukan jumlah semua query.
  const [itemsList, categoriesList, activePaymentMethods, shiftResult, stockOverview] =
    await Promise.all([
      listItems(ctx),
      listCategories(ctx),
      listPaymentMethods(ctx, { includeInactive: false }),
      getCurrentShift(ctx, initialOutletId),
      listStockOverview(ctx, { outletId: initialOutletId, includeLedger: false }),
    ]);

  // Indeks stok per `itemId` memakai `Map` agar pencarian stok tiap item berjalan O(1).
  const stockByItemId = new Map<string, string>();
  for (const stockItem of stockOverview.items) {
    stockByItemId.set(stockItem.itemId, stockItem.quantity);
  }

  const serializedOutlets: PosOutletOption[] = userOutletsList.map((outlet) => ({
    id: outlet.id,
    name: outlet.name,
  }));

  // Ubah daftar produk menjadi bentuk ringan siap kirim ke Client Component.
  // Kuantitas stok bertipe `decimal(12,3)` dikonversi ke integer "millis" (dikali 1.000)
  // lewat `quantityToMillis()` agar hitungan keranjang tidak terkena galat floating point.
  const serializedItems: PosCatalogItem[] = itemsList.map((item) => {
    let outletStockMillis: number | null = null;
    if (item.trackStock) {
      const rawQty = stockByItemId.get(item.id);
      if (rawQty) {
        try {
          outletStockMillis = quantityToMillis(rawQty);
        } catch {
          outletStockMillis = 0;
        }
      } else {
        outletStockMillis = 0;
      }
    }

    return {
      id: item.id,
      categoryId: item.categoryId,
      categoryName: item.categoryName,
      unitName: item.unitName,
      unitSymbol: item.unitSymbol,
      unitAllowDecimal: item.unitAllowDecimal,
      type: item.type,
      name: item.name,
      sku: item.sku,
      barcode: item.barcode,
      imageUrl: item.imageUrl ?? null,
      price: item.price,
      trackStock: item.trackStock,
      isFavorite: item.isFavorite,
      outletStockMillis,
    };
  });

  const serializedCategories: PosCategoryOption[] = categoriesList.map(
    (category) => ({
      id: category.id,
      name: category.name,
      sortOrder: category.sortOrder,
    }),
  );

  const serializedPaymentMethods: PosPaymentMethod[] = activePaymentMethods.map(
    (method) => ({
      id: method.id,
      name: method.name,
      type: method.type,
      requiresReference: method.requiresReference,
      sortOrder: method.sortOrder,
    }),
  );

  // Ubah objek `Date` pada shift menjadi string ISO agar aman melintasi batas Server ke Client Component.
  const serializedShift: SerializedShift | null = shiftResult.shift
    ? {
        id: shiftResult.shift.id,
        outletId: shiftResult.shift.outletId,
        cashierId: shiftResult.shift.cashierId,
        status: shiftResult.shift.status,
        openingCash: shiftResult.shift.openingCash,
        cashSales: shiftResult.shift.cashSales,
        expectedCash: shiftResult.shift.expectedCash,
        actualCash: shiftResult.shift.actualCash,
        cashDifference: shiftResult.shift.cashDifference,
        closingNote: shiftResult.shift.closingNote,
        openedAt: shiftResult.shift.openedAt.toISOString(),
        closedAt: shiftResult.shift.closedAt
          ? shiftResult.shift.closedAt.toISOString()
          : null,
      }
    : null;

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
    /* Serahkan seluruh data awal yang sudah diserialisasi ke workspace kasir interaktif (Client Component) */
    <PosWorkspace
      userName={session.name}
      userEmail={session.email}
      userRole={session.role}
      tenant={tenantInfo}
      outlets={serializedOutlets}
      initialOutletId={initialOutletId}
      initialItems={serializedItems}
      initialCategories={serializedCategories}
      paymentMethods={serializedPaymentMethods}
      initialShift={serializedShift}
    />
  );
}