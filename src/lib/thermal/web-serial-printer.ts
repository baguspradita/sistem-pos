/**
 * @file web-serial-printer.ts
 * Transport Web Serial API sisi klien untuk printer thermal ESC/POS (Bluetooth SPP / USB serial)
 * serta rasterizer logo toko aman-transparansi ke bitmap monokrom 1-bit.
 *
 * Koneksi port disimpan pada level modul agar sesi kasir tidak perlu memilih ulang
 * port COM setiap kali mencetak struk transaksi baru.
 */
"use client";

import {
  THERMAL_MAX_LOGO_HEIGHT_PX,
  THERMAL_MAX_LOGO_WIDTH_PX,
  type MonochromeBitmap,
} from "./escpos";
import {
  DEFAULT_THERMAL_BAUD_RATE,
  getThermalPrinterSettings,
  THERMAL_BAUD_RATES,
  type ThermalBaudRate,
} from "./printer-settings";

export {
  DEFAULT_THERMAL_BAUD_RATE,
  THERMAL_BAUD_RATES,
  type ThermalBaudRate,
};

const SERIAL_DATA_BITS = 8;
const SERIAL_STOP_BITS = 1;
// Pengiriman per 128 byte dengan jeda 25 ms mencegah overflow buffer Bluetooth SPP pada VSC TM-58V.
const SERIAL_CHUNK_BYTES = 128;
const SERIAL_CHUNK_DELAY_MS = 25;
const LOGO_RASTER_TIMEOUT_MS = 6000;
const LOGO_BITMAP_CACHE_MAX_ENTRIES = 8;
const LOGO_MIN_WIDTH_PX = 8;
const BITS_PER_BYTE = 8;
const WHITE_HEX = "#FFFFFF";
const LUMA_RED_WEIGHT = 0.299;
const LUMA_GREEN_WEIGHT = 0.587;
const LUMA_BLUE_WEIGHT = 0.114;
const WHITE_SNAP_THRESHOLD = 245;
const DITHER_THRESHOLD = 128;
const MAX_BYTE_VALUE = 255;

/** Definisi lokal ringan Web Serial API agar tidak perlu menambah paket `@types/w3c-web-serial`. */
interface SerialPortInfoLike {
  usbVendorId?: number;
  usbProductId?: number;
}

interface SerialOpenOptionsLike {
  baudRate: number;
  dataBits: 7 | 8;
  stopBits: 1 | 2;
  parity: "none" | "even" | "odd";
  flowControl: "none" | "hardware";
}

interface SerialPortLike {
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  getInfo?: () => SerialPortInfoLike;
  open: (options: SerialOpenOptionsLike) => Promise<void>;
  close: () => Promise<void>;
}

interface SerialLike {
  requestPort: () => Promise<SerialPortLike>;
  getPorts: () => Promise<SerialPortLike[]>;
}

interface NavigatorWithSerial extends Navigator {
  serial?: SerialLike;
}

/** Ringkasan status dukungan dan koneksi printer thermal saat ini. */
export interface ThermalPrinterStatus {
  /** `true` bila browser menyediakan `navigator.serial`. */
  supported: boolean;
  /** `true` bila ada port serial aktif yang siap menerima data cetak. */
  connected: boolean;
  /** Label singkat port aktif (mis. `USB 0416:5011` atau `Serial COM`), atau `null` bila terputus. */
  portLabel: string | null;
  /** Baud rate aktif yang dipakai saat membuka port. */
  baudRate: number;
}

/** Callback pelanggan perubahan status koneksi printer thermal. */
export type ThermalPrinterStatusListener = (
  status: ThermalPrinterStatus,
) => void;

/** Error khusus saat pengguna menutup dialog pemilihan port serial tanpa memilih perangkat. */
export class ThermalPrinterCancelledError extends Error {
  constructor() {
    super("Pemilihan printer dibatalkan.");
    this.name = "ThermalPrinterCancelledError";
  }
}

let activePort: SerialPortLike | null = null;
let activeBaudRate: number = DEFAULT_THERMAL_BAUD_RATE;
let cachedStatus: ThermalPrinterStatus = {
  supported: false,
  connected: false,
  portLabel: null,
  baudRate: DEFAULT_THERMAL_BAUD_RATE,
};
const logoBitmapCache = new Map<string, MonochromeBitmap>();
const statusListeners = new Set<ThermalPrinterStatusListener>();

