/**
 * @file Tipe data (DTO) ter-serialisasi dan fungsi bantu format untuk modul katalog.
 *
 * Saat data dikirim dari **Server Component** Next.js atau endpoint API JSON ke
 * **Client Component**, nilai `Date` berubah menjadi string ISO. File ini
 * menyatukan bentuk data siap pakai tersebut beserta helper format Rupiah,
 * jumlah stok, tanggal sesuai zona waktu usaha, dan parser angka bulat.
 */
import type { ItemType, TenantTimezone } from "@/db/schema.mysql";
import { TIMEZONE_SHORT_LABELS } from "@/lib/constants/business";

/**
 * Representasi satuan ukur (misalnya pcs, cup, kg) yang sudah siap dipakai di UI.
 */
export interface SerializedUnit {
  /** ID unik satuan. */
  id: string;
  /** ID usaha (tenant) pemilik satuan. */
  tenantId: string;
  /** Nama lengkap satuan, contoh: `"Kilogram"`. */
  name: string;
  /** Simbol singkat yang tampil di samping angka, contoh: `"kg"`. */
  symbol: string;
  /** `true` jika satuan boleh bernilai desimal (misalnya `0,5 kg`). */
  allowDecimal: boolean;
  /** Waktu pembuatan dalam format string ISO 8601. */
  createdAt: string;
}

/**
 * Representasi kategori produk yang sudah diserialisasi dari database/API.
 */
export interface SerializedCategory {
  /** ID unik kategori. */
  id: string;
  /** ID usaha (tenant) pemilik kategori. */
  tenantId: string;
  /** Nama kategori, contoh: `"Minuman"`. */
  name: string;
  /** Angka urutan tampil kategori (semakin kecil tampil lebih awal). */
  sortOrder: number;
  /** Waktu pembuatan dalam format string ISO 8601. */
  createdAt: string;
}

/**
 * Ringkasan satu item barang atau jasa untuk daftar tabel dan kartu katalog.
 */
export interface SerializedItemSummary {
  /** ID unik item. */
  id: string;
  /** ID usaha (tenant) pemilik item. */
  tenantId: string;
  /** ID kategori, atau `null` jika item belum dikelompokkan. */
  categoryId: string | null;
  /** Nama kategori gabungan (hasil join) untuk ditampilkan langsung tanpa lookup ulang. */
  categoryName: string | null;
  /** ID satuan wajib milik item. */
  unitId: string;
  /** Nama lengkap satuan item. */
  unitName: string;
  /** Simbol singkat satuan item. */
  unitSymbol: string;
  /** Menandakan apakah stok/kuantitas item mendukung angka desimal. */
  unitAllowDecimal: boolean;
  /** Jenis item: `"barang"` (fisik) atau `"jasa"` (layanan). */
  type: ItemType;
  /** Nama produk atau layanan. */
  name: string;
  /** Kode internal SKU jika diisi. */
  sku: string | null;
  /** Kode barcode produk jika diisi. */
  barcode: string | null;
  /** URL foto item jika sudah diunggah. */
  imageUrl: string | null;
  /** Harga jual dalam Rupiah (bilangan bulat). */
  price: number;
  /** `true` jika perubahan stok item ini ikut dicatat oleh sistem. */
  trackStock: boolean;
  /** `true` jika item ditandai sebagai favorit agar mudah diakses di kasir. */
  isFavorite: boolean;
  /** Status aktif item (`false` berarti diarsipkan/nonaktif). */
  isActive: boolean;
  /** Total stok tersedia saat ini dari seluruh outlet/perhitungan stok. */
  stockTotal: number;
  /** Waktu item dibuat (string ISO 8601). */
  createdAt: string;
  /** Waktu terakhir item diperbarui (string ISO 8601). */
  updatedAt: string;
}

/**
 * Satu baris catatan perubahan harga jual pada riwayat harga item.
 */
export interface SerializedPriceHistoryEntry {
  /** ID unik entri riwayat harga. */
  id: string;
  /** ID item yang harganya berubah. */
  itemId: string;
  /** Harga sebelum perubahan (Rupiah). */
  oldPrice: number;
  /** Harga sesudah perubahan (Rupiah). */
  newPrice: number;
  /** ID pengguna pengubah, atau `null` jika dicatat oleh sistem. */
  changedBy: string | null;
  /** Nama pengguna pengubah untuk tampilan langsung di tabel riwayat. */
  changedByName: string | null;
  /** Waktu perubahan terjadi (string ISO 8601). */
  createdAt: string;
}

