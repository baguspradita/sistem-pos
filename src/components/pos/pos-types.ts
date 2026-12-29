/**
 * @file pos-types.ts
 * Definisi tipe TypeScript bersama serta fungsi utilitas murni untuk seluruh layar kasir POS.
 *
 * Tanggung jawab utama file ini:
 * - Menyediakan kontrak data (katalog, keranjang, shift, outlet, metode bayar, dan hasil checkout)
 *   yang aman dikirim dari Server Component ke Client Component.
 * - Mengelola konversi dan format kuantitas desimal berbasis satuan millis (`1.000 = 1 unit`)
 *   agar perhitungan stok dan keranjang bebas error floating-point JavaScript (mis. `0.1 + 0.2`).
 * - Memvalidasi URL logo toko dan gambar QRIS agar aman dirender di browser.
 * - Menyimpan, membaca, membersihkan, dan menyinkronkan (rekonsiliasi) keranjang serta
 *   mode tampilan katalog di `localStorage` secara aman (tahan error mode privat/kuota penuh).
 */
import type {
  ItemType,
  PaymentMethodType,
  ReceiptWidth,
  SaleStatus,
  ShiftStatus,
  TenantTimezone,
} from "@/db/schema.mysql";
import { TIMEZONE_SHORT_LABELS } from "@/lib/constants/business";
import {
  INTERNAL_LOGO_URL_PATTERN,
  INTERNAL_QRIS_URL_PATTERN,
  LOW_STOCK_THRESHOLD_MILLIS,
} from "@/lib/constants/limits";
import {
  MAX_MONEY_AMOUNT,
  QUANTITY_SCALE,
  quantityToMillis,
  toQuantityDecimal,
} from "@/lib/money";
import { MAX_SALE_LINES } from "@/lib/validators/sale";

export { LOW_STOCK_THRESHOLD_MILLIS };
/** Awalan kunci `localStorage` keranjang; digabung dengan `tenantId:outletId` agar terisolasi per cabang. */
export const POS_CART_STORAGE_PREFIX = "pos_cart_v1:";
/** Awalan kunci `localStorage` mode tampilan katalog (`compact` atau `photo`) per usaha/tenant. */
export const POS_VIEW_MODE_STORAGE_PREFIX = "pos_view_mode_v1:";

/** Mode tampilan kartu katalog pada layar kasir: ringkas tanpa gambar atau dengan foto produk. */
export type PosViewMode = "compact" | "photo";

/** Pilihan cabang/outlet yang boleh diakses kasir. */
export interface PosOutletOption {
  /** ID unik outlet. */
  id: string;
  /** Nama outlet yang tampil di top bar dan struk. */
  name: string;
}

/** Opsi tab kategori produk pada katalog POS. */
export interface PosCategoryOption {
  /** ID unik kategori. */
  id: string;
  /** Nama kategori produk. */
  name: string;
  /** Urutan tampil tab kategori di layar kasir. */
  sortOrder: number;
}

/** Data satu item produk atau jasa aktif yang siap ditampilkan dan ditambahkan ke keranjang POS. */
export interface PosCatalogItem {
  /** ID unik produk/jasa. */
  id: string;
  /** ID kategori item, atau `null` bila belum dikategorikan. */
  categoryId: string | null;
  /** Nama kategori untuk tampilan/referensi. */
  categoryName: string | null;
  /** Nama lengkap satuan (misalnya "Kilogram" atau "Pcs"). */
  unitName: string;
  /** Simbol singkat satuan (misalnya "kg" atau "pcs"). */
  unitSymbol: string;
  /** Menandai apakah kuantitas item boleh bernilai desimal (misalnya `0,5 kg`). */
  unitAllowDecimal: boolean;
  /** Jenis item (barang fisik atau jasa). */
  type: ItemType;
  /** Nama produk atau jasa. */
  name: string;
  /** Kode SKU opsional untuk pencarian cepat. */
  sku: string | null;
  /** Kode barcode opsional untuk pemindaian scanner. */
  barcode: string | null;
  /** URL foto produk jika tersedia. */
  imageUrl: string | null;
  /** Harga jual satuan dalam Rupiah bulat. */
  price: number;
  /** Menandai apakah stok item dilacak pada modul inventori. */
  trackStock: boolean;
  /** Menandai apakah item tampil di tab Favorit kasir. */
  isFavorite: boolean;
  /** Sisa stok outlet aktif dalam skala millis (`1000 = 1 unit`), atau `null` jika stok tidak dilacak. */
  outletStockMillis: number | null;
}

