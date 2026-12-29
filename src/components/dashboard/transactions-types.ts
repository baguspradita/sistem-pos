/**
 * @file Definisi tipe data (DTO) dan helper murni untuk halaman Riwayat Transaksi (`/dashboard/transactions`).
 *
 * File ini dipakai bersama oleh halaman server `src/app/dashboard/transactions/page.tsx`
 * dan Client Component `TransactionsManagement` untuk memastikan bentuk data dari API
 * `/api/sales` serta `/api/sales/[id]` konsisten dan aman dipakai di TypeScript.
 *
 * Isi utama file ini:
 * - Interface opsi outlet, ringkasan pembayaran, item daftar transaksi, dan detail transaksi.
 * - Helper `buildSalesQueryUrl` untuk menyusun URL filter query string dengan aman.
 * - Helper `mapSaleDetailToReceipt` untuk mengubah respons detail transaksi menjadi format
 *   props yang dibutuhkan dialog cetak ulang struk (`PosReceiptDialog`).
 */
import type { ReceiptVoidInfo } from "@/components/pos/pos-receipt-dialog";
import type {
  PosTenantInfo,
  SerializedCheckoutSale,
} from "@/components/pos/pos-types";
import type {
  PaymentMethodType,
  ReceiptWidth,
  SaleStatus,
} from "@/db/schema.mysql";

/**
 * Opsi outlet yang ditampilkan pada dropdown filter di halaman Riwayat Transaksi.
 */
export interface TransactionOutletOption {
  /** ID unik outlet di database. */
  id: string;
  /** Nama outlet yang mudah dibaca pengguna. */
  name: string;
}

/**
 * Ringkasan satu baris pembayaran milik sebuah transaksi (sudah diserialisasi ke JSON).
 * Dipakai pada daftar transaksi maupun detail transaksi.
 */
export interface SerializedSalePaymentSummary {
  /** ID unik catatan pembayaran. */
  id: string;
  /** ID metode pembayaran master, atau `null` jika metode asalnya sudah tidak ada. */
  paymentMethodId: string | null;
  /** Snapshot nama metode pembayaran saat transaksi dilakukan. */
  methodName: string;
  /** Tipe pembayaran (`cash` untuk tunai atau `non_cash` untuk non-tunai). */
  methodType: PaymentMethodType;
  /** Nominal yang dibayarkan dengan metode ini (dalam Rupiah bulat). */
  amount: number;
  /** Uang tunai yang diterima dari pelanggan (khusus pembayaran tunai). */
  cashReceived: number | null;
  /** Nominal kembalian yang diberikan ke pelanggan (khusus pembayaran tunai). */
  changeAmount: number | null;
  /** Nomor referensi pembayaran non-tunai (mis. referensi transfer/QRIS), jika ada. */
  referenceNumber: string | null;
}

/**
 * Data ringkas satu transaksi untuk ditampilkan pada baris tabel/kartu Riwayat Transaksi.
 */
