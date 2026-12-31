/**
 * @file thermal-printer-settings-card.tsx
 * Panel pengaturan printer thermal ESC/POS per perangkat di halaman `/dashboard/settings`.
 *
 * Seluruh preferensi disimpan di `localStorage` perangkat ini melalui
 * `src/lib/thermal/printer-settings.ts` agar pengaturan satu kasir tidak memengaruhi
 * perangkat kasir lain. Komponen ini dirender di dalam `<form>` pengaturan usaha sehingga
 * setiap `<button>` wajib memakai `type="button"` agar tidak ikut mengirim form utama.
 */
"use client";

import {
  CheckCircle2,
  Loader2,
  Printer,
  RotateCcw,
} from "lucide-react";
import { useRef, useState, useSyncExternalStore, type ChangeEvent } from "react";
import { toast } from "sonner";
import { isSafeTenantLogoUrl } from "@/components/pos/pos-types";
import { useIsClient } from "@/components/pos/use-pos-viewport";
import type { ReceiptWidth } from "@/db/schema.mysql";
import {
  buildThermalTestPageEscPos,
  THERMAL_MAX_LOGO_HEIGHT_PX,
  THERMAL_MAX_LOGO_WIDTH_PX,
} from "@/lib/thermal/escpos";
import {
  DEFAULT_THERMAL_BAUD_RATE,
  DEFAULT_THERMAL_FEED_LINES,
  DEFAULT_THERMAL_PRINTER_SETTINGS,
  getServerThermalPrinterSettings,
  getThermalPrinterSettings,
  resetThermalPrinterSettings,
  subscribeThermalPrinterSettings,
  THERMAL_AUTO_CUT_MODES,
  THERMAL_BAUD_RATES,
  updateThermalPrinterSettings,
  type ThermalAutoCutMode,
  type ThermalBaudRate,
  type ThermalPrinterSettings,
} from "@/lib/thermal/printer-settings";
import {
  connectThermalPrinter,
  disconnectThermalPrinter,
  ensureThermalPrinterBaudRate,
  getThermalPrinterStatus,
  rasterizeImageUrlToMonochromeBitmap,
  subscribeThermalPrinter,
  ThermalPrinterCancelledError,
  writeEscPosChunked,
  type ThermalPrinterStatus,
} from "@/lib/thermal/web-serial-printer";

/** Properti komponen {@link ThermalPrinterSettingsCard}. */
export interface ThermalPrinterSettingsCardProps {
  /** Lebar kertas thermal usaha saat ini (`58` atau `80` mm). */
  receiptWidth: ReceiptWidth;
  /** Nama usaha yang tampil pada struk tes cetak. */
  tenantName: string;
  /** URL logo usaha yang aman bila tersedia untuk ikut diuji cetak. */
  logoUrl: string | null;
}

const FALLBACK_TEST_TENANT_NAME = "bagitaPOS";
const THERMAL_FEED_LINE_OPTIONS = [0, 1, 2, 3, 4, 5, 6, 8] as const;

const BAUD_RATE_OPTION_LABELS: Record<ThermalBaudRate, string> = {
  9600: "9600 bps (Bluetooth 58 mm)",
  19200: "19200 bps",
  38400: "38400 bps",
  115200: "115200 bps (USB / 80 mm)",
};

const AUTO_CUT_OPTION_LABELS: Record<ThermalAutoCutMode, string> = {
  auto: "Otomatis (aktif di 80 mm)",
  on: "Selalu aktif",
  off: "Nonaktif",
};

const SSR_THERMAL_STATUS: ThermalPrinterStatus = {
  supported: false,
  connected: false,
  portLabel: null,
  baudRate: DEFAULT_THERMAL_BAUD_RATE,
};

const VALID_BAUD_RATE_SET = new Set<number>(THERMAL_BAUD_RATES);
const VALID_AUTO_CUT_SET = new Set<string>(THERMAL_AUTO_CUT_MODES);

/**
 * Snapshot stabil status printer thermal saat render server (SSR) agar aman untuk `useSyncExternalStore`.
 */
function getServerThermalPrinterStatus(): ThermalPrinterStatus {
  return SSR_THERMAL_STATUS;
}

/**
 * Mengecek apakah preferensi saat ini sudah sama dengan nilai bawaan perangkat.
 */
