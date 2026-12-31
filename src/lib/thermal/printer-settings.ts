/**
 * @file printer-settings.ts
 * Penyimpanan preferensi printer thermal per perangkat berbasis `localStorage`.
 *
 * Modul ini sengaja aman untuk SSR (`typeof window === "undefined"`) dan menjaga
 * stabilitas referensi snapshot agar dapat dipakai langsung oleh `useSyncExternalStore`.
 */

/** Kunci `localStorage` untuk preferensi printer thermal perangkat ini. */
export const THERMAL_PRINTER_SETTINGS_STORAGE_KEY =
  "bagitapos.thermal_printer_settings.v1";

/** Pilihan baud rate standar printer thermal serial/Bluetooth SPP. */
export const THERMAL_BAUD_RATES = [9600, 19200, 38400, 115200] as const;
/** Tipe baud rate yang didukung oleh pengaturan printer thermal. */
export type ThermalBaudRate = (typeof THERMAL_BAUD_RATES)[number];
/** Baud rate bawaan untuk printer thermal Bluetooth SPP (mis. VSC TM-58V / RPP02N). */
export const DEFAULT_THERMAL_BAUD_RATE: ThermalBaudRate = 9600;

/** Pilihan mode pemotong kertas otomatis ESC/POS. */
export const THERMAL_AUTO_CUT_MODES = ["auto", "on", "off"] as const;
/** Mode pemotong kertas otomatis (`"auto"` mengikuti lebar kertas 80 mm). */
export type ThermalAutoCutMode = (typeof THERMAL_AUTO_CUT_MODES)[number];

/** Batas minimum baris umpan kertas akhir sebelum potong atau sobek. */
export const MIN_THERMAL_FEED_LINES = 0;
/** Batas maksimum baris umpan kertas akhir sebelum potong atau sobek. */
export const MAX_THERMAL_FEED_LINES = 10;
/** Jumlah baris umpan kertas akhir bawaan. */
export const DEFAULT_THERMAL_FEED_LINES = 4;

/** Preferensi cetak thermal yang disimpan khusus pada browser/perangkat saat ini. */
export interface ThermalPrinterSettings {
  /** Baud rate koneksi Web Serial. */
  baudRate: ThermalBaudRate;
  /** Mode auto-cutter ESC/POS. */
  autoCut: ThermalAutoCutMode;
  /** Aktifkan pencetakan logo raster jika toko memiliki logo. */
  printLogo: boolean;
  /** Jumlah baris feed akhir (`0..10`). */
  feedLines: number;
}

/** Nilai bawaan preferensi printer thermal per perangkat (immutable untuk snapshot SSR). */
export const DEFAULT_THERMAL_PRINTER_SETTINGS: ThermalPrinterSettings =
  Object.freeze({
    baudRate: DEFAULT_THERMAL_BAUD_RATE,
    autoCut: "auto",
    printLogo: true,
    feedLines: DEFAULT_THERMAL_FEED_LINES,
  });

const VALID_BAUD_RATE_SET = new Set<number>(THERMAL_BAUD_RATES);
const VALID_AUTO_CUT_SET = new Set<string>(THERMAL_AUTO_CUT_MODES);

let cachedSettings: ThermalPrinterSettings = DEFAULT_THERMAL_PRINTER_SETTINGS;
const settingsListeners = new Set<() => void>();
let storageEventHandler: ((event: StorageEvent) => void) | null = null;

/**
 * Mengecek kesamaan nilai seluruh field preferensi printer thermal.
 */
function areSettingsEqual(
  first: ThermalPrinterSettings,
  second: ThermalPrinterSettings,
): boolean {
  return (
    first.baudRate === second.baudRate &&
    first.autoCut === second.autoCut &&
    first.printLogo === second.printLogo &&
    first.feedLines === second.feedLines
  );
}

/**
 * Membuat salinan objek default agar caller `parseThermalPrinterSettings` menerima objek baru.
 */
