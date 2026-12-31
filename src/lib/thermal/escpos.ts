/**
 * @file escpos.ts
 * Pembangun perintah biner ESC/POS murni untuk cetak struk thermal langsung (58 mm / 80 mm).
 *
 * Modul ini sengaja bebas dari impor DOM, browser, maupun Node.js sehingga dapat
 * dijalankan langsung di browser (Web Serial) maupun di unit test Vitest tanpa mock.
 */
import type { ReceiptWidth } from "@/db/schema.mysql";
import {
  formatQuantityDisplay,
  formatReceiptDateTime,
  type PosTenantInfo,
  type SerializedCheckoutSale,
} from "@/components/pos/pos-types";
import { formatRupiah } from "@/lib/money";
import {
  DEFAULT_THERMAL_FEED_LINES,
  MAX_THERMAL_FEED_LINES,
  MIN_THERMAL_FEED_LINES,
  type ThermalAutoCutMode,
} from "./printer-settings";

/** Jumlah kolom karakter monospaced Font A per lebar kertas thermal. */
export const THERMAL_COLUMNS = { 58: 32, 80: 48 } as const;
/** Lebar maksimum logo raster dalam piksel per ukuran kertas (habis dibagi 8, aman di head 384/576 dot). */
export const THERMAL_MAX_LOGO_WIDTH_PX = { 58: 224, 80: 320 } as const;
/** Tinggi maksimum logo raster dalam piksel agar ukuran payload Bluetooth tetap ringan. */
export const THERMAL_MAX_LOGO_HEIGHT_PX = 96;

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;
const ASCII_SPACE = 0x20;
const ASCII_TILDE = 0x7e;
const ASCII_REPLACEMENT = "?";
const BITS_PER_BYTE = 8;
const RASTER_CMD_HEADER_BYTES = 8;
const DEFAULT_RASTER_BAND_HEIGHT = 24;
const MAX_RASTER_DIMENSION = 0xffff;
const VOIDED_BANNER_TEXT = "*** TRANSAKSI DIBATALKAN ***";
const DEFAULT_FOOTER_TEXT = "Terima kasih";
const DEFAULT_PAYMENT_LABEL = "Pembayaran";
const TEST_PAGE_TITLE_TEXT = "TES CETAK THERMAL";
const TEST_PAGE_READY_TEXT = "Printer siap digunakan!";
const RULER_DIGIT_PATTERN = "1234567890";
const AUTO_CUT_LABELS: Record<ThermalAutoCutMode, string> = {
  auto: "Otomatis",
  on: "Aktif",
  off: "Nonaktif",
};

const CMD_INIT = new Uint8Array([ESC, 0x40]);
const CMD_CODEPAGE_PC437 = new Uint8Array([ESC, 0x74, 0x00]);
const CMD_ALIGN_LEFT = new Uint8Array([ESC, 0x61, 0x00]);
const CMD_ALIGN_CENTER = new Uint8Array([ESC, 0x61, 0x01]);
const CMD_BOLD_OFF = new Uint8Array([ESC, 0x45, 0x00]);
const CMD_BOLD_ON = new Uint8Array([ESC, 0x45, 0x01]);
const CMD_SIZE_NORMAL = new Uint8Array([GS, 0x21, 0x00]);
const CMD_SIZE_DOUBLE_HEIGHT = new Uint8Array([GS, 0x21, 0x01]);
// Mode "auto" hanya memotong pada kertas 80 mm karena printer 58 mm umumnya tanpa auto-cutter.
const CMD_PARTIAL_CUT = new Uint8Array([GS, 0x56, 0x42, 0x03]);
const CMD_LINE_FEED = new Uint8Array([LF]);

const UNICODE_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\u2022/g, "*"],
  [/[\u2013\u2014]/g, "-"],
  [/[\u2018\u2019]/g, "'"],
  [/[\u201C\u201D]/g, '"'],
  [/\u00A0/g, " "],
  [/\u00D7/g, "x"],
];

/** Bitmap monokrom 1-bit (`0` = putih, `1` = hitam) siap di-encode menjadi perintah raster `GS v 0`. */
export interface MonochromeBitmap {
  /** Lebar bitmap dalam piksel (harus > 0). */
  width: number;
  /** Tinggi bitmap dalam piksel (harus > 0). */
  height: number;
  /** Array datar sepanjang `width * height`, urutan baris demi baris (`0` putih, `1` hitam). */
  pixels: Uint8Array;
}