/** Metode pembayaran aktif yang bisa dipilih saat checkout. */
export interface PosPaymentMethod {
  /** ID unik metode pembayaran. */
  id: string;
  /** Nama tampilan metode (misalnya "Tunai", "QRIS", "Transfer"). */
  name: string;
  /** Tipe dasar pembayaran (`cash` atau non-tunai). */
  type: PaymentMethodType;
  /** Wajib mengisi nomor referensi minimal 4 karakter saat checkout. */
  requiresReference: boolean;
  /** Urutan tampil tab metode pembayaran. */
  sortOrder: number;
}

/** Data shift kasir yang sudah diserialisasi (timestamp berupa string ISO) untuk sisi klien. */
export interface SerializedShift {
  /** ID unik shift kasir. */
  id: string;
  /** ID outlet tempat shift dibuka. */
  outletId: string;
  /** ID pengguna kasir yang membuka shift. */
  cashierId: string;
  /** Status shift saat ini (`open` atau `closed`). */
  status: ShiftStatus;
  /** Modal saldo awal di laci kasir saat membuka shift. */
  openingCash: number;
  /** Total penjualan tunai pada shift ini (tersedia setelah ringkasan dihitung). */
  cashSales: number | null;
  /** Kas yang seharusnya ada di laci (`openingCash + cashSales`). */
  expectedCash: number | null;
  /** Uang fisik hasil hitung kasir saat menutup shift. */
  actualCash: number | null;
  /** Selisih kas (`actualCash - expectedCash`): negatif kurang, positif lebih. */
  cashDifference: number | null;
  /** Catatan penutupan shift atau alasan selisih kas. */
  closingNote: string | null;
  /** Waktu shift dibuka dalam format ISO 8601. */
  openedAt: string;
  /** Waktu shift ditutup dalam format ISO 8601, atau `null` bila masih aktif. */
  closedAt: string | null;
}

/** Informasi profil usaha/tenant dan konfigurasi fitur yang dibutuhkan layar POS serta struk. */
export interface PosTenantInfo {
  /** ID unik tenant/usaha. */
  id: string;
  /** Nama toko/usaha yang tampil di top bar dan header struk. */
  name: string;
  /** Alamat toko pada struk. */
  address: string | null;
  /** Nomor telepon toko pada struk. */
  phone: string | null;
  /** URL logo toko (harus divalidasi dengan `isSafeTenantLogoUrl` sebelum dirender). */
  logoUrl: string | null;
  /** URL gambar QRIS statis (harus divalidasi dengan `isSafeTenantQrisUrl`). */
  qrisImageUrl: string | null;
  /** Payload string QRIS EMVCo statis hasil decode gambar QR untuk QRIS dinamis, atau `null`. */
  qrisPayload?: string | null;
  /** Zona waktu usaha untuk memformat jam shift dan tanggal struk. */
  timezone: TenantTimezone;
  /** Lebar kertas thermal printer (`58` mm atau `80` mm). */
  receiptWidth: ReceiptWidth;
  /** Teks tambahan di bagian atas struk. */
  receiptHeader: string | null;
  /** Teks penutup di bagian bawah struk. */
  receiptFooter: string | null;
  /** Status aktif modul pelacakan stok. */
  moduleStock: boolean;
  /** Status aktif modul buka/tutup shift kasir. */
  moduleShift: boolean;
}

/**
 * Format ringkas item keranjang yang disimpan di `localStorage`.
 * Hanya menyimpan `itemId` dan `quantityMillis` agar harga/stok selalu diambil ulang
 * dari katalog server terbaru saat halaman dibuka kembali (mencegah manipulasi harga lama).
 */
export interface PersistedPosCartItem {
  /** ID produk yang ada di keranjang. */
  itemId: string;
  /** Kuantitas produk dalam skala millis (`1000 = 1 unit`). */
  quantityMillis: number;
}

