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

export interface ReceiptVoidInfo {
  voidReason: string | null;
  voidedByName: string | null;
  voidedAt: string | null;
}

interface PosReceiptDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sale: SerializedCheckoutSale | null;
  tenant: PosTenantInfo;
  cashierName: string;
  outletName: string | null;
  onNewTransaction?: () => void;
  mode?: "checkout" | "reprint";
  voidInfo?: ReceiptVoidInfo | null;
}

interface ReceiptPaperProps {
  sale: SerializedCheckoutSale;
  tenant: PosTenantInfo;
  cashierName: string;
  outletName: string | null;
}

function ReceiptPaper({
  sale,
  tenant,
  cashierName,
  outletName,
}: ReceiptPaperProps) {
  const [brokenLogoUrl, setBrokenLogoUrl] = useState<string | null>(null);
  const isCash = sale.paymentMethod?.type === "cash";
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
            DIBATALKAN (VOID)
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

  function handlePrint() {
    try {
      window.print();
    } catch {
      toast.error("Izinkan dialog cetak lalu coba lagi");
    }
  }

  function handleDone() {
    onOpenChange(false);
    onNewTransaction?.();
  }

  const bodyContent = sale ? (
    <div className="space-y-4">
      {sale.status === "voided" ? (
        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-rose-900">
          <Ban className="mt-0.5 size-5 shrink-0 text-rose-700" />
          <div className="min-w-0">
            <p className="text-sm font-semibold">Transaksi dibatalkan</p>
            <p className="text-xs tabular-nums">
              {sale.receiptNumber} • {formatRupiah(sale.total)}
            </p>
            {voidInfo?.voidReason ? (
              <p className="mt-1 text-xs text-rose-800">
                Alasan: {voidInfo.voidReason}
                {voidInfo.voidedByName ? ` (${voidInfo.voidedByName})` : ""}
                {voidInfo.voidedAt
                  ? ` • ${formatReceiptDateTime(voidInfo.voidedAt, tenant.timezone)}`
                  : ""}
              </p>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-emerald-900">
          <CheckCircle2 className="size-5 shrink-0 text-emerald-700" />
          <div className="min-w-0">
            <p className="text-sm font-semibold">
              {mode === "reprint" ? "Detail transaksi" : "Transaksi selesai"}
            </p>
            <p className="text-xs tabular-nums">
              {sale.receiptNumber} • {formatRupiah(sale.total)}
            </p>
          </div>
        </div>
      )}

      {sale.hasPriceDiscrepancy ? (
        <Alert>
          <AlertTriangle className="size-4" />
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
        <Printer className="size-4" />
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