/**
 * Mengembalikan objek `navigator.serial` bila tersedia di lingkungan browser.
 */
function getNavigatorSerial(): SerialLike | null {
  if (typeof navigator === "undefined") {
    return null;
  }
  const candidate = (navigator as NavigatorWithSerial).serial;
  if (
    candidate &&
    typeof candidate.requestPort === "function" &&
    typeof candidate.getPorts === "function"
  ) {
    return candidate;
  }
  return null;
}

/**
 * Mengecek apakah port serial sudah terbuka dan memiliki stream tulis aktif.
 */
function isPortConnected(port: SerialPortLike | null): boolean {
  return port !== null && port.writable !== null;
}

/**
 * Memformat ID hex 16-bit USB (mis. `0x0416` -> `"0416"`).
 */
function formatUsbHex(value: number): string {
  return value.toString(16).toUpperCase().padStart(4, "0");
}

/**
 * Menyusun label port ramah pengguna berdasarkan info USB jika tersedia.
 */
function resolvePortLabel(port: SerialPortLike | null): string | null {
  if (!isPortConnected(port) || port === null) {
    return null;
  }
  try {
    const info = port.getInfo?.();
    if (
      info &&
      typeof info.usbVendorId === "number" &&
      typeof info.usbProductId === "number"
    ) {
      return `USB ${formatUsbHex(info.usbVendorId)}:${formatUsbHex(info.usbProductId)}`;
    }
  } catch {
    // Beberapa implementasi Bluetooth SPP tidak mengembalikan metadata USB.
  }
  return "Serial COM";
}

/**
 * Memvalidasi baud rate agar hanya menerima bilangan bulat positif.
 * Bila tidak diberikan, memakai preferensi perangkat tersimpan.
 */
function resolveBaudRate(baudRate?: number): number {
  const candidate = baudRate ?? getThermalPrinterSettings().baudRate;
  if (!Number.isInteger(candidate) || candidate <= 0) {
    throw new RangeError("Baud rate printer harus berupa bilangan bulat positif.");
  }
  return candidate;
}

/**
 * Mendeteksi `DOMException` bertipe `NotFoundError` saat picker port dibatalkan pengguna.
 */
function isPickerCancelledError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "NotFoundError"
  );
}

/**
 * Memperbarui referensi `cachedStatus` hanya saat nilainya berubah agar aman untuk `useSyncExternalStore`.
 */
function refreshCachedStatus(): ThermalPrinterStatus {
  const supported = isWebSerialSupported();
  const connected = isPortConnected(activePort);
  const portLabel = connected ? resolvePortLabel(activePort) : null;
  const baudRate = activeBaudRate;

  if (
    cachedStatus.supported === supported &&
    cachedStatus.connected === connected &&
    cachedStatus.portLabel === portLabel &&
    cachedStatus.baudRate === baudRate
  ) {
    return cachedStatus;
  }

  cachedStatus = {
    supported,
    connected,
    portLabel,
    baudRate,
  };
  return cachedStatus;
}

/**
 * Memberi tahu seluruh subscriber ketika status koneksi printer berubah.
 */
function notifyStatusListeners(): void {
  const snapshot = refreshCachedStatus();
  for (const listener of statusListeners) {
    listener(snapshot);
  }
}

/**
 * Menutup port serial secara aman tanpa melempar error ke pemanggil.
 */
async function closePortSafely(port: SerialPortLike): Promise<void> {
  try {
    await port.close();
  } catch {
    // Port mungkin sudah dicabut atau tertutup oleh sistem operasi.
  }
}

/**
 * Membuka port serial jika stream baca/tulis belum terbuka, lalu menyimpannya sebagai port aktif.
 */
async function openPortIfNeeded(
  port: SerialPortLike,
  baudRate: number,
): Promise<void> {
  if (!port.readable && !port.writable) {
    await port.open({
      baudRate,
      dataBits: SERIAL_DATA_BITS,
      stopBits: SERIAL_STOP_BITS,
      parity: "none",
      flowControl: "none",
    });
  }
  activePort = port;
  activeBaudRate = baudRate;
  notifyStatusListeners();
}