/** Opsi perilaku akhir cetak ESC/POS per perangkat. */
export interface ThermalReceiptOptions {
  /** Mode auto-cutter (`"auto"` hanya memotong pada kertas 80 mm). */
  autoCut?: ThermalAutoCutMode;
  /** Jumlah baris feed akhir sebelum potong/sobek (`0..10`, default `4`). */
  feedLines?: number;
}

/** Data masukan lengkap untuk membangun byte struk thermal ESC/POS. */
export interface ThermalReceiptInput {
  /** Data transaksi penjualan hasil checkout atau riwayat cetak ulang. */
  sale: SerializedCheckoutSale;
  /** Informasi toko, lebar kertas (`58` / `80`), header, footer, dan zona waktu. */
  tenant: PosTenantInfo;
  /** Nama kasir yang melayani transaksi. */
  cashierName: string;
  /** Nama outlet cabang opsional yang tampil di bawah nama toko. */
  outletName?: string | null;
  /** Logo toko monokrom 1-bit opsional hasil rasterisasi browser. */
  logoBitmap?: MonochromeBitmap | null;
  /** Opsi preferensi perangkat untuk auto-cutter dan baris feed akhir. */
  options?: ThermalReceiptOptions;
}

/** Data masukan untuk membangun halaman uji cetak printer thermal ESC/POS. */
export interface ThermalTestPageInput {
  /** Nama toko yang ditampilkan di bawah judul tes cetak. */
  tenantName: string;
  /** Lebar kertas thermal (`58` atau `80` mm). */
  receiptWidth: ReceiptWidth;
  /** Baud rate koneksi yang sedang dipilih untuk ditampilkan di struk tes. */
  baudRate: number;
  /** Mode auto-cutter opsional (`"auto"` sebagai default). */
  autoCut?: ThermalAutoCutMode;
  /** Jumlah baris feed akhir opsional (`0..10`, default `4`). */
  feedLines?: number;
  /** Logo toko monokrom 1-bit opsional untuk memverifikasi cetak raster. */
  logoBitmap?: MonochromeBitmap | null;
}

/**
 * Memastikan jumlah kolom cetak berupa bilangan bulat positif agar pembungkusan tidak loop tanpa henti.
 */
function assertPositiveColumns(maxCols: number): void {
  if (!Number.isInteger(maxCols) || maxCols <= 0) {
    throw new RangeError("Jumlah kolom printer harus berupa bilangan bulat positif.");
  }
}

/**
 * Membersihkan teks menjadi ASCII cetak PC437 yang aman untuk printer thermal.
 * Baris baru `\r\n` dan `\r` dinormalkan menjadi `\n`, simbol Unicode umum dipetakan
 * ke padanan ASCII, aksen dihilangkan lewat NFKD, dan karakter kontrol selain `\n` dibuang.
 *
 * @param value Teks mentah yang akan dikirim ke printer.
 * @returns Teks ASCII aman (`0x20..0x7E` dan `\n`).
 */
export function sanitizeEscPosText(value: string): string {
  let normalized = value
    .replace(/\r\n?/g, "\n")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");

  for (const [pattern, replacement] of UNICODE_REPLACEMENTS) {
    normalized = normalized.replace(pattern, replacement);
  }

  let output = "";
  for (let index = 0; index < normalized.length; index += 1) {
    const char = normalized[index];
    const code = normalized.charCodeAt(index);
    if (char === "\n") {
      output += "\n";
      continue;
    }
    if (code < ASCII_SPACE || code === 0x7f) {
      continue;
    }
    output += code > ASCII_TILDE ? ASCII_REPLACEMENT : char;
  }

  return output;
}

/**
 * Menormalkan teks satu baris agar karakter newline tak terduga tidak merusak kolom struk.
 */
function sanitizeSingleLine(value: string): string {
  return sanitizeEscPosText(value).replace(/\n+/g, " ").trim();
}

/**
 * Membungkus teks panjang menjadi baris-baris yang selalu muat dalam `maxCols` kolom.
 * Baris eksplisit `\n` dipertahankan, dan token tunggal yang lebih panjang dari `maxCols`
 * dipotong paksa agar tidak pernah meluap melewati tepi kertas.
 *
 * @param text Teks mentah (boleh multi-baris).
 * @param maxCols Batas kolom karakter (`32` untuk 58 mm, `48` untuk 80 mm).
 * @returns Array baris ASCII yang masing-masing berpanjang `<= maxCols`.
 */