/** Satu baris produk lengkap yang sedang ditampilkan dan dihitung di panel keranjang. */
export interface PosCartLine {
  /** ID unik produk. */
  itemId: string;
  /** Nama produk. */
  name: string;
  /** Simbol satuan produk. */
  unitSymbol: string;
  /** Menandai apakah baris ini mendukung kuantitas pecahan/desimal. */
  unitAllowDecimal: boolean;
  /** Harga satuan terkini dari katalog (Rupiah bulat). */
  unitPrice: number;
  /** Kuantitas dalam format string desimal 3 angka belakang titik (mis. `"1.500"`). */
  quantity: string;
  /** Menandai apakah stok baris ini diawasi. */
  trackStock: boolean;
  /** Sisa stok outlet aktif dalam skala millis, atau `null` jika tidak dilacak. */
  outletStockMillis: number | null;
}

/** Rincian satu baris item pada respons transaksi berhasil untuk ditampilkan di struk. */
export interface SerializedCheckoutSaleItem {
  /** ID produk asal, atau `null` jika item sudah dihapus di kemudian hari. */
  itemId: string | null;
  /** Nama item saat transaksi dicatat (snapshot). */
  name: string;
  /** Nama satuan item saat transaksi dicatat. */
  unitName: string;
  /** Menandai apakah kuantitas item memakai format desimal. */
  unitAllowDecimal: boolean;
  /** Harga satuan final yang disimpan server. */
  unitPrice: number;
  /** Kuantitas final dalam string desimal. */
  quantity: string;
  /** Subtotal baris (`unitPrice * quantity`). */
  subtotal: number;
}

/** Data transaksi hasil checkout (`POST /api/sales`) atau cetak ulang untuk struk thermal. */
export interface SerializedCheckoutSale {
  /** ID unik transaksi. */
  id: string;
  /** Nomor struk unik transaksi. */
  receiptNumber: string;
  /** Status transaksi (`completed` atau `voided`). */
  status: SaleStatus;
  /** ID outlet tempat transaksi terjadi. */
  outletId: string;
  /** ID shift aktif saat transaksi dibuat, atau `null` bila modul shift nonaktif. */
  shiftId: string | null;
  /** Subtotal transaksi sebelum penyesuaian lain. */
  subtotal: number;
  /** Total akhir tagihan versi server (single source of truth). */
  total: number;
  /** Total yang sempat dihitung di sisi klien sebelum checkout. */
  clientTotal: number;
  /** `true` bila harga di server berbeda dengan harga katalog lama di browser. */
  hasPriceDiscrepancy: boolean;
  /** Nominal uang tunai diterima dari pelanggan, atau `null` untuk non-tunai. */
  cashReceived: number | null;
  /** Kembalian tunai, atau `null` untuk non-tunai. */
  changeAmount: number | null;
  /** Nomor referensi pembayaran non-tunai (jika ada). */
  referenceNumber: string | null;
  /** Ringkasan metode pembayaran yang digunakan. */
  paymentMethod: {
    /** Nama metode pembayaran. */
    name: string;
    /** Tipe pembayaran (`cash` atau non-tunai). */
    type: PaymentMethodType;
  } | null;
  /** Waktu transaksi dicatat dalam format ISO 8601. */
  soldAt: string;
  /** Daftar seluruh baris item pada transaksi ini. */
  items: SerializedCheckoutSaleItem[];
}

/** Bentuk standar payload error JSON dari API internal POS. */
export interface ApiErrorPayload {
  /** Pesan error utama untuk ditampilkan ke kasir. */
  error?: string;
  /** Kode error internal opsional. */
  code?: string;
  /** Detail validasi per field jika ada. */
  details?: Record<string, string[]>;
}

/** Formatter bilangan bulat lokal Indonesia (pemisah ribuan titik, tanpa desimal). */
const WHOLE_NUMBER_FORMATTER = new Intl.NumberFormat("id-ID", {
  maximumFractionDigits: 0,
});