/**
 * Menunggu jeda milidetik sederhana untuk pacing chunk Bluetooth SPP.
 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

/**
 * Mengecek apakah browser saat ini mendukung Web Serial API.
 *
 * @returns `true` bila `navigator.serial` tersedia.
 */
export function isWebSerialSupported(): boolean {
  return getNavigatorSerial() !== null;
}

/**
 * Mengambil snapshot status koneksi printer thermal saat ini dengan referensi objek stabil
 * selama seluruh field tidak berubah.
 *
 * @returns Status dukungan browser, status koneksi, label port, dan baud rate aktif.
 */
export function getThermalPrinterStatus(): ThermalPrinterStatus {
  return refreshCachedStatus();
}

/**
 * Mendaftarkan listener perubahan status koneksi printer thermal.
 *
 * @param listener Fungsi yang dipanggil setiap kali status koneksi berubah.
 * @returns Fungsi berhenti langganan (unsubscribe).
 */
export function subscribeThermalPrinter(
  listener: ThermalPrinterStatusListener,
): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

/**
 * Meminta pengguna memilih port serial printer thermal lalu membukanya untuk sesi POS ini.
 * Melempar {@link ThermalPrinterCancelledError} bila pengguna membatalkan dialog pemilihan port.
 *
 * @param baudRate Baud rate koneksi (default mengikuti preferensi perangkat tersimpan).
 * @returns Status koneksi terbaru setelah port berhasil dibuka.
 */
export async function connectThermalPrinter(
  baudRate?: number,
): Promise<ThermalPrinterStatus> {
  const serial = getNavigatorSerial();
  if (!serial) {
    throw new Error(
      "Browser ini belum mendukung Web Serial API untuk cetak thermal langsung.",
    );
  }

  const targetBaudRate = resolveBaudRate(baudRate);
  let selectedPort: SerialPortLike;

  try {
    selectedPort = await serial.requestPort();
  } catch (error) {
    if (isPickerCancelledError(error)) {
      throw new ThermalPrinterCancelledError();
    }
    throw error;
  }

  if (activePort && activePort !== selectedPort) {
    const previousPort = activePort;
    activePort = null;
    await closePortSafely(previousPort);
  }

  // Tutup dan buka ulang bila pengguna memilih port yang sama dengan baud rate berbeda.
  if (
    activePort === selectedPort &&
    isPortConnected(selectedPort) &&
    activeBaudRate !== targetBaudRate
  ) {
    activePort = null;
    await closePortSafely(selectedPort);
  }

  await openPortIfNeeded(selectedPort, targetBaudRate);
  return getThermalPrinterStatus();
}

/**
 * Mencoba menyambungkan kembali secara diam-diam ke port yang sudah pernah diberi izin
 * tanpa memunculkan dialog pemilih perangkat. Aman dipanggil saat layar kasir dimuat.
 *
 * @param baudRate Baud rate koneksi (default mengikuti preferensi perangkat tersimpan).
 * @returns Status koneksi saat ini tanpa melempar error.
 */
export async function tryReconnectThermalPrinter(
  baudRate?: number,
): Promise<ThermalPrinterStatus> {
  try {
    const serial = getNavigatorSerial();
    if (!serial) {
      return getThermalPrinterStatus();
    }

    const targetBaudRate = resolveBaudRate(baudRate);
    if (isPortConnected(activePort)) {
      return getThermalPrinterStatus();
    }

    const ports = await serial.getPorts();
    for (const port of ports) {
      try {
        await openPortIfNeeded(port, targetBaudRate);
        break;
      } catch {
        // Coba port izin berikutnya bila port ini sedang tidak terhubung atau dipakai aplikasi lain.
      }
    }
  } catch {
    // Reconnect otomatis di awal sesi tidak boleh mengganggu alur kasir.
  }

  return getThermalPrinterStatus();
}

/**
 * Menyesuaikan baud rate pada port serial yang sedang terhubung dengan menutup lalu
 * membuka kembali port yang sama tanpa meminta pengguna memilih ulang perangkat.
 * Bila tidak ada port aktif atau baud rate sudah sama, status saat ini dikembalikan.
 *
 * @param baudRate Baud rate target yang diinginkan.
 * @returns Status koneksi terbaru.
 */
