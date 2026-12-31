/**
 * @file pos-receipt-dialog.tsx
 * Modal pratinjau dan cetak struk thermal POS (ukuran kertas 58 mm atau 80 mm).
 *
 * Tanggung jawab utama:
 * - Menampilkan pratinjau struk bergaya thermal (`ReceiptPaper`) baik setelah checkout baru
 *   (`mode="checkout"`) maupun saat cetak ulang riwayat transaksi (`mode="reprint"`).
 * - Menampilkan penanda khusus untuk transaksi yang dibatalkan (`voided`) beserta alasan/waktu void,
 *   serta peringatan apabila harga sempat disesuaikan oleh server (`hasPriceDiscrepancy`).
 * - Menyalin node struk ke `document.body` melalui `createPortal` (`#thermal-receipt-print`)
 *   agar aturan CSS `@media print` dapat mencetak struk secara bersih tanpa ikut mencetak UI modal.
 */
"use client";

import { AlertTriangle, Ban, CheckCircle2, Printer } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { formatRupiah } from "@/lib/money";
import {
  buildThermalReceiptEscPos,
  THERMAL_MAX_LOGO_HEIGHT_PX,
  THERMAL_MAX_LOGO_WIDTH_PX,
} from "@/lib/thermal/escpos";
import {
  getServerThermalPrinterSettings,
  getThermalPrinterSettings,
  subscribeThermalPrinterSettings,
} from "@/lib/thermal/printer-settings";
import {
  connectThermalPrinter,
  DEFAULT_THERMAL_BAUD_RATE,
  disconnectThermalPrinter,
  ensureThermalPrinterBaudRate,
  getThermalPrinterStatus,
  rasterizeImageElementToMonochromeBitmap,
  rasterizeImageUrlToMonochromeBitmap,
  subscribeThermalPrinter,
  ThermalPrinterCancelledError,
  tryReconnectThermalPrinter,
  writeEscPosChunked,
  type ThermalPrinterStatus,
} from "@/lib/thermal/web-serial-printer";
import {
  formatQuantityDisplay,
  formatReceiptDateTime,
  isSafeTenantLogoUrl,
  type PosTenantInfo,
  type SerializedCheckoutSale,
} from "./pos-types";
import { useIsClient, useIsDesktopModal } from "./use-pos-viewport";

/** Informasi tambahan pembatalan transaksi yang ditampilkan pada pratinjau cetak ulang. */
export interface ReceiptVoidInfo {
  /** Alasan pembatalan yang diisi saat melakukan void. */
  voidReason: string | null;
  /** Nama pengguna yang membatalkan transaksi. */
  voidedByName: string | null;
  /** Waktu pembatalan dalam format ISO 8601. */
  voidedAt: string | null;
}

/**
 * Properti komponen {@link PosReceiptDialog}.
 */
interface PosReceiptDialogProps {
  /** Status terbuka/tertutupnya modal pratinjau struk. */
  open: boolean;
  /** Callback saat modal dibuka atau ditutup. */
  onOpenChange: (open: boolean) => void;
  /** Data transaksi yang akan ditampilkan di struk, atau `null` jika belum ada. */
  sale: SerializedCheckoutSale | null;
  /** Info profil usaha dan konfigurasi lebar kertas thermal (`58` / `80` mm). */
  tenant: PosTenantInfo;
  /** Nama kasir yang melayani transaksi. */
  cashierName: string;
  /** Nama outlet cabang (ditampilkan jika usaha memiliki lebih dari 1 outlet). */
  outletName: string | null;
  /** Callback opsional saat kasir menekan "Transaksi baru". */
  onNewTransaction?: () => void;
  /** Mode tampilan: selesai checkout baru atau cetak ulang dari riwayat. */
  mode?: "checkout" | "reprint";
  /** Metadata pembatalan transaksi bila `sale.status === "voided"`. */
  voidInfo?: ReceiptVoidInfo | null;
}