export function wrapTextLines(text: string, maxCols: number): string[] {
  assertPositiveColumns(maxCols);

  const sanitized = sanitizeEscPosText(text);
  const logicalLines = sanitized.split("\n");
  const result: string[] = [];

  for (const rawLine of logicalLines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      result.push("");
      continue;
    }

    const words = trimmed.split(/\s+/);
    let currentLine = "";

    for (const word of words) {
      if (word.length > maxCols) {
        if (currentLine.length > 0) {
          result.push(currentLine);
          currentLine = "";
        }
        let offset = 0;
        while (offset + maxCols < word.length) {
          result.push(word.slice(offset, offset + maxCols));
          offset += maxCols;
        }
        currentLine = word.slice(offset);
        continue;
      }

      if (currentLine.length === 0) {
        currentLine = word;
      } else if (currentLine.length + 1 + word.length <= maxCols) {
        currentLine = `${currentLine} ${word}`;
      } else {
        result.push(currentLine);
        currentLine = word;
      }
    }

    if (currentLine.length > 0) {
      result.push(currentLine);
    }
  }

  return result;
}

/**
 * Meratakan satu baris pasangan label kiri dan nilai kanan dalam batas `maxCols` kolom.
 * Bila keduanya tidak muat sebaris, teks kiri dibungkus dan nilai kanan diletakkan
 * rata kanan pada baris berikutnya agar nominal total atau nomor struk tidak bertabrakan.
 *
 * @param left Teks label di sisi kiri.
 * @param right Teks nilai di sisi kanan.
 * @param maxCols Batas kolom karakter printer.
 * @returns Array baris siap cetak yang selalu berpanjang `<= maxCols`.
 */
export function formatKeyValueLine(
  left: string,
  right: string,
  maxCols: number,
): string[] {
  assertPositiveColumns(maxCols);

  const cleanLeft = sanitizeSingleLine(left);
  const cleanRight = sanitizeSingleLine(right);

  if (cleanLeft.length + 1 + cleanRight.length <= maxCols) {
    const padding = maxCols - cleanLeft.length - cleanRight.length;
    return [`${cleanLeft}${" ".repeat(padding)}${cleanRight}`];
  }

  const lines: string[] = [];
  if (cleanLeft.length > 0) {
    lines.push(...wrapTextLines(cleanLeft, maxCols));
  }

  if (cleanRight.length <= maxCols) {
    lines.push(`${" ".repeat(maxCols - cleanRight.length)}${cleanRight}`);
  } else {
    const rightLines = wrapTextLines(cleanRight, maxCols);
    const lastIndex = rightLines.length - 1;
    for (let index = 0; index < rightLines.length; index += 1) {
      const part = rightLines[index];
      lines.push(
        index === lastIndex
          ? `${" ".repeat(maxCols - part.length)}${part}`
          : part,
      );
    }
  }

  return lines;
}

/**
 * Meng-encode bitmap monokrom 1-bit menjadi satu atau lebih perintah raster ESC/POS `GS v 0`
 * berurutan secara vertikal (default per 24 baris agar aman untuk buffer Bluetooth printer RPP02N).
 * Lebar gambar dipadatkan ke kelipatan 8 piksel (padding putih di kanan) dengan
 * urutan bit MSB-first (`bit 7` = piksel paling kiri dalam setiap byte).
 * Tidak ada byte `LF` yang disisipkan di antara band karena `GS v 0` langsung memajukan kertas
 * tepat sejumlah baris pada setiap band.
 *
 * @param bitmap Data piksel monokrom (`0` putih, `1` hitam).
 * @param maxBandHeight Tinggi maksimum tiap band `GS v 0` dalam baris piksel (default `24`).
 * @returns Array byte perintah `GS v 0` berurutan lengkap beserta data raster.
 */