function cloneDefaultSettings(): ThermalPrinterSettings {
  return {
    baudRate: DEFAULT_THERMAL_PRINTER_SETTINGS.baudRate,
    autoCut: DEFAULT_THERMAL_PRINTER_SETTINGS.autoCut,
    printLogo: DEFAULT_THERMAL_PRINTER_SETTINGS.printLogo,
    feedLines: DEFAULT_THERMAL_PRINTER_SETTINGS.feedLines,
  };
}

/**
 * Memperbarui snapshot cache hanya jika nilainya berubah agar referensi tetap stabil
 * untuk `useSyncExternalStore`.
 */
function commitCachedSettings(
  next: ThermalPrinterSettings,
): ThermalPrinterSettings {
  if (areSettingsEqual(cachedSettings, next)) {
    return cachedSettings;
  }
  cachedSettings = areSettingsEqual(next, DEFAULT_THERMAL_PRINTER_SETTINGS)
    ? DEFAULT_THERMAL_PRINTER_SETTINGS
    : Object.freeze({ ...next });
  return cachedSettings;
}

/**
 * Memberi tahu seluruh subscriber bahwa preferensi printer perangkat berubah.
 */
function notifySettingsListeners(): void {
  for (const listener of settingsListeners) {
    listener();
  }
}

/**
 * Memvalidasi dan menormalkan nilai mentah (objek, string JSON, atau `null`/`undefined`)
 * menjadi {@link ThermalPrinterSettings}. Setiap field tidak valid dikembalikan ke default.
 *
 * @param raw Data mentah hasil baca `localStorage` atau input parsial.
 * @returns Objek preferensi printer thermal yang selalu valid.
 */
export function parseThermalPrinterSettings(
  raw: unknown,
): ThermalPrinterSettings {
  let candidate: unknown = raw;

  if (typeof raw === "string") {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return cloneDefaultSettings();
    }
  }

  if (
    candidate === null ||
    typeof candidate !== "object" ||
    Array.isArray(candidate)
  ) {
    return cloneDefaultSettings();
  }

  const record = candidate as Record<string, unknown>;

  const baudRate =
    typeof record.baudRate === "number" &&
    VALID_BAUD_RATE_SET.has(record.baudRate)
      ? (record.baudRate as ThermalBaudRate)
      : DEFAULT_THERMAL_PRINTER_SETTINGS.baudRate;

  const autoCut =
    typeof record.autoCut === "string" && VALID_AUTO_CUT_SET.has(record.autoCut)
      ? (record.autoCut as ThermalAutoCutMode)
      : DEFAULT_THERMAL_PRINTER_SETTINGS.autoCut;

  const printLogo =
    typeof record.printLogo === "boolean"
      ? record.printLogo
      : DEFAULT_THERMAL_PRINTER_SETTINGS.printLogo;

  const feedLines =
    typeof record.feedLines === "number" && Number.isInteger(record.feedLines)
      ? Math.min(
          MAX_THERMAL_FEED_LINES,
          Math.max(MIN_THERMAL_FEED_LINES, record.feedLines),
        )
      : DEFAULT_THERMAL_PRINTER_SETTINGS.feedLines;

  return { baudRate, autoCut, printLogo, feedLines };
}

/**
 * Mengembalikan snapshot stabil untuk rendering server (`getServerSnapshot` pada `useSyncExternalStore`).
 *
 * @returns Referensi konstan {@link DEFAULT_THERMAL_PRINTER_SETTINGS}.
 */
export function getServerThermalPrinterSettings(): ThermalPrinterSettings {
  return DEFAULT_THERMAL_PRINTER_SETTINGS;
}

/**
 * Membaca preferensi printer thermal perangkat saat ini dari `localStorage` dengan cache
 * referensi stabil agar aman dipakai sebagai `getSnapshot` pada `useSyncExternalStore`.
 *
 * @returns Preferensi printer thermal aktif untuk perangkat ini.
 */
export function getThermalPrinterSettings(): ThermalPrinterSettings {
  if (typeof window === "undefined") {
    return DEFAULT_THERMAL_PRINTER_SETTINGS;
  }

  try {
    const raw = window.localStorage.getItem(
      THERMAL_PRINTER_SETTINGS_STORAGE_KEY,
    );
    return commitCachedSettings(parseThermalPrinterSettings(raw));
  } catch {
    // Pertahankan snapshot memori terakhir bila akses localStorage diblokir browser.
    return cachedSettings;
  }
}