export async function ensureThermalPrinterBaudRate(
  baudRate: ThermalBaudRate,
): Promise<ThermalPrinterStatus> {
  const targetBaudRate = resolveBaudRate(baudRate);
  const port = activePort;
  if (!port || !isPortConnected(port) || activeBaudRate === targetBaudRate) {
    return getThermalPrinterStatus();
  }

  activePort = null;
  await closePortSafely(port);
  if (port.readable || port.writable) {
    activePort = port;
    notifyStatusListeners();
    throw new Error(
      "Gagal menutup koneksi lama untuk mengubah baud rate printer.",
    );
  }

  try {
    await openPortIfNeeded(port, targetBaudRate);
  } catch (error) {
    notifyStatusListeners();
    throw error;
  }

  return getThermalPrinterStatus();
}

/**
 * Menutup port serial printer thermal aktif dan mereset status koneksi modul.
 */
export async function disconnectThermalPrinter(): Promise<void> {
  const port = activePort;
  activePort = null;
  if (port) {
    await closePortSafely(port);
  }
  notifyStatusListeners();
}

/**
 * Mengirim buffer byte ESC/POS secara bertahap (128 byte per chunk, jeda 25 ms).
 * Mengembalikan kendali lock writer di `finally` dalam segala kondisi.
 */
async function sendChunksToPort(
  port: SerialPortLike,
  bytes: Uint8Array,
  onFirstChunkSent: () => void,
): Promise<void> {
  const writable = port.writable;
  if (!writable) {
    throw new Error("Koneksi printer thermal terputus.");
  }

  const writer = writable.getWriter();
  let sentFirstChunk = false;
  try {
    for (
      let offset = 0;
      offset < bytes.byteLength;
      offset += SERIAL_CHUNK_BYTES
    ) {
      const end = Math.min(offset + SERIAL_CHUNK_BYTES, bytes.byteLength);
      const chunk = bytes.subarray(offset, end);
      await writer.write(chunk);
      if (!sentFirstChunk) {
        sentFirstChunk = true;
        onFirstChunkSent();
      }
      if (end < bytes.byteLength) {
        await delay(SERIAL_CHUNK_DELAY_MS);
      }
    }
  } finally {
    writer.releaseLock();
  }
}

/**
 * Menulis data byte ESC/POS ke printer thermal dalam chunk kecil berjeda agar buffer
 * Bluetooth SPP pada printer 58 mm tidak meluap. Bila port sempat tertutup sebelum
 * chunk pertama terkirim, fungsi mencoba membuka ulang satu kali sebelum melempar error.
 *
 * @param bytes Buffer biner perintah ESC/POS hasil `buildThermalReceiptEscPos`.
 */
export async function writeEscPosChunked(bytes: Uint8Array): Promise<void> {
  if (bytes.byteLength === 0) {
    return;
  }

  const port = activePort;
  if (!port) {
    throw new Error(
      "Printer thermal belum terhubung. Hubungkan printer terlebih dahulu.",
    );
  }

  let wroteAnyChunk = false;

  try {
    if (!isPortConnected(port)) {
      await openPortIfNeeded(port, activeBaudRate);
    }
    await sendChunksToPort(port, bytes, () => {
      wroteAnyChunk = true;
    });
  } catch {
    // Hanya coba buka ulang dan ulangi dari byte 0 bila belum ada satu pun chunk terkirim
    // agar struk tidak tercetak sebagian lalu berulang dua kali di kertas.
    if (!wroteAnyChunk) {
      try {
        await closePortSafely(port);
        await openPortIfNeeded(port, activeBaudRate);
        await sendChunksToPort(port, bytes, () => {
          wroteAnyChunk = true;
        });
        return;
      } catch {
        // Jatuhkan ke penanganan pemutusan koneksi di bawah.
      }
    }

    activePort = null;
    notifyStatusListeners();
    throw new Error(
      "Pengiriman data ke printer thermal terputus. Periksa koneksi Bluetooth atau kabel printer lalu hubungkan kembali.",
    );
  }
}

/**
 * Membatasi nilai floating-point luminansi ke rentang byte `0..255`.
 */
function clampByte(value: number): number {
  if (value <= 0) {
    return 0;
  }
  if (value >= MAX_BYTE_VALUE) {
    return MAX_BYTE_VALUE;
  }
  return value;
}