export function encodeMonochromeBitmapToEscPos(
  bitmap: MonochromeBitmap,
  maxBandHeight: number = DEFAULT_RASTER_BAND_HEIGHT,
): Uint8Array {
  const { width, height, pixels } = bitmap;

  if (!Number.isInteger(width) || width <= 0) {
    throw new RangeError("Lebar bitmap logo harus berupa bilangan bulat positif.");
  }
  if (!Number.isInteger(height) || height <= 0) {
    throw new RangeError("Tinggi bitmap logo harus berupa bilangan bulat positif.");
  }
  if (!Number.isInteger(maxBandHeight) || maxBandHeight <= 0) {
    throw new RangeError(
      "Tinggi band raster logo harus berupa bilangan bulat positif.",
    );
  }
  if (pixels.length !== width * height) {
    throw new RangeError("Panjang array piksel bitmap tidak sesuai dengan width * height.");
  }

  const widthBytes = Math.ceil(width / BITS_PER_BYTE);
  if (widthBytes > MAX_RASTER_DIMENSION || height > MAX_RASTER_DIMENSION) {
    throw new RangeError("Dimensi bitmap logo melebihi batas perintah GS v 0.");
  }

  const bandCount = Math.ceil(height / maxBandHeight);
  const output = new Uint8Array(
    bandCount * RASTER_CMD_HEADER_BYTES + widthBytes * height,
  );

  let offset = 0;
  for (let startY = 0; startY < height; startY += maxBandHeight) {
    const bandRows = Math.min(maxBandHeight, height - startY);
    output[offset] = GS;
    output[offset + 1] = 0x76;
    output[offset + 2] = 0x30;
    output[offset + 3] = 0x00;
    output[offset + 4] = widthBytes & 0xff;
    output[offset + 5] = (widthBytes >> 8) & 0xff;
    output[offset + 6] = bandRows & 0xff;
    output[offset + 7] = (bandRows >> 8) & 0xff;
    offset += RASTER_CMD_HEADER_BYTES;

    for (let localY = 0; localY < bandRows; localY += 1) {
      const rowStart = (startY + localY) * width;
      for (let byteCol = 0; byteCol < widthBytes; byteCol += 1) {
        let byteValue = 0;
        for (let bit = 0; bit < BITS_PER_BYTE; bit += 1) {
          const x = byteCol * BITS_PER_BYTE + bit;
          if (x < width && pixels[rowStart + x] !== 0) {
            byteValue |= 1 << (BITS_PER_BYTE - 1 - bit);
          }
        }
        output[offset] = byteValue;
        offset += 1;
      }
    }
  }

  return output;
}

/**
 * Mengubah baris teks ASCII murni menjadi byte diikuti `LF`.
 */
function encodeAsciiLine(line: string): Uint8Array {
  const bytes = new Uint8Array(line.length + 1);
  for (let index = 0; index < line.length; index += 1) {
    bytes[index] = line.charCodeAt(index);
  }
  bytes[line.length] = LF;
  return bytes;
}

/**
 * Menggabungkan sekumpulan potongan `Uint8Array` menjadi satu buffer berurutan.
 */
function concatByteChunks(chunks: Uint8Array[]): Uint8Array {
  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.byteLength;
  }

  const merged = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

/**
 * Menambahkan seluruh baris hasil pembungkusan teks ke antrean byte ESC/POS.
 */
function pushWrappedText(
  chunks: Uint8Array[],
  text: string,
  cols: number,
): void {
  const lines = wrapTextLines(text, cols);
  for (const line of lines) {
    chunks.push(encodeAsciiLine(line));
  }
}

/**
 * Menambahkan pasangan label kiri dan nilai kanan ke antrean byte ESC/POS.
 */
function pushKeyValue(
  chunks: Uint8Array[],
  left: string,
  right: string,
  cols: number,
): void {
  const lines = formatKeyValueLine(left, right, cols);
  for (const line of lines) {
    chunks.push(encodeAsciiLine(line));
  }
}

/**
 * Memvalidasi dan membatasi jumlah baris feed akhir ke rentang yang didukung.
 */
function resolveFeedLines(feedLines?: number): number {
  if (typeof feedLines !== "number" || !Number.isInteger(feedLines)) {
    return DEFAULT_THERMAL_FEED_LINES;
  }
  return Math.min(
    MAX_THERMAL_FEED_LINES,
    Math.max(MIN_THERMAL_FEED_LINES, feedLines),
  );
}

/**
 * Menormalkan mode auto-cutter agar aman terhadap nilai runtime yang tidak dikenal.
 */
function resolveAutoCutMode(autoCut?: ThermalAutoCutMode): ThermalAutoCutMode {
  return autoCut === "on" || autoCut === "off" ? autoCut : "auto";
}

/**
 * Menentukan apakah perintah partial cut `GS V B 3` perlu dikirim.
 */
function shouldEmitPartialCut(
  receiptWidth: ReceiptWidth,
  autoCut: ThermalAutoCutMode,
): boolean {
  if (autoCut === "on") {
    return true;
  }
  if (autoCut === "off") {
    return false;
  }
  return receiptWidth === 80;
}