const THERMAL_RECEIPT_PRINT_ID = "thermal-receipt-print";
const PRINT_IMAGE_READY_TIMEOUT_MS = 1500;
const SSR_THERMAL_STATUS: ThermalPrinterStatus = {
  supported: false,
  connected: false,
  portLabel: null,
  baudRate: DEFAULT_THERMAL_BAUD_RATE,
};

/**
 * Snapshot stabil saat render server (SSR) agar tidak memicu hydration mismatch.
 */
function getServerThermalPrinterStatus(): ThermalPrinterStatus {
  return SSR_THERMAL_STATUS;
}

/**
 * Mencari elemen `<img>` logo yang sudah selesai dimuat di `#thermal-receipt-print` atau
 * area pratinjau agar rasterisasi thermal bisa berjalan instan tanpa fetch ulang.
 */
function findLoadedLogoImage(
  activeLogoUrl: string,
  previewContainer: HTMLElement | null,
): HTMLImageElement | null {
  let resolvedUrl: string | null = null;
  try {
    resolvedUrl = new URL(activeLogoUrl, window.location.href).toString();
  } catch {
    resolvedUrl = null;
  }

  const containers: HTMLElement[] = [];
  const printRoot = document.getElementById(THERMAL_RECEIPT_PRINT_ID);
  if (printRoot) {
    containers.push(printRoot);
  }
  if (previewContainer) {
    containers.push(previewContainer);
  }

  for (const container of containers) {
    const images = container.querySelectorAll("img");
    for (const img of images) {
      if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
        continue;
      }
      const rawSrc = img.getAttribute("src");
      if (
        rawSrc === activeLogoUrl ||
        (resolvedUrl !== null && img.src === resolvedUrl)
      ) {
        return img;
      }
    }
  }

  return null;
}

/**
 * Menunggu satu elemen `<img>` selesai dimuat dan didekode agar ikut tercetak oleh snapshot browser.
 */
async function waitForImageReady(
  img: HTMLImageElement,
  signal: AbortSignal,
): Promise<void> {
  if (!img.complete) {
    await new Promise<void>((resolve) => {
      const handleDone = () => resolve();
      img.addEventListener("load", handleDone, { once: true, signal });
      img.addEventListener("error", handleDone, { once: true, signal });
      signal.addEventListener("abort", handleDone, { once: true });
    });
  }

  if (signal.aborted || img.naturalWidth === 0) {
    return;
  }

  if (typeof img.decode === "function") {
    await img.decode().catch(() => undefined);
  }
}

/**
 * Menunggu seluruh gambar di dalam portal cetak siap didekode dengan batas waktu aman
 * agar gambar gagal/offline tidak pernah memblokir dialog cetak.
 */
async function waitForPrintImages(container: HTMLElement): Promise<void> {
  const images = Array.from(container.querySelectorAll("img"));
  if (images.length === 0) {
    return;
  }

  const controller = new AbortController();
  let timeoutId: number | undefined;
  const timeoutPromise = new Promise<void>((resolve) => {
    timeoutId = window.setTimeout(resolve, PRINT_IMAGE_READY_TIMEOUT_MS);
  });

  try {
    await Promise.race([
      Promise.all(images.map((img) => waitForImageReady(img, controller.signal))),
      timeoutPromise,
    ]);
  } finally {
    controller.abort();
    if (timeoutId !== undefined) {
      window.clearTimeout(timeoutId);
    }
  }
}

/**
 * Properti komponen internal {@link ReceiptPaper}.
 */
interface ReceiptPaperProps {
  /** Data transaksi lengkap untuk isi struk. */
  sale: SerializedCheckoutSale;
  /** Informasi header, footer, logo, zona waktu, dan lebar kertas toko. */
  tenant: PosTenantInfo;
  /** Nama kasir yang tertera di metadata struk. */
  cashierName: string;
  /** Nama outlet opsional di bawah nama toko. */
  outletName: string | null;
  /** URL logo yang sebelumnya gagal dimuat agar tidak diminta ulang. */
  brokenLogoUrl: string | null;
  /** Callback saat elemen `<img>` logo gagal dimuat. */
  onLogoError: (url: string) => void;
}