/**
 * Mengubah kuantitas bulat dalam skala millis (mis. `1500`) menjadi string desimal 3 digit (`"1.500"`).
 * Bekerja dengan bilangan bulat mencegah error pembulatan floating-point JavaScript.
 *
 * @param millis Kuantitas dalam skala millis (`1000 = 1 unit`).
 * @returns String desimal bertitik tepat 3 digit di belakang koma (minimal `"0.000"`).
 */
export function millisToQuantityDecimal(millis: number): string {
  const safeMillis = Math.max(0, Math.round(millis));
  const whole = Math.floor(safeMillis / QUANTITY_SCALE);
  const fraction = safeMillis % QUANTITY_SCALE;
  return `${whole}.${String(fraction).padStart(3, "0")}`;
}

/**
 * Memformat kuantitas untuk tampilan manusia dalam gaya Indonesia (koma sebagai pemisah desimal).
 * Angka nol di belakang desimal otomatis dipangkas agar `"1.500"` tampil sebagai `"1,5"`.
 *
 * @param rawQuantity Nilai kuantitas mentah (string atau number).
 * @param allowDecimal `true` jika pecahan ditampilkan, `false` jika hanya bagian bulat.
 * @returns String kuantitas rapi siap tampil di UI/struk (fallback `"0"` jika tidak valid).
 */
export function formatQuantityDisplay(
  rawQuantity: string | number,
  allowDecimal: boolean,
): string {
  let normalized: string;
  try {
    normalized = toQuantityDecimal(rawQuantity);
  } catch {
    return "0";
  }

  const [wholePart = "0", fracPart = "000"] = normalized.split(".");
  const parsedWhole = Number.parseInt(wholePart, 10);
  const formattedWhole = WHOLE_NUMBER_FORMATTER.format(
    Number.isSafeInteger(parsedWhole) ? parsedWhole : 0,
  );

  if (!allowDecimal) {
    return formattedWhole;
  }

  const trimmedFrac = fracPart.replace(/0+$/, "");
  return trimmedFrac.length > 0
    ? `${formattedWhole},${trimmedFrac}`
    : formattedWhole;
}

/**
 * Memformat kuantitas menjadi teks polos ramah kolom `<input>` (tanpa pemisah ribuan, pakai titik).
 * Contoh: `"2.500"` menjadi `"2.5"`, dan `"2.000"` menjadi `"2"`.
 *
 * @param rawQuantity String kuantitas desimal dari state keranjang.
 * @param allowDecimal `true` untuk mempertahankan pecahan (tanpa nol berlebih).
 * @returns String siap tampil di dalam input teks kuantitas (fallback `"1"` bila gagal diparse).
 */
export function formatInputQuantityString(
  rawQuantity: string,
  allowDecimal: boolean,
): string {
  try {
    const normalized = toQuantityDecimal(rawQuantity);
    const [whole = "0", frac = "000"] = normalized.split(".");
    if (!allowDecimal) {
      return whole;
    }
    const trimmedFrac = frac.replace(/0+$/, "");
    return trimmedFrac.length > 0 ? `${whole}.${trimmedFrac}` : whole;
  } catch {
    return "1";
  }
}

/**
 * Memvalidasi dan menormalkan teks yang diketik kasir di kolom jumlah ke string desimal 3 digit.
 * Mendukung koma maupun titik sebagai pemisah desimal (`"1,5"` dan `"1.5"` sama-sama diterima).
 *
 * @param rawInput Teks mentah dari kolom input kuantitas.
 * @param allowDecimal `true` bila item boleh berjumlah desimal.
 * @returns String desimal tervalidasi (mis. `"1.500"`), atau `null` bila kosong/tidak valid/<= 0.
 */
export function parseEditableQuantityToDecimal(
  rawInput: string,
  allowDecimal: boolean,
): string | null {
  // Normalisasi koma gaya Indonesia menjadi titik agar seragam sebelum diparse.
  const normalizedInput = rawInput.trim().replace(",", ".");
  if (!normalizedInput) {
    return null;
  }

  try {
    const decimal = toQuantityDecimal(normalizedInput);
    const millis = quantityToMillis(decimal);
    if (millis <= 0) {
      return null;
    }
    // Untuk satuan bulat, sisa bagi terhadap QUANTITY_SCALE wajib 0 (tidak ada pecahan).
    if (!allowDecimal && millis % QUANTITY_SCALE !== 0) {
      return null;
    }
    return decimal;
  } catch {
    return null;
  }
}