/**
 * Mengonversi buffer piksel RGBA menjadi bitmap monokrom 1-bit menggunakan
 * luminansi Rec.601 dan dithering Floyd-Steinberg yang dibatasi rentang `0..255`.
 */
function convertRgbaToMonochromeBitmap(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): MonochromeBitmap {
  const pixelCount = width * height;
  const luminance = new Float32Array(pixelCount);

  for (let index = 0; index < pixelCount; index += 1) {
    const rgbaOffset = index * 4;
    const rawLuma =
      LUMA_RED_WEIGHT * rgba[rgbaOffset] +
      LUMA_GREEN_WEIGHT * rgba[rgbaOffset + 1] +
      LUMA_BLUE_WEIGHT * rgba[rgbaOffset + 2];
    // Snap area nyaris putih ke 255 agar artefak kompresi tidak menimbulkan bintik hitam acak.
    luminance[index] =
      rawLuma >= WHITE_SNAP_THRESHOLD ? MAX_BYTE_VALUE : rawLuma;
  }

  const pixels = new Uint8Array(pixelCount);

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * width;
    for (let x = 0; x < width; x += 1) {
      const index = rowStart + x;
      const current = clampByte(luminance[index]);
      const isBlack = current < DITHER_THRESHOLD;
      const quantized = isBlack ? 0 : MAX_BYTE_VALUE;
      pixels[index] = isBlack ? 1 : 0;

      const error = current - quantized;
      if (error === 0) {
        continue;
      }

      if (x + 1 < width) {
        luminance[index + 1] += error * (7 / 16);
      }
      if (y + 1 < height) {
        const nextRowIndex = index + width;
        if (x > 0) {
          luminance[nextRowIndex - 1] += error * (3 / 16);
        }
        luminance[nextRowIndex] += error * (5 / 16);
        if (x + 1 < width) {
          luminance[nextRowIndex + 1] += error * (1 / 16);
        }
      }
    }
  }

  return { width, height, pixels };
}

/**
 * Memuat gambar dari `Blob` menggunakan `HTMLImageElement` sebagai cadangan
 * ketika `createImageBitmap` tidak tersedia atau gagal mendekode format tertentu.
 */