/**
 * Merender tata letak kertas struk thermal monospaced (58 mm atau 80 mm).
 * Komponen ini dipakai di dua tempat sekaligus: di dalam area pratinjau modal dan
 * di dalam portal tersembunyi `#thermal-receipt-print` khusus saat `window.print()`.
 *
 * @param props Data transaksi, profil toko, kasir, nama outlet, dan status gagal logo.
 * @returns Elemen blok struk thermal siap pratinjau maupun cetak.
 */
function ReceiptPaper({
  sale,
  tenant,
  cashierName,
  outletName,
  brokenLogoUrl,
  onLogoError,
}: ReceiptPaperProps) {
  const isCash = sale.paymentMethod?.type === "cash";
  // Sesuaikan lebar pratinjau dengan ukuran gulungan kertas thermal printer (58mm atau 80mm).
  const widthClass =
    tenant.receiptWidth === 80 ? "w-[80mm] px-[4mm]" : "w-[58mm] px-[5mm]";
  const logoClassName =
    tenant.receiptWidth === 80
      ? "mx-auto mb-1.5 h-auto max-h-12 w-auto max-w-[52mm] object-contain grayscale print:max-h-11 print:max-w-[48mm] print:grayscale print:contrast-150"
      : "mx-auto mb-1.5 h-auto max-h-11 w-auto max-w-[36mm] object-contain grayscale print:max-h-10 print:max-w-[34mm] print:grayscale print:contrast-150";
  const activeLogoUrl =
    isSafeTenantLogoUrl(tenant.logoUrl) && brokenLogoUrl !== tenant.logoUrl
      ? tenant.logoUrl
      : null;

  return (
    <div
      className={`mx-auto max-w-full bg-white py-[5mm] font-mono text-[10px] leading-[1.4] text-black shadow-sm ring-1 ring-border print:w-full print:p-0 print:leading-[1.35] print:text-black print:shadow-none print:ring-0 ${widthClass}`}
    >
      <div className="space-y-0.5 break-words text-center print:break-inside-avoid">
        {activeLogoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={activeLogoUrl}
            alt={`Logo ${tenant.name}`}
            width={140}
            height={48}
            loading="eager"
            decoding="sync"
            onError={() => onLogoError(activeLogoUrl)}
            className={logoClassName}
          />
        ) : null}
        {tenant.receiptHeader ? (
          <p className="whitespace-pre-line break-words text-[9px] text-neutral-700 print:text-black">
            {tenant.receiptHeader}
          </p>
        ) : null}
        <p className="break-words text-[12px] font-semibold tracking-tight print:text-black">
          {tenant.name}
        </p>
        {outletName ? (
          <p className="break-words text-[9px] font-medium print:text-black">
            {outletName}
          </p>
        ) : null}
        {tenant.address ? (
          <p className="whitespace-pre-line break-words text-[9px] text-neutral-700 print:text-black">
            {tenant.address}
          </p>
        ) : null}
        {tenant.phone ? (
          <p className="break-words text-[9px] text-neutral-700 print:text-black">
            Telp: {tenant.phone}
          </p>
        ) : null}
        {sale.status === "voided" ? (
          <p className="mt-1 break-words border border-dashed border-black px-1 py-0.5 text-center text-[10px] font-bold uppercase print:border-black print:text-black">
            TRANSAKSI DIBATALKAN
          </p>
        ) : null}
      </div>

      <div className="my-2 border-t border-dashed border-neutral-400 print:border-black" />

      <div className="space-y-0.5 text-[10px] print:text-black">
        <div className="flex justify-between gap-2">
          <span className="shrink-0">No</span>
          <span className="min-w-0 break-words text-right font-medium tabular-nums">
            {sale.receiptNumber}
          </span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="shrink-0">Waktu</span>
          <span className="min-w-0 break-words text-right tabular-nums">
            {formatReceiptDateTime(sale.soldAt, tenant.timezone)}
          </span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="shrink-0">Kasir</span>
          <span className="min-w-0 truncate text-right print:overflow-visible print:whitespace-normal print:break-words">
            {cashierName}
          </span>
        </div>
      </div>

      <div className="my-2 border-t border-dashed border-neutral-400 print:border-black" />

      <div className="space-y-1.5 print:text-black">
        {sale.items.map((item, index) => (
          <div
            key={`${item.itemId ?? item.name}-${index}`}
            className="print:break-inside-avoid"
          >
            <p className="break-words font-medium">{item.name}</p>
            <div className="flex flex-wrap justify-between gap-x-2 gap-y-0.5 tabular-nums">
              <span className="min-w-0 break-words">
                {formatQuantityDisplay(item.quantity, item.unitAllowDecimal)}{" "}
                {item.unitName} x {formatRupiah(item.unitPrice)}
              </span>
              <span className="ml-auto whitespace-nowrap">
                {formatRupiah(item.subtotal)}
              </span>
            </div>
          </div>
        ))}
      </div>

      <div className="my-2 border-t border-dashed border-neutral-400 print:border-black" />

      <div className="space-y-0.5 tabular-nums print:break-inside-avoid print:text-black">
        <div className="flex justify-between gap-2 text-[11px] font-bold">
          <span>TOTAL</span>
          <span className="whitespace-nowrap">{formatRupiah(sale.total)}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="min-w-0 break-words">
            {sale.paymentMethod?.name ?? "Pembayaran"}
          </span>
          <span className="whitespace-nowrap">
            {formatRupiah(isCash ? (sale.cashReceived ?? sale.total) : sale.total)}
          </span>
        </div>
        {isCash ? (
          <div className="flex justify-between gap-2">
            <span>Kembali</span>
            <span className="whitespace-nowrap">
              {formatRupiah(sale.changeAmount ?? 0)}
            </span>
          </div>
        ) : null}
        {sale.referenceNumber ? (
          <div className="flex justify-between gap-2">
            <span className="shrink-0">Ref</span>
            <span className="min-w-0 truncate text-right print:overflow-visible print:whitespace-normal print:break-words">
              {sale.referenceNumber}
            </span>
          </div>
        ) : null}
      </div>

      <div className="my-2 border-t border-dashed border-neutral-400 print:border-black" />

      <p className="whitespace-pre-line break-words text-center text-[9px] text-neutral-700 print:text-black">
        {tenant.receiptFooter?.trim() ? tenant.receiptFooter : "Terima kasih"}
      </p>
    </div>
  );
}