export interface SerializedSaleListItem {
  /** ID unik transaksi penjualan. */
  id: string;
  /** ID outlet tempat transaksi dibuat. */
  outletId: string;
  /** ID shift kasir saat transaksi terjadi, atau `null` jika modul shift tidak dipakai. */
  shiftId: string | null;
  /** ID akun kasir yang memproses transaksi. */
  cashierId: string;
  /** Nama kasir yang ditampilkan di daftar transaksi. */
  cashierName: string;
  /** Nomor struk unik transaksi. */
  receiptNumber: string;
  /** Subtotal harga sebelum penyesuaian akhir (Rupiah bulat). */
  subtotal: number;
  /** Total akhir hasil perhitungan resmi server (Rupiah bulat). */
  total: number;
  /** Total yang dikirim dari layar kasir saat checkout. */
  clientTotal: number;
  /** Penanda `true` bila total klien berbeda dari perhitungan server (audit harga). */
  hasPriceDiscrepancy: boolean;
  /** Status transaksi (`completed` = lunas/selesai, `voided` = dibatalkan). */
  status: SaleStatus;
  /** Alasan pembatalan jika transaksi berstatus `voided`. */
  voidReason: string | null;
  /** ID pengguna yang membatalkan transaksi, atau `null` jika belum dibatalkan. */
  voidedBy: string | null;
  /** Waktu pembatalan dalam format string ISO, atau `null` jika belum dibatalkan. */
  voidedAt: string | null;
  /** Waktu transaksi terjadi dalam format string ISO. */
  soldAt: string;
  /** Waktu record disimpan di database dalam format string ISO. */
  createdAt: string;
  /** Nama metode pembayaran utama untuk tampilan cepat di tabel. */
  paymentMethodName: string | null;
  /** Tipe metode pembayaran utama (`cash` atau `non_cash`). */
  paymentMethodType: PaymentMethodType | null;
  /** Daftar seluruh catatan pembayaran terkait transaksi ini. */
  payments: SerializedSalePaymentSummary[];
}

/**
 * Respons lengkap dari `GET /api/sales/[id]` untuk keperluan detail dan cetak ulang struk.
 * Menyimpan snapshot data toko, item, harga, dan pembayaran saat transaksi terjadi agar
 * perubahan di katalog atau profil usaha tidak merusak histori struk lama.
 */
export interface SerializedSaleDetailResponse {
  /** Informasi header transaksi beserta nama outlet dan pelaku pembatalan. */
  sale: {
    id: string;
    tenantId: string;
    outletId: string;
    outletName: string;
    shiftId: string | null;
    cashierId: string;
    cashierName: string;
    /** Kunci idempotensi dari checkout untuk mencegah transaksi ganda. */
    idempotencyKey: string;
    receiptNumber: string;
    subtotal: number;
    total: number;
    clientTotal: number;
    hasPriceDiscrepancy: boolean;
    status: SaleStatus;
    voidReason: string | null;
    voidedBy: string | null;
    voidedByName: string | null;
    voidedAt: string | null;
    soldAt: string;
    createdAt: string;
  };
  /** Snapshot daftar barang/jasa yang dibeli dalam transaksi ini. */
  items: Array<{
    id: string;
    itemId: string | null;
    name: string;
    unitName: string;
    unitAllowDecimal: boolean;
    unitPrice: number;
    /** String angka desimal agar presisi pecahan (hingga 3 digit) tidak hilang di JS float. */
    quantity: string;
    subtotal: number;
  }>;
  /** Riwayat pembayaran transaksi beserta stempel waktu `createdAt`. */
  payments: Array<
    SerializedSalePaymentSummary & {
      createdAt: string;
    }
  >;
  /** Snapshot identitas usaha dan tata letak struk untuk keperluan cetak ulang. */
  tenant: {
    name: string;
    address: string | null;
    phone: string | null;
    logoUrl: string | null;
    receiptWidth: ReceiptWidth;
    receiptHeader: string | null;
    receiptFooter: string | null;
  };
}

/**
 * Pilihan filter status transaksi pada toolbar: `"all"` (semua) atau nilai `SaleStatus`.
 */
export type TransactionStatusFilter = "all" | SaleStatus;

/**
 * Menyusun URL endpoint `GET /api/sales` beserta query parameter filter yang aktif.
 * Menggunakan `URLSearchParams` agar nilai parameter otomatis di-encode dengan aman.
 *
 * @param filters Nilai filter outlet, rentang tanggal, dan status transaksi dari UI.
 * @returns String URL `/api/sales` lengkap dengan query string bila ada filter aktif.
 */