/**
 * Menambahkan umpan kertas akhir (`ESC d n`) bila `n > 0` dan perintah potong bila aktif.
 */
function pushFeedAndCut(
  chunks: Uint8Array[],
  receiptWidth: ReceiptWidth,
  autoCut: ThermalAutoCutMode,
  feedLines: number,
): void {
  if (feedLines > 0) {
    chunks.push(new Uint8Array([ESC, 0x64, feedLines]));
  }
  if (shouldEmitPartialCut(receiptWidth, autoCut)) {
    chunks.push(CMD_PARTIAL_CUT);
  }
}

/**
 * Menyusun seluruh perintah biner ESC/POS untuk satu struk transaksi POS.
 * Mendukung lebar kertas 58 mm (32 kolom) dan 80 mm (48 kolom), dengan opsi
 * auto-cutter dan baris feed akhir per perangkat.
 *
 * @param input Data transaksi, profil toko, kasir, outlet opsional, logo, dan opsi perangkat.
 * @returns Buffer biner `Uint8Array` siap dikirim ke printer thermal.
 */
export function buildThermalReceiptEscPos(
  input: ThermalReceiptInput,
): Uint8Array {
  const { sale, tenant, cashierName, outletName, logoBitmap, options } = input;
  const cols =
    tenant.receiptWidth === 80 ? THERMAL_COLUMNS[80] : THERMAL_COLUMNS[58];
  const divider = encodeAsciiLine("-".repeat(cols));
  const chunks: Uint8Array[] = [CMD_INIT, CMD_CODEPAGE_PC437];

  // Header tengah: logo opsional, header tambahan, nama toko tebal tinggi ganda, outlet, alamat, telepon, penanda void.
  chunks.push(CMD_ALIGN_CENTER);

  if (logoBitmap) {
    chunks.push(encodeMonochromeBitmapToEscPos(logoBitmap), CMD_LINE_FEED);
  }

  const headerText = tenant.receiptHeader
    ? sanitizeEscPosText(tenant.receiptHeader).trim()
    : "";
  if (headerText.length > 0) {
    pushWrappedText(chunks, tenant.receiptHeader ?? "", cols);
  }

  chunks.push(CMD_BOLD_ON, CMD_SIZE_DOUBLE_HEIGHT);
  pushWrappedText(chunks, sanitizeSingleLine(tenant.name), cols);
  chunks.push(CMD_SIZE_NORMAL, CMD_BOLD_OFF);

  const cleanOutlet = outletName ? sanitizeSingleLine(outletName) : "";
  if (cleanOutlet.length > 0) {
    pushWrappedText(chunks, cleanOutlet, cols);
  }

  const addressText = tenant.address
    ? sanitizeEscPosText(tenant.address).trim()
    : "";
  if (addressText.length > 0) {
    pushWrappedText(chunks, tenant.address ?? "", cols);
  }

  const cleanPhone = tenant.phone ? sanitizeSingleLine(tenant.phone) : "";
  if (cleanPhone.length > 0) {
    pushWrappedText(chunks, `Telp: ${cleanPhone}`, cols);
  }

  if (sale.status === "voided") {
    chunks.push(CMD_BOLD_ON);
    pushWrappedText(chunks, VOIDED_BANNER_TEXT, cols);
    chunks.push(CMD_BOLD_OFF);
  }

  chunks.push(CMD_ALIGN_LEFT, divider);

  // Metadata transaksi.
  pushKeyValue(chunks, "No", sale.receiptNumber, cols);
  pushKeyValue(
    chunks,
    "Waktu",
    formatReceiptDateTime(sale.soldAt, tenant.timezone),
    cols,
  );
  pushKeyValue(chunks, "Kasir", cashierName, cols);
  chunks.push(divider);

  // Rincian baris item: nama tebal lalu jumlah x harga satuan di kiri dan subtotal di kanan.
  for (const item of sale.items) {
    chunks.push(CMD_BOLD_ON);
    pushWrappedText(chunks, sanitizeSingleLine(item.name), cols);
    chunks.push(CMD_BOLD_OFF);

    const qtyText = formatQuantityDisplay(item.quantity, item.unitAllowDecimal);
    const unitText = sanitizeSingleLine(item.unitName);
    const unitPriceText = formatRupiah(item.unitPrice);
    const lineLeft = `${qtyText} ${unitText} x ${unitPriceText}`;
    pushKeyValue(chunks, lineLeft, formatRupiah(item.subtotal), cols);
  }

  chunks.push(divider);

  // Ringkasan total dan pembayaran.
  const isCash = sale.paymentMethod?.type === "cash";
  const paymentName = sale.paymentMethod?.name ?? DEFAULT_PAYMENT_LABEL;
  const paidAmount = isCash ? (sale.cashReceived ?? sale.total) : sale.total;

  chunks.push(CMD_BOLD_ON);
  pushKeyValue(chunks, "TOTAL", formatRupiah(sale.total), cols);
  chunks.push(CMD_BOLD_OFF);

  pushKeyValue(chunks, paymentName, formatRupiah(paidAmount), cols);

  if (isCash) {
    pushKeyValue(chunks, "Kembali", formatRupiah(sale.changeAmount ?? 0), cols);
  }

  const cleanReference = sale.referenceNumber
    ? sanitizeSingleLine(sale.referenceNumber)
    : "";
  if (cleanReference.length > 0) {
    pushKeyValue(chunks, "Ref", cleanReference, cols);
  }

  chunks.push(divider);

  // Footer tengah.
  const rawFooter = tenant.receiptFooter ?? "";
  const footerText =
    sanitizeEscPosText(rawFooter).trim().length > 0
      ? rawFooter
      : DEFAULT_FOOTER_TEXT;
  chunks.push(CMD_ALIGN_CENTER);
  pushWrappedText(chunks, footerText, cols);

  // Umpan kertas akhir dan potong otomatis mengikuti opsi perangkat serta lebar kertas.
  pushFeedAndCut(
    chunks,
    tenant.receiptWidth,
    resolveAutoCutMode(options?.autoCut),
    resolveFeedLines(options?.feedLines),
  );

  return concatByteChunks(chunks);
}