function isDefaultThermalSettings(settings: ThermalPrinterSettings): boolean {
  return (
    settings.baudRate === DEFAULT_THERMAL_PRINTER_SETTINGS.baudRate &&
    settings.autoCut === DEFAULT_THERMAL_PRINTER_SETTINGS.autoCut &&
    settings.printLogo === DEFAULT_THERMAL_PRINTER_SETTINGS.printLogo &&
    settings.feedLines === DEFAULT_THERMAL_PRINTER_SETTINGS.feedLines
  );
}

/**
 * Panel lipat (`<details>`) untuk mengatur koneksi Web Serial ESC/POS, baud rate,
 * auto-cutter, feed akhir, pencetakan logo, dan tes cetak pada perangkat saat ini.
 *
 * @param props Lebar kertas aktif, nama usaha, dan URL logo pratinjau.
 * @returns Elemen `<details>` pengaturan printer thermal perangkat.
 */
export function ThermalPrinterSettingsCard({
  receiptWidth,
  tenantName,
  logoUrl,
}: ThermalPrinterSettingsCardProps) {
  const isClient = useIsClient();
  const thermalStatus = useSyncExternalStore(
    subscribeThermalPrinter,
    getThermalPrinterStatus,
    getServerThermalPrinterStatus,
  );
  const thermalSettings = useSyncExternalStore(
    subscribeThermalPrinterSettings,
    getThermalPrinterSettings,
    getServerThermalPrinterSettings,
  );

  const [isConnecting, setIsConnecting] = useState(false);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [isTestPrinting, setIsTestPrinting] = useState(false);
  const [isUpdatingBaud, setIsUpdatingBaud] = useState(false);
  const isBusyRef = useRef(false);

  const isBusy =
    isConnecting || isDisconnecting || isTestPrinting || isUpdatingBaud;
  const isAlreadyDefault = isDefaultThermalSettings(thermalSettings);

  /**
   * Menghubungkan port serial printer thermal memakai baud rate preferensi perangkat ini.
   */
  async function handleConnect() {
    if (isBusyRef.current) {
      return;
    }

    isBusyRef.current = true;
    setIsConnecting(true);
    try {
      await connectThermalPrinter(thermalSettings.baudRate);
      toast.success("Printer thermal terhubung.");
    } catch (error) {
      if (!(error instanceof ThermalPrinterCancelledError)) {
        toast.error(
          error instanceof Error
            ? error.message
            : "Gagal menghubungkan printer thermal.",
        );
      }
    } finally {
      isBusyRef.current = false;
      setIsConnecting(false);
    }
  }

  /**
   * Memutuskan koneksi port serial printer thermal yang sedang aktif.
   */
  async function handleDisconnect() {
    if (isBusyRef.current) {
      return;
    }

    isBusyRef.current = true;
    setIsDisconnecting(true);
    try {
      await disconnectThermalPrinter();
      toast.success("Koneksi printer thermal diputuskan.");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Gagal memutuskan printer thermal.",
      );
    } finally {
      isBusyRef.current = false;
      setIsDisconnecting(false);
    }
  }

  /**
   * Menyesuaikan baud rate koneksi aktif bila printer sedang terhubung.
   */
  async function reopenBaudRate(
    targetBaudRate: ThermalBaudRate,
    successMessage: string,
    fallbackErrorMessage: string,
  ) {
    isBusyRef.current = true;
    setIsUpdatingBaud(true);
    try {
      await ensureThermalPrinterBaudRate(targetBaudRate);
      toast.success(successMessage);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : fallbackErrorMessage);
    } finally {
      isBusyRef.current = false;
      setIsUpdatingBaud(false);
    }
  }

  /**
   * Menyimpan perubahan baud rate perangkat dan membuka ulang port jika sedang terhubung.
   */
  async function handleBaudRateChange(event: ChangeEvent<HTMLSelectElement>) {
    const parsed = Number(event.target.value);
    if (!Number.isInteger(parsed) || !VALID_BAUD_RATE_SET.has(parsed)) {
      return;
    }

    const nextBaudRate = parsed as ThermalBaudRate;
    updateThermalPrinterSettings({ baudRate: nextBaudRate });

    if (
      !thermalStatus.connected ||
      thermalStatus.baudRate === nextBaudRate ||
      isBusyRef.current
    ) {
      return;
    }

    await reopenBaudRate(
      nextBaudRate,
      `Koneksi dibuka ulang pada ${nextBaudRate} bps.`,
      "Gagal mengubah baud rate koneksi printer.",
    );
  }

  /**
   * Menyimpan perubahan mode auto-cutter ESC/POS.
   */
  function handleAutoCutChange(event: ChangeEvent<HTMLSelectElement>) {
    const nextAutoCut = event.target.value;
    if (!VALID_AUTO_CUT_SET.has(nextAutoCut)) {
      return;
    }
    updateThermalPrinterSettings({
      autoCut: nextAutoCut as ThermalAutoCutMode,
    });
  }

  /**
   * Menyimpan perubahan jumlah baris feed akhir kertas.
   */
  function handleFeedLinesChange(event: ChangeEvent<HTMLSelectElement>) {
    const rawValue = event.target.value.trim();
    if (!/^\d+$/.test(rawValue)) {
      return;
    }
    updateThermalPrinterSettings({ feedLines: Number(rawValue) });
  }

  /**
   * Mengirim halaman uji cetak ESC/POS ke printer thermal dengan preferensi perangkat saat ini.
   */
  async function handleTestPrint() {
    if (isBusyRef.current) {
      return;
    }

    isBusyRef.current = true;
    setIsTestPrinting(true);
    try {
      await ensureThermalPrinterBaudRate(thermalSettings.baudRate);

      const safeLogoUrl =
        thermalSettings.printLogo && logoUrl && isSafeTenantLogoUrl(logoUrl)
          ? logoUrl
          : null;
      const logoBitmap = safeLogoUrl
        ? await rasterizeImageUrlToMonochromeBitmap(
            safeLogoUrl,
            THERMAL_MAX_LOGO_WIDTH_PX[receiptWidth],
            THERMAL_MAX_LOGO_HEIGHT_PX,
          )
        : null;

      const bytes = buildThermalTestPageEscPos({
        tenantName: tenantName.trim() || FALLBACK_TEST_TENANT_NAME,
        receiptWidth,
        baudRate: thermalSettings.baudRate,
        autoCut: thermalSettings.autoCut,
        feedLines: thermalSettings.feedLines,
        logoBitmap,
      });

      await writeEscPosChunked(bytes);
      toast.success("Tes cetak dikirim ke printer thermal.");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Gagal mengirim tes cetak ke printer thermal.",
      );
    } finally {
      isBusyRef.current = false;
      setIsTestPrinting(false);
    }
  }

  /**
   * Mengembalikan preferensi printer perangkat ke nilai default dan menyesuaikan baud rate aktif.
   */
  async function handleResetDefaults() {
    if (isBusyRef.current) {
      return;
    }

    resetThermalPrinterSettings();

    if (
      thermalStatus.connected &&
      thermalStatus.baudRate !== DEFAULT_THERMAL_BAUD_RATE
    ) {
      await reopenBaudRate(
        DEFAULT_THERMAL_BAUD_RATE,
        "Pengaturan printer perangkat dikembalikan ke default.",
        "Pengaturan direset, tetapi gagal membuka ulang printer pada baud rate default.",
      );
      return;
    }

    toast.success("Pengaturan printer perangkat dikembalikan ke default.");
  }

  return (
    <details className="rounded-xl border border-border bg-muted/30 p-3.5">
      <summary className="min-h-11 cursor-pointer rounded-lg py-2.5 text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
        Printer Thermal Perangkat Ini (ESC/POS)
      </summary>

      <div className="mt-3 space-y-4">
        <p className="text-xs leading-relaxed text-ink-secondary">
          Tersimpan khusus di browser/perangkat ini sehingga tidak memengaruhi
          pengaturan perangkat kasir lain.
        </p>

        {isClient && !thermalStatus.supported ? (
          <div className="rounded-xl border border-border bg-card p-3.5 text-xs leading-relaxed text-ink-secondary">
            Browser ini belum mendukung cetak langsung Web Serial (ESC/POS).
            Gunakan Chrome atau Edge di komputer/laptop, atau tetap cetak lewat
            dialog browser.
          </div>
        ) : null}

        {isClient && thermalStatus.supported ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border bg-card p-3">
              <div className="flex min-w-0 items-start gap-2.5">
                {thermalStatus.connected ? (
                  <CheckCircle2
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-emerald-800"
                    strokeWidth={1.75}
                  />
                ) : (
                  <Printer
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                    strokeWidth={1.75}
                  />
                )}
                <div className="min-w-0">
                  <p
                    className={`text-sm font-semibold ${
                      thermalStatus.connected
                        ? "text-emerald-800"
                        : "text-foreground"
                    }`}
                  >
                    {thermalStatus.connected
                      ? "Printer thermal terhubung"
                      : "Belum terhubung"}
                  </p>
                  <p className="break-words text-xs text-muted-foreground tabular-nums">
                    {thermalStatus.connected
                      ? `${thermalStatus.portLabel ?? "Port Serial"} · ${thermalStatus.baudRate} bps`
                      : "Klik Hubungkan lalu pilih port COM/USB printer."}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {thermalStatus.connected ? (
                  <>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleTestPrint()}
                      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-60"
                    >
                      {isTestPrinting ? (
                        <>
                          <Loader2
                            aria-hidden="true"
                            className="size-4 shrink-0 animate-spin"
                            strokeWidth={1.75}
                          />
                          <span>Mencetak...</span>
                        </>
                      ) : (
                        <>
                          <Printer
                            aria-hidden="true"
                            className="size-4 shrink-0"
                            strokeWidth={1.75}
                          />
                          <span>Tes Cetak</span>
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDisconnect()}
                      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-border bg-card px-4 py-2 text-sm font-semibold text-ink-secondary transition hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-60"
                    >
                      {isDisconnecting ? "Memutus..." : "Putuskan"}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => void handleConnect()}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-control-border bg-card px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-60"
                  >
                    {isConnecting ? (
                      <>
                        <Loader2
                          aria-hidden="true"
                          className="size-4 shrink-0 animate-spin"
                          strokeWidth={1.75}
                        />
                        <span>Menghubungkan...</span>
                      </>
                    ) : (
                      <span>Hubungkan</span>
                    )}
                  </button>
                )}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="min-w-0 space-y-1.5">
                <label
                  htmlFor="thermal-baud-rate"
                  className="block text-xs font-medium text-ink-secondary"
                >
                  Baud Rate
                </label>
                <select
                  id="thermal-baud-rate"
                  value={thermalSettings.baudRate}
                  disabled={isBusy}
                  onChange={(event) => void handleBaudRateChange(event)}
                  className="min-h-11 w-full rounded-xl border border-control-border bg-card px-3 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
                >
                  {THERMAL_BAUD_RATES.map((rate) => (
                    <option key={rate} value={rate}>
                      {BAUD_RATE_OPTION_LABELS[rate]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="min-w-0 space-y-1.5">
                <label
                  htmlFor="thermal-auto-cut"
                  className="block text-xs font-medium text-ink-secondary"
                >
                  Auto-Cutter
                </label>
                <select
                  id="thermal-auto-cut"
                  value={thermalSettings.autoCut}
                  disabled={isBusy}
                  onChange={handleAutoCutChange}
                  className="min-h-11 w-full rounded-xl border border-control-border bg-card px-3 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
                >
                  {THERMAL_AUTO_CUT_MODES.map((mode) => (
                    <option key={mode} value={mode}>
                      {AUTO_CUT_OPTION_LABELS[mode]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="min-w-0 space-y-1.5">
                <label
                  htmlFor="thermal-feed-lines"
                  className="block text-xs font-medium text-ink-secondary"
                >
                  Feed Akhir Kertas
                </label>
                <select
                  id="thermal-feed-lines"
                  value={thermalSettings.feedLines}
                  disabled={isBusy}
                  onChange={handleFeedLinesChange}
                  className="min-h-11 w-full rounded-xl border border-control-border bg-card px-3 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
                >
                  {THERMAL_FEED_LINE_OPTIONS.map((lines) => (
                    <option key={lines} value={lines}>
                      {lines === DEFAULT_THERMAL_FEED_LINES
                        ? `${lines} baris (Default)`
                        : `${lines} baris`}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <label
              htmlFor="thermal-print-logo"
              className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-border bg-card px-3.5 py-2.5"
            >
              <input
                id="thermal-print-logo"
                type="checkbox"
                checked={thermalSettings.printLogo}
                disabled={isBusy}
                onChange={(event) =>
                  updateThermalPrinterSettings({
                    printLogo: event.target.checked,
                  })
                }
                className="mt-0.5 size-4 shrink-0 rounded border-control-border accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium text-foreground">
                  Cetak logo usaha di struk thermal
                </span>
                <span className="block text-xs text-muted-foreground">
                  Nonaktifkan di perangkat ini jika ingin cetak teks lebih cepat
                  atau hemat kertas.
                </span>
              </span>
            </label>

            <div className="flex justify-end">
              <button
                type="button"
                disabled={isAlreadyDefault || isBusy}
                onClick={() => void handleResetDefaults()}
                className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-border bg-card px-3.5 py-2 text-xs font-semibold text-ink-secondary transition hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RotateCcw
                  aria-hidden="true"
                  className="size-3.5 shrink-0"
                  strokeWidth={1.75}
                />
                <span>Reset ke Default</span>
              </button>
            </div>
          </>
        ) : null}
      </div>
    </details>
  );
}