/**
 * Mengambil angka Rupiah bulat dari input teks (mengabaikan titik/spasi/simbol non-digit).
 *
 * @param rawValue String input nominal uang.
 * @returns Angka bulat aman hingga `MAX_MONEY_AMOUNT`, atau `null` bila kosong/melebihi batas.
 */
export function parseRupiahIntegerInput(rawValue: string): number | null {
  const digitsOnly = rawValue.replace(/[^\d]/g, "");
  if (!digitsOnly) {
    return null;
  }
  const parsed = Number(digitsOnly);
  if (!Number.isSafeInteger(parsed) || parsed > MAX_MONEY_AMOUNT) {
    return null;
  }
  return parsed;
}

/**
 * Memformat waktu ISO transaksi menjadi teks tanggal-jam 24 jam sesuai zona waktu toko
 * lengkap dengan label singkatnya (mis. `WIB`, `WITA`, `WIT`).
 *
 * @param isoValue Timestamp dalam format ISO 8601.
 * @param timezone Zona waktu tenant yang dikonfigurasi usaha.
 * @returns Teks waktu siap cetak di struk (atau nilai asli jika gagal diparse).
 */
export function formatReceiptDateTime(
  isoValue: string,
  timezone: TenantTimezone,
): string {
  const date = new Date(isoValue);
  if (Number.isNaN(date.getTime())) {
    return isoValue;
  }

  const formatted = new Intl.DateTimeFormat("id-ID", {
    timeZone: timezone,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);

  return `${formatted} ${TIMEZONE_SHORT_LABELS[timezone]}`;
}

/**
 * Memastikan URL logo tenant aman ditampilkan pada elemen `<img>` (type guard).
 * Hanya mengizinkan path internal yang cocok dengan pola logo atau URL eksternal `https:`
 * guna mencegah skema berbahaya seperti `javascript:` atau `data:`.
 *
 * @param value URL logo yang akan divalidasi.
 * @returns `true` bila URL aman dan tidak kosong.
 */
export function isSafeTenantLogoUrl(
  value: string | null | undefined,
): value is string {
  if (!value) {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (INTERNAL_LOGO_URL_PATTERN.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Memastikan URL gambar QRIS statis toko aman ditampilkan pada elemen `<img>` (type guard).
 * Hanya mengizinkan path endpoint QRIS internal atau URL eksternal berprotokol `https:`.
 *
 * @param value URL gambar QRIS yang akan divalidasi.
 * @returns `true` bila URL aman dan tidak kosong.
 */
export function isSafeTenantQrisUrl(
  value: string | null | undefined,
): value is string {
  if (!value) {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return false;
  }
  if (INTERNAL_QRIS_URL_PATTERN.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Membuat kunci `localStorage` unik untuk keranjang berdasarkan tenant dan outlet aktif.
 *
 * @param tenantId ID usaha/tenant.
 * @param outletId ID cabang/outlet.
 * @returns Kunci penyimpanan keranjang.
 */
export function getPosCartStorageKey(tenantId: string, outletId: string): string {
  return `${POS_CART_STORAGE_PREFIX}${tenantId}:${outletId}`;
}

/**
 * Membuat kunci `localStorage` untuk preferensi mode tampilan katalog per tenant.
 *
 * @param tenantId ID usaha/tenant.
 * @returns Kunci penyimpanan mode tampilan.
 */
export function getPosViewModeStorageKey(tenantId: string): string {
  return `${POS_VIEW_MODE_STORAGE_PREFIX}${tenantId}`;
}

/**
 * Membaca preferensi mode tampilan katalog (`compact` atau `photo`) dari `localStorage`.
 * Aman dipanggil di SSR maupun mode privat browser (otomatis kembali ke `"compact"`).
 *
 * @param tenantId ID usaha/tenant.
 * @returns Mode tampilan tersimpan, default `"compact"`.
 */
export function readPosViewModeFromStorage(tenantId: string): PosViewMode {
  if (typeof window === "undefined") {
    return "compact";
  }
  try {
    const raw = window.localStorage.getItem(getPosViewModeStorageKey(tenantId));
    return raw === "photo" ? "photo" : "compact";
  } catch {
    return "compact";
  }
}

/**
 * Menyimpan pilihan mode tampilan katalog ke `localStorage`.
 *
 * @param tenantId ID usaha/tenant.
 * @param mode Mode tampilan yang dipilih kasir (`"compact"` atau `"photo"`).
 */
export function writePosViewModeToStorage(
  tenantId: string,
  mode: PosViewMode,
): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(getPosViewModeStorageKey(tenantId), mode);
  } catch {
    // Ignore storage quota or private-mode access errors so POS remains usable.
  }
}

/**
 * Mem-parse dan menyaring string JSON keranjang dari `localStorage`.
 * Data yang rusak, duplikat, berjumlah `<= 0`, atau melebihi `MAX_SALE_LINES` akan dibuang
 * agar layar POS tidak pernah crash akibat state browser yang sudah usang/dimodifikasi.
 *
 * @param rawValue String JSON mentah dari `localStorage`.
 * @returns Daftar item keranjang ringkas yang valid dan unik per `itemId`.
 */
export function parsePersistedPosCart(rawValue: string | null): PersistedPosCartItem[] {
  if (!rawValue) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawValue);
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) {
    return [];
  }

  // `Set` dipakai agar deduplikasi `itemId` berjalan O(1) dan bukan pencarian linear O(n).
  const seenItemIds = new Set<string>();
  const normalized: PersistedPosCartItem[] = [];

  for (const entry of parsed) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const itemId = (entry as { itemId?: unknown }).itemId;
    const quantityMillis = (entry as { quantityMillis?: unknown }).quantityMillis;

    if (
      typeof itemId !== "string" ||
      itemId.length === 0 ||
      seenItemIds.has(itemId) ||
      typeof quantityMillis !== "number" ||
      !Number.isFinite(quantityMillis)
    ) {
      continue;
    }

    const roundedMillis = Math.round(quantityMillis);
    if (roundedMillis <= 0) {
      continue;
    }

    seenItemIds.add(itemId);
    normalized.push({ itemId, quantityMillis: roundedMillis });
    if (normalized.length >= MAX_SALE_LINES) {
      break;
    }
  }

  return normalized;
}

/**
 * Mengubah daftar baris keranjang UI menjadi payload minimal untuk disimpan di `localStorage`.
 *
 * @param lines Daftar baris keranjang aktif di state React.
 * @returns Array ringkas berisi `{ itemId, quantityMillis }` dengan jumlah positif saja.
 */
export function serializeCartLinesForStorage(
  lines: PosCartLine[],
): PersistedPosCartItem[] {
  const result: PersistedPosCartItem[] = [];
  for (const line of lines) {
    try {
      const quantityMillis = Math.round(quantityToMillis(line.quantity));
      if (quantityMillis > 0) {
        result.push({ itemId: line.itemId, quantityMillis });
      }
    } catch {
      continue;
    }
  }
  return result;
}

/**
 * Membaca dan memvalidasi data keranjang tersimpan milik pasangan tenant + outlet tertentu.
 *
 * @param tenantId ID usaha/tenant.
 * @param outletId ID outlet aktif.
 * @returns Daftar item keranjang tersimpan yang valid (array kosong bila tidak ada/error).
 */
export function readPosCartFromStorage(
  tenantId: string,
  outletId: string,
): PersistedPosCartItem[] {
  if (typeof window === "undefined") {
    return [];
  }
  try {
    const raw = window.localStorage.getItem(
      getPosCartStorageKey(tenantId, outletId),
    );
    return parsePersistedPosCart(raw);
  } catch {
    return [];
  }
}

/**
 * Menyimpan baris keranjang terbaru ke `localStorage` atau menghapus kuncinya bila kosong.
 *
 * @param tenantId ID usaha/tenant.
 * @param outletId ID outlet aktif.
 * @param lines Daftar baris keranjang yang akan disimpan.
 */
export function writePosCartToStorage(
  tenantId: string,
  outletId: string,
  lines: PosCartLine[],
): void {
  if (typeof window === "undefined") {
    return;
  }
  const key = getPosCartStorageKey(tenantId, outletId);
  try {
    const payload = serializeCartLinesForStorage(lines);
    if (payload.length === 0) {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(key, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode access errors so POS remains usable in memory.
  }
}

/**
 * Menghapus keranjang tersimpan untuk satu kombinasi tenant dan outlet tertentu.
 *
 * @param tenantId ID usaha/tenant.
 * @param outletId ID outlet yang keranjangnya akan dihapus.
 */
export function clearPosCartStorage(tenantId: string, outletId: string): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.removeItem(getPosCartStorageKey(tenantId, outletId));
  } catch {
    // Ignore private-mode storage access errors.
  }
}

/**
 * Menghapus seluruh keranjang POS dari semua tenant/outlet di browser ini.
 * Biasanya dipanggil saat logout agar data transaksi kasir sebelumnya tidak tertinggal.
 */
export function clearAllPosCartStorage(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    // Kumpulkan kunci terlebih dahulu agar penghapusan tidak menggeser indeks saat iterasi.
    const keysToRemove: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key && key.startsWith(POS_CART_STORAGE_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore private-mode storage access errors.
  }
}

/**
 * Menyelaraskan keranjang yang dimuat dari `localStorage` dengan katalog & stok server terbaru.
 * Langkah rekonsiliasi ini penting karena saat keranjang tersimpan:
 * - Harga jual mungkin sudah berubah (selalu pakai `item.price` terbaru dari server).
 * - Produk mungkin sudah dinonaktifkan/dihapus (item tidak ditemukan di katalog akan dibuang).
 * - Stok outlet mungkin sudah berkurang (kuantitas dipangkas agar tidak melebihi stok).
 * - Aturan desimal satuan mungkin berubah (dibulatkan ke bawah ke kelipatan `QUANTITY_SCALE`).
 *
 * @param savedItems Data keranjang ringkas hasil baca `localStorage`.
 * @param catalogItems Daftar katalog dan stok outlet terbaru dari server.
 * @param moduleStock Apakah modul pengawasan stok aktif pada tenant.
 * @returns Daftar `PosCartLine` siap pakai yang sinkron dengan kondisi server.
 */
export function reconcilePosCartWithCatalog(
  savedItems: PersistedPosCartItem[],
  catalogItems: PosCatalogItem[],
  moduleStock: boolean,
): PosCartLine[] {
  if (savedItems.length === 0 || catalogItems.length === 0) {
    return [];
  }

  // Indeks katalog ke `Map` agar pencarian per `itemId` berjalan O(1), bukan O(n).
  const catalogById = new Map<string, PosCatalogItem>();
  for (const item of catalogItems) {
    catalogById.set(item.id, item);
  }

  const restoredLines: PosCartLine[] = [];

  for (const saved of savedItems) {
    const item = catalogById.get(saved.itemId);
    if (!item) {
      continue;
    }

    let quantityMillis = Math.round(saved.quantityMillis);
    if (quantityMillis <= 0) {
      continue;
    }

    if (moduleStock && item.trackStock) {
      const stockMillis = item.outletStockMillis ?? 0;
      if (stockMillis <= 0) {
        continue;
      }
      if (quantityMillis > stockMillis) {
        quantityMillis = stockMillis;
      }
    }

    if (!item.unitAllowDecimal) {
      quantityMillis = Math.floor(quantityMillis / QUANTITY_SCALE) * QUANTITY_SCALE;
      if (quantityMillis <= 0) {
        continue;
      }
    }

    restoredLines.push({
      itemId: item.id,
      name: item.name,
      unitSymbol: item.unitSymbol,
      unitAllowDecimal: item.unitAllowDecimal,
      unitPrice: item.price,
      quantity: millisToQuantityDecimal(quantityMillis),
      trackStock: item.trackStock,
      outletStockMillis: item.outletStockMillis,
    });

    if (restoredLines.length >= MAX_SALE_LINES) {
      break;
    }
  }

  return restoredLines;
}