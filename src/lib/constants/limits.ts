/**
 * @file limits.ts
 * Konstanta batas operasional, jeda UI, ukuran file unggahan, dan pola URL media internal.
 *
 * Menyatukan batas ini di satu tempat memastikan validasi klien, pesan kesalahan,
 * batas API server, serta tampilan peringatan stok selalu menggunakan angka yang sama.
 */
import { QUANTITY_SCALE } from "@/lib/money";

/** Batas stok menipis dalam satuan utuh (5 unit) untuk peringatan inventori. */
export const LOW_STOCK_THRESHOLD_UNITS = 5;
/** Batas stok menipis dalam skala milis (`5 * QUANTITY_SCALE`) agar cocok dengan perhitungan stok desimal. */
export const LOW_STOCK_THRESHOLD_MILLIS =
  LOW_STOCK_THRESHOLD_UNITS * QUANTITY_SCALE;
/** Jeda debounce (ms) pada kolom pencarian agar tidak mengirim request pada setiap ketikan. */
export const SEARCH_DEBOUNCE_MS = 250;
/** Ukuran maksimum file logo usaha dalam byte (512 KB). */
export const MAX_TENANT_LOGO_BYTES = 512 * 1024;
/** Ukuran maksimum file logo usaha dalam satuan KB untuk pesan validasi UI. */
export const MAX_TENANT_LOGO_KB = MAX_TENANT_LOGO_BYTES / 1024;
/** Pola regex validasi URL internal logo usaha (mendukung query `?v=<timestamp>` untuk cache-busting). */
export const INTERNAL_LOGO_URL_PATTERN = /^\/api\/tenant\/logo(\?v=\d+)?$/;
/** Ukuran maksimum file gambar QRIS statis usaha dalam byte (2 MB). */
export const MAX_TENANT_QRIS_BYTES = 2 * 1024 * 1024;
/** Ukuran maksimum file gambar QRIS dalam satuan MB untuk pesan validasi UI. */
export const MAX_TENANT_QRIS_MB = MAX_TENANT_QRIS_BYTES / (1024 * 1024);
/** Pola regex validasi URL internal gambar QRIS usaha (mendukung query `?v=<timestamp>`). */
export const INTERNAL_QRIS_URL_PATTERN = /^\/api\/tenant\/qris(\?v=\d+)?$/;
/** Ukuran maksimum file foto menu/produk dalam byte (2 MB). */
export const MAX_ITEM_IMAGE_BYTES = 2 * 1024 * 1024;
/** Ukuran maksimum file foto menu/produk dalam satuan MB untuk pesan validasi UI. */
export const MAX_ITEM_IMAGE_MB = MAX_ITEM_IMAGE_BYTES / (1024 * 1024);
/** Pola regex URL internal foto produk berbasis UUID (opsional query `?v=<timestamp>`). */
export const INTERNAL_ITEM_IMAGE_URL_PATTERN =
  /^\/api\/items\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/image(\?v=\d+)?$/i;
/** Batas maksimum baris data pada setiap ekspor PDF agar query dan memori tetap aman. */
export const MAX_EXPORT_ROWS = 5_000;