/**
 * Data detail lengkap item dari endpoint `GET /api/items/[id]`.
 * Mewarisi seluruh properti {@link SerializedItemSummary} dan menambahkan
 * objek relasi satuan, kategori, serta daftar riwayat perubahan harga.
 */
export interface SerializedItemDetail extends SerializedItemSummary {
  /** Detail satuan item yang terhubung. */
  unit: {
    id: string;
    name: string;
    symbol: string;
    allowDecimal: boolean;
  };
  /** Detail kategori item, atau `null` jika tidak memiliki kategori. */
  category: {
    id: string;
    name: string;
  } | null;
  /** Daftar kronologis perubahan harga jual item. */
  priceHistory: SerializedPriceHistoryEntry[];
}

/**
 * Bentuk respons error standar yang mungkin dikirim oleh endpoint API katalog.
 */
export interface ApiErrorPayload {
  /** Pesan error ramah pengguna dari server. */
  error?: string;
  /** Kode error internal opsional untuk penanganan khusus. */
  code?: string;
  /** Peta error validasi per nama field (biasanya berasal dari Zod). */
  details?: Record<string, string[]>;
}

// Formatter dibuat sekali di luar fungsi (module scope) agar tidak membuat
// objek `Intl.NumberFormat` baru setiap kali baris tabel di-render ulang.
const RUPIAH_FORMATTER = new Intl.NumberFormat("id-ID", {
  style: "currency",
  currency: "IDR",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

/**
 * Memformat angka menjadi teks mata uang Rupiah tanpa angka desimal (contoh: `Rp 15.000`).
 *
 * @param amount - Nominal harga dalam satuan Rupiah.
 * @returns String Rupiah berformat lokal Indonesia (`id-ID`).
 */
export function formatRupiah(amount: number): string {
  return RUPIAH_FORMATTER.format(amount);
}

/**
 * Memformat jumlah stok sesuai aturan desimal pada satuan item.
 *
 * @param quantity - Jumlah stok yang akan ditampilkan.
 * @param allowDecimal - Jika `true`, maksimal 3 digit desimal ditampilkan; jika `false`, dibulatkan tanpa desimal.
 * @returns String angka stok dengan pemisah ribuan/desimal lokal Indonesia.
 */
export function formatStockQuantity(
  quantity: number,
  allowDecimal: boolean,
): string {
  return new Intl.NumberFormat("id-ID", {
    minimumFractionDigits: 0,
    maximumFractionDigits: allowDecimal ? 3 : 0,
  }).format(quantity);
}

/**
 * Mengubah string tanggal ISO menjadi tampilan tanggal dan jam sesuai zona waktu usaha.
 *
 * @param isoValue - Nilai tanggal dari server dalam format ISO 8601.
 * @param timezone - Zona waktu usaha (`Asia/Jakarta`, `Asia/Makassar`, atau `Asia/Jayapura`).
 * @returns Tanggal lokal diikuti singkatan zona (`WIB`/`WITA`/`WIT`), atau nilai asli jika tidak valid.
 */
export function formatDateTimeInTimezone(
  isoValue: string,
  timezone: TenantTimezone,
): string {
  const date = new Date(isoValue);
  // Jika string ISO rusak atau gagal diparsing, kembalikan teks aslinya agar UI tidak crash.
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
 * Mem-parse teks input menjadi bilangan bulat non-negatif secara ketat.
 *
 * Berbeda dari `Number()` biasa yang mengubah string kosong `""` menjadi `0`,
 * regex `/^\d+$/` memastikan hanya digit `0-9` tanpa tanda minus, spasi tengah,
 * huruf, atau koma yang lolos.
 *
 * @param rawValue - Teks mentah dari input HTML (misalnya `<input type="number">`).
 * @returns Bilangan bulat aman (`>= 0`), atau `null` jika formatnya tidak valid.
 */
export function parseNonNegativeInteger(rawValue: string): number | null {
  const trimmed = rawValue.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  // Pastikan angka tidak melebihi batas presisi bilangan bulat JavaScript.
  return Number.isSafeInteger(parsed) ? parsed : null;
}