/**
 * Menyusun halaman uji cetak ESC/POS untuk memverifikasi koneksi serial, baud rate,
 * raster logo, lebar kolom kertas, jumlah feed akhir, serta perilaku auto-cutter.
 *
 * @param input Profil ringkas toko dan preferensi printer perangkat saat ini.
 * @returns Buffer biner `Uint8Array` siap dikirim ke printer thermal.
 */
export function buildThermalTestPageEscPos(
  input: ThermalTestPageInput,
): Uint8Array {
  const { tenantName, receiptWidth, baudRate, logoBitmap } = input;
  const cols =
    receiptWidth === 80 ? THERMAL_COLUMNS[80] : THERMAL_COLUMNS[58];
  const autoCut = resolveAutoCutMode(input.autoCut);
  const feedLines = resolveFeedLines(input.feedLines);
  const divider = encodeAsciiLine("-".repeat(cols));
  const ruler = RULER_DIGIT_PATTERN.repeat(Math.ceil(cols / 10)).slice(0, cols);
  const chunks: Uint8Array[] = [CMD_INIT, CMD_CODEPAGE_PC437];

  chunks.push(CMD_ALIGN_CENTER);

  if (logoBitmap) {
    chunks.push(encodeMonochromeBitmapToEscPos(logoBitmap), CMD_LINE_FEED);
  }

  chunks.push(CMD_BOLD_ON);
  pushWrappedText(chunks, TEST_PAGE_TITLE_TEXT, cols);
  chunks.push(CMD_BOLD_OFF);

  const cleanTenantName = sanitizeSingleLine(tenantName);
  if (cleanTenantName.length > 0) {
    pushWrappedText(chunks, cleanTenantName, cols);
  }

  chunks.push(CMD_ALIGN_LEFT, divider);
  pushKeyValue(chunks, "Lebar Kertas", `${receiptWidth} mm (${cols} kol)`, cols);
  pushKeyValue(chunks, "Baud Rate", `${baudRate} bps`, cols);
  pushKeyValue(chunks, "Auto-Cutter", AUTO_CUT_LABELS[autoCut], cols);
  pushKeyValue(chunks, "Feed Akhir", `${feedLines} baris`, cols);
  pushKeyValue(chunks, "Logo", logoBitmap ? "Aktif" : "Nonaktif", cols);
  chunks.push(divider, encodeAsciiLine(ruler), divider);

  chunks.push(CMD_ALIGN_CENTER);
  pushWrappedText(chunks, TEST_PAGE_READY_TEXT, cols);

  pushFeedAndCut(chunks, receiptWidth, autoCut, feedLines);

  return concatByteChunks(chunks);
}