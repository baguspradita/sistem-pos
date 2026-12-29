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
import { useState } from "react";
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
}

/**
 * Merender tata letak kertas struk thermal monospaced (58 mm atau 80 mm).
 * Komponen ini dipakai di dua tempat sekaligus: di dalam area pratinjau modal dan
 * di dalam portal tersembunyi `#thermal-receipt-print` khusus saat `window.print()`.
 *
 * @param props Data transaksi, profil toko, kasir, dan nama outlet.
 * @returns Elemen blok struk thermal siap pratinjau maupun cetak.
 */
function ReceiptPaper({
  sale,
  tenant,
  cashierName,
  outletName,
}: ReceiptPaperProps) {
  const [brokenLogoUrl, setBrokenLogoUrl] = useState<string | null>(null);
  const isCash = sale.paymentMethod?.type === "cash";
  // Sesuaikan lebar pratinjau dengan ukuran gulungan kertas thermal printer (58mm atau 80mm).
  const widthClass =
    tenant.receiptWidth === 80 ? "w-[80mm] px-[4mm]" : "w-[58mm] px-[5mm]";
  const activeLogoUrl =
    isSafeTenantLogoUrl(tenant.logoUrl) && brokenLogoUrl !== tenant.logoUrl
      ? tenant.logoUrl
      : null;

  return (
    <div
      className={`mx-auto max-w-full bg-white py-[5mm] font-mono text-[10px] leading-[1.4] text-black shadow-sm ring-1 ring-border print:w-full print:p-0 print:shadow-none print:ring-0 ${widthClass}`}
    >
      <div className="space-y-0.5 text-center">
        {activeLogoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={activeLogoUrl}
            alt={`Logo ${tenant.name}`}
            width={140}
            height={48}
            decoding="async"
            onError={() => setBrokenLogoUrl(activeLogoUrl)}
            className="mx-auto mb-1.5 max-h-12 max-w-[140px] object-contain grayscale"
          />
        ) : null}
        {tenant.receiptHeader ? (
          <p className="whitespace-pre-line text-[9px] text-neutral-700">
            {tenant.receiptHeader}
          </p>
        ) : null}
        <p className="text-[12px] font-semibold tracking-tight">{tenant.name}</p>
        {outletName ? (
          <p className="text-[9px] font-medium">{outletName}</p>
        ) : null}
        {tenant.address ? (
          <p className="whitespace-pre-line text-[9px] text-neutral-700">
            {tenant.address}
          </p>
        ) : null}
        {tenant.phone ? (
          <p className="text-[9px] text-neutral-700">Telp: {tenant.phone}</p>
        ) : null}
        {sale.status === "voided" ? (
          <p className="mt-1 border border-dashed border-black px-1 py-0.5 text-center text-[10px] font-bold uppercase">
            TRANSAKSI DIBATALKAN
          </p>
        ) : null}
      </div>

      <div className="my-2 border-t border-dashed border-neutral-400" />

      <div className="space-y-0.5 text-[10px]">
        <div className="flex justify-between gap-2">
          <span>No</span>
          <span className="font-medium tabular-nums">{sale.receiptNumber}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span>Waktu</span>
          <span className="tabular-nums">
            {formatReceiptDateTime(sale.soldAt, tenant.timezone)}
          </span>
        </div>
        <div className="flex justify-between gap-2">
          <span>Kasir</span>
          <span className="truncate">{cashierName}</span>
        </div>
      </div>

      <div className="my-2 border-t border-dashed border-neutral-400" />

      <div className="space-y-1.5">
        {sale.items.map((item, index) => (
          <div key={`${item.itemId ?? item.name}-${index}`}>
            <p className="font-medium">{item.name}</p>
            <div className="flex justify-between gap-2 tabular-nums">
              <span>
                {formatQuantityDisplay(item.quantity, item.unitAllowDecimal)}{" "}
                {item.unitName} x {formatRupiah(item.unitPrice)}
              </span>
              <span>{formatRupiah(item.subtotal)}</span>
            </div>
          </div>
        ))}
      </div>

      <div className="my-2 border-t border-dashed border-neutral-400" />

      <div className="space-y-0.5 tabular-nums">
        <div className="flex justify-between text-[11px] font-bold">
          <span>TOTAL</span>
          <span>{formatRupiah(sale.total)}</span>
        </div>
        <div className="flex justify-between">
          <span>{sale.paymentMethod?.name ?? "Pembayaran"}</span>
          <span>
            {formatRupiah(isCash ? (sale.cashReceived ?? sale.total) : sale.total)}
          </span>
        </div>
        {isCash ? (
          <div className="flex justify-between">
            <span>Kembali</span>
            <span>{formatRupiah(sale.changeAmount ?? 0)}</span>
          </div>
        ) : null}
        {sale.referenceNumber ? (
          <div className="flex justify-between gap-2">
            <span>Ref</span>
            <span className="truncate">{sale.referenceNumber}</span>
          </div>
        ) : null}
      </div>

      <div className="my-2 border-t border-dashed border-neutral-400" />

      <p className="whitespace-pre-line text-center text-[9px] text-neutral-700">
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

  /**
   * Memanggil dialog cetak bawaan browser (`window.print()`) dengan penanganan error jika diblokir.
   */
  function handlePrint() {
    try {
      window.print();
    } catch {
      toast.error("Izinkan dialog cetak lalu coba lagi");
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

      <div className="max-h-[52vh] overflow-y-auto rounded-xl border border-border bg-muted/40 p-4">
        <ReceiptPaper
          sale={sale}
          tenant={tenant}
          cashierName={cashierName}
          outletName={outletName}
        />
      </div>
    </div>
  ) : null;

  const actions = (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={handlePrint}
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
  const printPortal =
    isClient && open && sale
      ? createPortal(
          <div
            id="thermal-receipt-print"
            data-receipt-width={String(tenant.receiptWidth)}
            aria-hidden="true"
            className="hidden"
          >
            <ReceiptPaper
              sale={sale}
              tenant={tenant}
              cashierName={cashierName}
              outletName={outletName}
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
            <DialogFooter className="-mx-6 -mb-6 mt-2 px-6 sm:justify-between">
              {actions}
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
            <SheetFooter className="mt-3 flex-row gap-2 p-0 pt-2">
              {actions}
            </SheetFooter>
          </SheetContent>
        </Sheet>
      )}
      {printPortal}
    </>
  );
}