async function loadImageElementFromBlob(
  blob: Blob,
  signal: AbortSignal,
): Promise<{ image: HTMLImageElement; cleanup: () => void }> {
  const objectUrl = URL.createObjectURL(blob);
  const cleanup = () => URL.revokeObjectURL(objectUrl);

  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      const onLoad = () => resolve();
      const onError = () => reject(new Error("Gagal memuat gambar logo."));
      const onAbort = () => reject(new Error("Pemuatan logo melewati batas waktu."));
      image.addEventListener("load", onLoad, { once: true, signal });
      image.addEventListener("error", onError, { once: true, signal });
      signal.addEventListener("abort", onAbort, { once: true });
      image.src = objectUrl;
    });
    return { image, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

/**
 * Menyimpan hasil rasterisasi logo ke cache LRU berukuran kecil agar cetak ulang instan.
 */
function cacheLogoBitmap(key: string, bitmap: MonochromeBitmap): void {
  if (logoBitmapCache.has(key)) {
    logoBitmapCache.delete(key);
  } else if (logoBitmapCache.size >= LOGO_BITMAP_CACHE_MAX_ENTRIES) {
    const oldestKey = logoBitmapCache.keys().next().value;
    if (oldestKey !== undefined) {
      logoBitmapCache.delete(oldestKey);
    }
  }
  logoBitmapCache.set(key, bitmap);
}

/**
 * Mengambil bitmap logo dari cache dan menyegarkan urutan LRU-nya bila ditemukan.
 */
function getCachedLogoBitmap(key: string): MonochromeBitmap | null {
  const cached = logoBitmapCache.get(key);
  if (!cached) {
    return null;
  }
  logoBitmapCache.delete(key);
  logoBitmapCache.set(key, cached);
  return cached;
}

/**
 * Menggambar sumber gambar apa pun ke canvas off-screen berlatar `#FFFFFF` lalu
 * mengonversinya menjadi `MonochromeBitmap` dengan lebar kelipatan 8 piksel.
 */
function drawSourceToMonochromeBitmap(
  source: CanvasImageSource,
  sourceWidth: number,
  sourceHeight: number,
  maxWidthPx: number,
  maxHeightPx: number,
): MonochromeBitmap | null {
  if (
    typeof document === "undefined" ||
    sourceWidth <= 0 ||
    sourceHeight <= 0 ||
    !Number.isFinite(maxWidthPx) ||
    maxWidthPx <= 0 ||
    !Number.isFinite(maxHeightPx) ||
    maxHeightPx <= 0
  ) {
    return null;
  }

  const safeMaxWidth = Math.max(
    LOGO_MIN_WIDTH_PX,
    Math.min(Math.floor(maxWidthPx), THERMAL_MAX_LOGO_WIDTH_PX[80]),
  );
  const alignedMaxWidth =
    Math.floor(safeMaxWidth / BITS_PER_BYTE) * BITS_PER_BYTE;
  const safeMaxHeight = Math.max(
    1,
    Math.min(Math.floor(maxHeightPx), THERMAL_MAX_LOGO_HEIGHT_PX),
  );

  const scale = Math.min(
    alignedMaxWidth / sourceWidth,
    safeMaxHeight / sourceHeight,
    1,
  );
  const drawWidth = Math.max(1, Math.round(sourceWidth * scale));
  const drawHeight = Math.max(1, Math.round(sourceHeight * scale));
  const canvasWidth = Math.max(
    LOGO_MIN_WIDTH_PX,
    Math.ceil(drawWidth / BITS_PER_BYTE) * BITS_PER_BYTE,
  );
  const canvasHeight = Math.max(1, drawHeight);
  const drawOffsetX = Math.floor((canvasWidth - drawWidth) / 2);

  const canvas = document.createElement("canvas");
  canvas.width = canvasWidth;
  canvas.height = canvasHeight;

  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) {
    return null;
  }

  // Isi putih solid sebelum menggambar agar PNG transparan tidak berubah menjadi kotak hitam.
  context.fillStyle = WHITE_HEX;
  context.fillRect(0, 0, canvasWidth, canvasHeight);
  context.drawImage(source, drawOffsetX, 0, drawWidth, drawHeight);

  const imageData = context.getImageData(0, 0, canvasWidth, canvasHeight);
  return convertRgbaToMonochromeBitmap(
    imageData.data,
    canvasWidth,
    canvasHeight,
  );
}

/**
 * Merasterisasi elemen `<img>` yang sudah selesai dimuat di DOM secara sinkron
 * menjadi {@link MonochromeBitmap} tanpa permintaan jaringan ulang.
 * Mengembalikan `null` bila gambar belum siap atau canvas terkena pembatasan CORS (tainted).
 *
 * @param image Elemen `HTMLImageElement` logo yang sudah dimuat.
 * @param maxWidthPx Batas lebar maksimum dalam piksel.
 * @param maxHeightPx Batas tinggi maksimum dalam piksel (default `96`).
 * @returns Bitmap monokrom 1-bit siap encode, atau `null` agar pemanggil dapat fallback ke `fetch`.
 */
export function rasterizeImageElementToMonochromeBitmap(
  image: HTMLImageElement,
  maxWidthPx: number,
  maxHeightPx: number = THERMAL_MAX_LOGO_HEIGHT_PX,
): MonochromeBitmap | null {
  if (
    typeof document === "undefined" ||
    !image.complete ||
    image.naturalWidth <= 0 ||
    image.naturalHeight <= 0
  ) {
    return null;
  }

  try {
    return drawSourceToMonochromeBitmap(
      image,
      image.naturalWidth,
      image.naturalHeight,
      maxWidthPx,
      maxHeightPx,
    );
  } catch {
    // Canvas dapat terkena taint pada sumber cross-origin tanpa CORS; fallback ke fetch.
    return null;
  }
}

/**
 * Mendekode blob logo lalu merasterisasinya melalui {@link drawSourceToMonochromeBitmap}.
 */