/**
 * Modal responsif pratinjau dan pencetakan struk thermal (`Dialog` desktop / `Sheet` mobile).
 *
 * @param props Data transaksi, profil tenant, mode pratinjau, dan handler selesai.
 * @returns Elemen dialog/sheet pratinjau struk beserta portal cetak `#thermal-receipt-print`.
 */
export function PosReceiptDialog({
  open,
  onOpenChange,
  sale,
  tenant,
  cashierName,
  outletName,
  onNewTransaction,
  mode = "checkout",
  voidInfo = null,
}: PosReceiptDialogProps) {
  const isDesktop = useIsDesktopModal();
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
  const [brokenLogoUrl, setBrokenLogoUrl] = useState<string | null>(null);
  const [isPreparingPrint, setIsPreparingPrint] = useState(false);
  const [isThermalConnecting, setIsThermalConnecting] = useState(false);
  const [isThermalDisconnecting, setIsThermalDisconnecting] = useState(false);
  const [isThermalPrinting, setIsThermalPrinting] = useState(false);
  const isPrintingRef = useRef(false);
  const isThermalActionRef = useRef(false);
  const hasAttemptedReconnectRef = useRef(false);
  const previewContainerRef = useRef<HTMLDivElement | null>(null);

  const isBusy =
    isPreparingPrint ||
    isThermalPrinting ||
    isThermalConnecting ||
    isThermalDisconnecting;
  const isThermalReady =
    isClient && thermalStatus.supported && thermalStatus.connected;

  useEffect(() => {
    if (!open) {
      hasAttemptedReconnectRef.current = false;
      return;
    }
    if (
      !isClient ||
      !sale ||
      !thermalStatus.supported ||
      thermalStatus.connected ||
      hasAttemptedReconnectRef.current
    ) {
      return;
    }
    hasAttemptedReconnectRef.current = true;
    void tryReconnectThermalPrinter(thermalSettings.baudRate);
  }, [
    isClient,
    open,
    sale,
    thermalStatus.supported,
    thermalStatus.connected,
    thermalSettings.baudRate,
  ]);

  /**
   * Meminta izin port serial printer thermal dan menghubungkannya untuk sesi kasir ini.
   */
  async function handleConnectThermal() {
    if (isThermalActionRef.current || isPrintingRef.current) {
      return;
    }

    isThermalActionRef.current = true;
    setIsThermalConnecting(true);

    try {
      await connectThermalPrinter(thermalSettings.baudRate);
      toast.success("Printer thermal terhubung");
    } catch (error) {
      if (!(error instanceof ThermalPrinterCancelledError)) {
        toast.error(
          error instanceof Error
            ? error.message
            : "Gagal menghubungkan printer thermal.",
        );
      }
    } finally {
      isThermalActionRef.current = false;
      setIsThermalConnecting(false);
    }
  }

  /**
   * Memutuskan koneksi port printer thermal aktif dan menahan auto-reconnect pada sesi modal ini.
   */
  async function handleDisconnectThermal() {
    if (isThermalActionRef.current || isPrintingRef.current) {
      return;
    }

    // Cegah efek auto-reconnect langsung membuka kembali port yang baru diputuskan.
    hasAttemptedReconnectRef.current = true;
    isThermalActionRef.current = true;
    setIsThermalDisconnecting(true);

    try {
      await disconnectThermalPrinter();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Gagal memutuskan printer thermal.",
      );
    } finally {
      isThermalActionRef.current = false;
      setIsThermalDisconnecting(false);
    }
  }

  /**
   * Merasterisasi logo (bila tersedia), menyusun perintah ESC/POS, lalu mengirimkannya via Web Serial.
   */
  async function handleThermalPrint() {
    if (!sale || isPrintingRef.current || isThermalActionRef.current) {
      return;
    }

    isPrintingRef.current = true;
    setIsThermalPrinting(true);

    try {
      await ensureThermalPrinterBaudRate(thermalSettings.baudRate);

      const activeLogoUrl =
        isSafeTenantLogoUrl(tenant.logoUrl) && brokenLogoUrl !== tenant.logoUrl
          ? tenant.logoUrl
          : null;
      let logoBitmap = null;

      if (thermalSettings.printLogo && activeLogoUrl) {
        const maxLogoWidthPx = THERMAL_MAX_LOGO_WIDTH_PX[tenant.receiptWidth];
        const loadedLogoImage = findLoadedLogoImage(
          activeLogoUrl,
          previewContainerRef.current,
        );
        logoBitmap = loadedLogoImage
          ? rasterizeImageElementToMonochromeBitmap(
              loadedLogoImage,
              maxLogoWidthPx,
              THERMAL_MAX_LOGO_HEIGHT_PX,
            )
          : null;
        if (!logoBitmap) {
          logoBitmap = await rasterizeImageUrlToMonochromeBitmap(
            activeLogoUrl,
            maxLogoWidthPx,
            THERMAL_MAX_LOGO_HEIGHT_PX,
          );
        }
      }

      const bytes = buildThermalReceiptEscPos({
        sale,
        tenant,
        cashierName,
        outletName,
        logoBitmap,
        options: {
          autoCut: thermalSettings.autoCut,
          feedLines: thermalSettings.feedLines,
        },
      });
      await writeEscPosChunked(bytes);
      toast.success("Struk dikirim ke printer thermal");
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Gagal mencetak ke printer thermal.",
      );
    } finally {
      isPrintingRef.current = false;
      setIsThermalPrinting(false);
    }
  }

  /**
   * Menunggu logo di portal cetak selesai dimuat & didekode lalu memanggil dialog cetak browser.
   */
  async function handlePrint() {
    if (isPrintingRef.current || isThermalActionRef.current) {
      return;
    }

    isPrintingRef.current = true;
    setIsPreparingPrint(true);

    try {
      const printRoot = document.getElementById(THERMAL_RECEIPT_PRINT_ID);
      if (!printRoot) {
        return;
      }

      await waitForPrintImages(printRoot);
      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => resolve());
      });

      if (!document.getElementById(THERMAL_RECEIPT_PRINT_ID)) {
        return;
      }

      window.print();
    } catch {
      toast.error("Izinkan dialog cetak lalu coba lagi");
    } finally {
      isPrintingRef.current = false;
      setIsPreparingPrint(false);
    }
  }

  /**
   * Menutup modal struk dan memanggil callback `onNewTransaction` (biasanya mengembalikan fokus ke input cari).
   */
  function handleDone() {
    onOpenChange(false);
    onNewTransaction?.();
  }

  const bodyContent = sale ? (
    <div className="space-y-4">
      {sale.status === "voided" ? (
        <Alert variant="destructive">
          <Ban aria-hidden="true" className="size-4" strokeWidth={1.75} />
          <AlertTitle className="font-semibold">Transaksi dibatalkan</AlertTitle>
          <AlertDescription className="min-w-0 text-xs tabular-nums">
            <span className="block">
              {sale.receiptNumber} • {formatRupiah(sale.total)}
            </span>
            {voidInfo?.voidReason ? (
              <span className="mt-1 block">
                Alasan: {voidInfo.voidReason}
                {voidInfo.voidedByName ? ` (${voidInfo.voidedByName})` : ""}
                {voidInfo.voidedAt
                  ? ` • ${formatReceiptDateTime(voidInfo.voidedAt, tenant.timezone)}`
                  : ""}
              </span>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : (
        <Alert variant="success">
          <CheckCircle2
            aria-hidden="true"
            className="size-4"
            strokeWidth={1.75}
          />
          <AlertTitle className="font-semibold">
            {mode === "reprint" ? "Detail transaksi" : "Transaksi selesai"}
          </AlertTitle>
          <AlertDescription className="min-w-0 text-xs tabular-nums">
            {sale.receiptNumber} • {formatRupiah(sale.total)}
          </AlertDescription>
        </Alert>
      )}

      {sale.hasPriceDiscrepancy ? (
        <Alert>
          <AlertTriangle className="size-4" strokeWidth={1.75} />
          <AlertTitle>Harga disesuaikan</AlertTitle>
          <AlertDescription>
            Harga produk di server berbeda dari tampilan awal, total struk memakai
            harga terbaru.
          </AlertDescription>
        </Alert>
      ) : null}

      <div
        ref={previewContainerRef}
        className="max-h-[52vh] overflow-y-auto rounded-xl border border-border bg-muted/40 p-4"
      >
        <ReceiptPaper
          sale={sale}
          tenant={tenant}
          cashierName={cashierName}
          outletName={outletName}
          brokenLogoUrl={brokenLogoUrl}
          onLogoError={setBrokenLogoUrl}
        />
      </div>

      {isClient && thermalStatus.supported ? (
        <div className="flex min-w-0 items-center justify-between gap-3 rounded-md border border-border bg-muted/30 px-3 py-2.5">
          {thermalStatus.connected ? (
            <>
              <div className="flex min-w-0 items-start gap-2.5">
                <CheckCircle2
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-emerald-800"
                  strokeWidth={1.75}
                />
                <div className="min-w-0">
                  <p className="text-xs font-medium text-foreground">
                    Printer thermal terhubung
                  </p>
                  <p className="truncate text-[11px] text-muted-foreground tabular-nums">
                    {thermalStatus.portLabel
                      ? `Port: ${thermalStatus.portLabel} · ${thermalStatus.baudRate} bps`
                      : `${thermalStatus.baudRate} bps`}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleDisconnectThermal}
                disabled={isBusy}
                className="min-h-11 shrink-0 sm:min-h-9"
              >
                {isThermalDisconnecting ? "Memutus..." : "Putuskan"}
              </Button>
            </>
          ) : (
            <>
              <div className="flex min-w-0 items-start gap-2.5">
                <Printer
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  strokeWidth={1.75}
                />
                <div className="min-w-0">
                  <p className="text-xs font-medium text-foreground">
                    Cetak langsung thermal (ESC/POS)
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Pilih port COM/USB printer (mis. COM8 untuk Bluetooth).
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleConnectThermal}
                disabled={isBusy}
                className="min-h-11 shrink-0 sm:min-h-9"
              >
                {isThermalConnecting ? "Menghubungkan..." : "Hubungkan"}
              </Button>
            </>
          )}
        </div>
      ) : null}
    </div>
  ) : null;

  const footerActions = isThermalReady ? (
    <>
      <Button
        type="button"
        size="sm"
        onClick={handleThermalPrint}
        disabled={isBusy}
        className="min-h-11 flex-1 sm:min-h-9"
      >
        <Printer className="size-4" strokeWidth={1.75} />
        <span>{isThermalPrinting ? "Mencetak..." : "Cetak thermal"}</span>
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={handlePrint}
        disabled={isBusy}
        className="min-h-11 sm:min-h-9"
      >
        Browser
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={handleDone}
        className="min-h-11 sm:min-h-9"
      >
        {mode === "reprint" ? "Tutup" : "Transaksi baru"}
      </Button>
    </>
  ) : (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={handlePrint}
        disabled={isBusy}
        className="min-h-11 flex-1 sm:flex-none"
      >
        <Printer className="size-4" strokeWidth={1.75} />
        <span>Cetak struk</span>
      </Button>
      <Button
        type="button"
        onClick={handleDone}
        className="min-h-11 flex-1 sm:flex-none"
      >
        {mode === "reprint" ? "Tutup" : "Transaksi baru"}
      </Button>
    </>
  );

  // Render salinan struk langsung ke `document.body` agar CSS print hanya mencetak `#thermal-receipt-print`
  // tanpa terpotong oleh `overflow` atau posisi `fixed` milik modal. Guard `isClient` mencegah error SSR.
  // Jangan gunakan `display: none` agar Chrome tetap memuat dan mendekode `<img>` logo sebelum `window.print()`.
  const printPortal =
    isClient && open && sale
      ? createPortal(
          <div
            id={THERMAL_RECEIPT_PRINT_ID}
            data-receipt-width={String(tenant.receiptWidth)}
            aria-hidden="true"
            tabIndex={-1}
            className="pointer-events-none fixed left-0 top-0 -z-50 h-px w-px overflow-hidden opacity-0"
          >
            <ReceiptPaper
              sale={sale}
              tenant={tenant}
              cashierName={cashierName}
              outletName={outletName}
              brokenLogoUrl={brokenLogoUrl}
              onLogoError={setBrokenLogoUrl}
            />
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      {isDesktop ? (
        <Dialog open={open} onOpenChange={onOpenChange}>
          <DialogContent className="max-h-[92vh] overflow-y-auto p-6 sm:max-w-[440px]">
            <DialogHeader>
              <DialogTitle>
                {mode === "reprint" ? "Cetak ulang struk" : "Pratinjau struk"}
              </DialogTitle>
              <DialogDescription>
                Lebar kertas thermal {tenant.receiptWidth} mm.
              </DialogDescription>
            </DialogHeader>
            {bodyContent}
            <DialogFooter className="-mx-6 -mb-6 mt-2 px-6 sm:flex-wrap sm:justify-between">
              {footerActions}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : (
        <Sheet open={open} onOpenChange={onOpenChange}>
          <SheetContent
            side="bottom"
            className="flex h-[90vh] flex-col rounded-t-2xl p-5"
          >
            <SheetHeader className="p-0 pb-2">
              <SheetTitle>
                {mode === "reprint" ? "Cetak ulang struk" : "Pratinjau struk"}
              </SheetTitle>
              <SheetDescription>
                Lebar kertas thermal {tenant.receiptWidth} mm.
              </SheetDescription>
            </SheetHeader>
            <div className="min-h-0 flex-1 overflow-y-auto">{bodyContent}</div>
            <SheetFooter className="mt-3 flex-row flex-wrap gap-2 p-0 pt-2">
              {footerActions}
            </SheetFooter>
          </SheetContent>
        </Sheet>
      )}
      {printPortal}
    </>
  );
}