/**
 * Menggabungkan perubahan parsial ke preferensi printer saat ini, menyimpannya ke
 * `localStorage`, lalu memberi tahu seluruh subscriber bila nilainya berubah.
 *
 * @param patch Perubahan field preferensi yang ingin disimpan.
 * @returns Snapshot preferensi terbaru setelah sanitasi.
 */
export function updateThermalPrinterSettings(
  patch: Partial<ThermalPrinterSettings>,
): ThermalPrinterSettings {
  const current =
    typeof window === "undefined"
      ? DEFAULT_THERMAL_PRINTER_SETTINGS
      : getThermalPrinterSettings();

  const merged = {
    baudRate: patch.baudRate !== undefined ? patch.baudRate : current.baudRate,
    autoCut: patch.autoCut !== undefined ? patch.autoCut : current.autoCut,
    printLogo:
      patch.printLogo !== undefined ? patch.printLogo : current.printLogo,
    feedLines:
      patch.feedLines !== undefined ? patch.feedLines : current.feedLines,
  };
  const next = parseThermalPrinterSettings(merged);

  // Jangan memutasi state modul saat dieksekusi di server agar tidak bocor antar permintaan.
  if (typeof window === "undefined") {
    return next;
  }

  try {
    window.localStorage.setItem(
      THERMAL_PRINTER_SETTINGS_STORAGE_KEY,
      JSON.stringify(next),
    );
  } catch {
    // Tetap perbarui snapshot memori agar perubahan langsung berlaku selama sesi ini.
  }

  const previous = cachedSettings;
  const committed = commitCachedSettings(next);
  if (!areSettingsEqual(previous, committed)) {
    notifySettingsListeners();
  }
  return committed;
}

/**
 * Menghapus preferensi tersimpan dari `localStorage` dan mengembalikannya ke nilai bawaan.
 *
 * @returns Referensi {@link DEFAULT_THERMAL_PRINTER_SETTINGS}.
 */
export function resetThermalPrinterSettings(): ThermalPrinterSettings {
  if (typeof window === "undefined") {
    return DEFAULT_THERMAL_PRINTER_SETTINGS;
  }

  try {
    window.localStorage.removeItem(THERMAL_PRINTER_SETTINGS_STORAGE_KEY);
  } catch {
    // Abaikan kegagalan hapus saat localStorage tidak tersedia.
  }

  const previous = cachedSettings;
  const committed = commitCachedSettings(DEFAULT_THERMAL_PRINTER_SETTINGS);
  if (!areSettingsEqual(previous, committed)) {
    notifySettingsListeners();
  }
  return committed;
}

/**
 * Mendaftarkan listener perubahan preferensi printer thermal, termasuk sinkronisasi
 * lintas tab melalui event `window` `"storage"`.
 *
 * @param listener Callback tanpa argumen yang dipanggil ketika nilai berubah.
 * @returns Fungsi berhenti langganan (unsubscribe).
 */
export function subscribeThermalPrinterSettings(
  listener: () => void,
): () => void {
  settingsListeners.add(listener);

  if (typeof window !== "undefined" && storageEventHandler === null) {
    storageEventHandler = (event: StorageEvent) => {
      // event.key === null dikirim ketika localStorage.clear() dipanggil dari tab lain.
      if (
        event.key !== null &&
        event.key !== THERMAL_PRINTER_SETTINGS_STORAGE_KEY
      ) {
        return;
      }
      const previous = cachedSettings;
      const next = getThermalPrinterSettings();
      if (!areSettingsEqual(previous, next)) {
        notifySettingsListeners();
      }
    };
    window.addEventListener("storage", storageEventHandler);
  }

  return () => {
    settingsListeners.delete(listener);
    if (
      settingsListeners.size === 0 &&
      storageEventHandler !== null &&
      typeof window !== "undefined"
    ) {
      window.removeEventListener("storage", storageEventHandler);
      storageEventHandler = null;
    }
  };
}