export function buildSalesQueryUrl(filters: {
  outletId: string;
  dateFrom: string;
  dateTo: string;
  status: TransactionStatusFilter;
}): string {
  const params = new URLSearchParams();
  if (filters.outletId) {
    params.set("outletId", filters.outletId);
  }
  const trimmedFrom = filters.dateFrom.trim();
  if (trimmedFrom.length > 0) {
    params.set("dateFrom", trimmedFrom);
  }
  const trimmedTo = filters.dateTo.trim();
  if (trimmedTo.length > 0) {
    params.set("dateTo", trimmedTo);
  }
  // Nilai `"all"` sengaja tidak dikirim ke query string karena default API sudah semua status.
  if (filters.status === "completed" || filters.status === "voided") {
    params.set("status", filters.status);
  }

  const query = params.toString();
  return query ? `/api/sales?${query}` : "/api/sales";
}

/**
 * Mengubah respons detail transaksi dari API menjadi struktur props siap pakai
 * untuk komponen dialog cetak ulang struk (`PosReceiptDialog`).
 *
 * @param detail Data detail transaksi dari `GET /api/sales/[id]`.
 * @param baseTenant Data dasar tenant dari konteks dashboard (sebagai basis properti lain seperti timezone).
 * @param multiOutlet Bernilai `true` jika usaha punya lebih dari satu outlet sehingga nama outlet ditampilkan.
 * @returns Objek berisi `sale`, `tenant`, `cashierName`, `outletName`, dan `voidInfo`.
 */
export function mapSaleDetailToReceipt(
  detail: SerializedSaleDetailResponse,
  baseTenant: PosTenantInfo,
  multiOutlet: boolean,
): {
  sale: SerializedCheckoutSale;
  tenant: PosTenantInfo;
  cashierName: string;
  outletName: string | null;
  voidInfo: ReceiptVoidInfo | null;
} {
  // Dialog struk menampilkan rincian tunai/kembalian/referensi dari pembayaran utama (elemen pertama).
  const primaryPayment = detail.payments[0] ?? null;

  return {
    sale: {
      id: detail.sale.id,
      receiptNumber: detail.sale.receiptNumber,
      status: detail.sale.status,
      outletId: detail.sale.outletId,
      shiftId: detail.sale.shiftId,
      subtotal: detail.sale.subtotal,
      total: detail.sale.total,
      clientTotal: detail.sale.clientTotal,
      hasPriceDiscrepancy: detail.sale.hasPriceDiscrepancy,
      cashReceived: primaryPayment?.cashReceived ?? null,
      changeAmount: primaryPayment?.changeAmount ?? null,
      referenceNumber: primaryPayment?.referenceNumber ?? null,
      paymentMethod: primaryPayment
        ? {
            name: primaryPayment.methodName,
            type: primaryPayment.methodType,
          }
        : null,
      soldAt: detail.sale.soldAt,
      items: detail.items.map((item) => ({
        itemId: item.itemId,
        name: item.name,
        unitName: item.unitName,
        unitAllowDecimal: item.unitAllowDecimal,
        unitPrice: item.unitPrice,
        quantity: item.quantity,
        subtotal: item.subtotal,
      })),
    },
    // Gabungkan `baseTenant` dengan snapshot tenant dari detail transaksi agar profil struk
    // tetap memakai nilai yang dikembalikan endpoint detail.
    tenant: {
      ...baseTenant,
      name: detail.tenant.name,
      address: detail.tenant.address,
      phone: detail.tenant.phone,
      logoUrl: detail.tenant.logoUrl,
      receiptWidth: detail.tenant.receiptWidth,
      receiptHeader: detail.tenant.receiptHeader,
      receiptFooter: detail.tenant.receiptFooter,
    },
    cashierName: detail.sale.cashierName,
    outletName: multiOutlet ? detail.sale.outletName : null,
    // Informasi pembatalan hanya dikirim bila transaksi benar-benar berstatus `voided`.
    voidInfo:
      detail.sale.status === "voided"
        ? {
            voidReason: detail.sale.voidReason,
            voidedByName: detail.sale.voidedByName,
            voidedAt: detail.sale.voidedAt,
          }
        : null,
  };
}