async function rasterizeLogoBlob(
  blob: Blob,
  maxWidthPx: number,
  maxHeightPx: number,
  signal: AbortSignal,
): Promise<MonochromeBitmap | null> {
  if (
    !Number.isFinite(maxWidthPx) ||
    maxWidthPx <= 0 ||
    !Number.isFinite(maxHeightPx) ||
    maxHeightPx <= 0
  ) {
    return null;
  }

  let source: CanvasImageSource;
  let sourceWidth: number;
  let sourceHeight: number;
  let releaseSource: () => void = () => undefined;

  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      source = bitmap;
      sourceWidth = bitmap.width;
      sourceHeight = bitmap.height;
      releaseSource = () => bitmap.close();
    } catch {
      const fallback = await loadImageElementFromBlob(blob, signal);
      source = fallback.image;
      sourceWidth = fallback.image.naturalWidth;
      sourceHeight = fallback.image.naturalHeight;
      releaseSource = fallback.cleanup;
    }
  } else {
    const fallback = await loadImageElementFromBlob(blob, signal);
    source = fallback.image;
    sourceWidth = fallback.image.naturalWidth;
    sourceHeight = fallback.image.naturalHeight;
    releaseSource = fallback.cleanup;
  }

  try {
    if (signal.aborted || sourceWidth <= 0 || sourceHeight <= 0) {
      return null;
    }

    return drawSourceToMonochromeBitmap(
      source,
      sourceWidth,
      sourceHeight,
      maxWidthPx,
      maxHeightPx,
    );
  } finally {
    releaseSource();
  }
}

/**
 * Mengunduh logo toko dan mengonversinya menjadi {@link MonochromeBitmap} untuk dicetak
 * sebagai raster ESC/POS. Memanfaatkan cache memori terbatas dan `cache: "force-cache"`
 * agar cetak ulang tidak menunggu jaringan. Selalu mengembalikan `null` bila gagal,
 * bukan URL `http:`/`https:`, atau melewati batas waktu 6.000 ms agar logo bermasalah
 * tidak pernah menghambat cetak struk.
 *
 * @param url URL logo toko (utamakan path same-origin seperti `/api/tenant/logo`).
 * @param maxWidthPx Batas lebar maksimum dalam piksel (mis. `224` untuk 58 mm, `320` untuk 80 mm).
 * @param maxHeightPx Batas tinggi maksimum dalam piksel (default `96`).
 * @returns Bitmap monokrom 1-bit siap encode, atau `null` bila tidak dapat dirasterisasi.
 */
export async function rasterizeImageUrlToMonochromeBitmap(
  url: string,
  maxWidthPx: number,
  maxHeightPx: number = THERMAL_MAX_LOGO_HEIGHT_PX,
): Promise<MonochromeBitmap | null> {
  if (
    typeof window === "undefined" ||
    typeof document === "undefined" ||
    typeof fetch !== "function"
  ) {
    return null;
  }

  const trimmedUrl = url.trim();
  if (trimmedUrl.length === 0) {
    return null;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(trimmedUrl, window.location.href);
  } catch {
    return null;
  }

  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return null;
  }

  const cacheKey = `${trimmedUrl}|${maxWidthPx}|${maxHeightPx}`;
  const cachedBitmap = getCachedLogoBitmap(cacheKey);
  if (cachedBitmap) {
    return cachedBitmap;
  }

  const controller = new AbortController();
  let timeoutId: number | undefined;

  const timeoutPromise = new Promise<null>((resolve) => {
    timeoutId = window.setTimeout(() => {
      controller.abort();
      resolve(null);
    }, LOGO_RASTER_TIMEOUT_MS);
  });

  const workPromise = (async (): Promise<MonochromeBitmap | null> => {
    const response = await fetch(parsedUrl.toString(), {
      credentials: "same-origin",
      cache: "force-cache",
      signal: controller.signal,
    });
    if (!response.ok || controller.signal.aborted) {
      return null;
    }

    const blob = await response.blob();
    if (blob.size === 0 || controller.signal.aborted) {
      return null;
    }

    return rasterizeLogoBlob(blob, maxWidthPx, maxHeightPx, controller.signal);
  })().catch(() => null);

  try {
    const bitmap = await Promise.race([workPromise, timeoutPromise]);
    if (bitmap) {
      cacheLogoBitmap(cacheKey, bitmap);
    }
    return bitmap;
  } finally {
    controller.abort();
    if (timeoutId !== undefined) {
      window.clearTimeout(timeoutId);
    }
  }
}