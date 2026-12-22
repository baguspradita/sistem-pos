"use client";

import { AlertCircle, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatRupiah } from "@/lib/money";
import {
  parseRupiahIntegerInput,
  type ApiErrorPayload,
  type PosCartLine,
  type PosPaymentMethod,
  type SerializedCheckoutSale,
} from "./pos-types";
import { useIsDesktopModal } from "./use-pos-viewport";

interface PosPaymentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  outletId: string;
  idempotencyKey: string;
  cartLines: PosCartLine[];
  totalAmount: number;
  paymentMethods: PosPaymentMethod[];
  onSaleCreated: (sale: SerializedCheckoutSale) => void;
}

const QUICK_CASH_AMOUNTS = [20_000, 50_000, 100_000] as const;

interface PaymentFormBodyProps {
  outletId: string;
  idempotencyKey: string;
  cartLines: PosCartLine[];
  totalAmount: number;
  paymentMethods: PosPaymentMethod[];
  onSaleCreated: (sale: SerializedCheckoutSale) => void;
}

function PaymentFormBody({
  outletId,
  idempotencyKey,
  cartLines,
  totalAmount,
  paymentMethods,
  onSaleCreated,
}: PaymentFormBodyProps) {
  const router = useRouter();
  const defaultMethod =
    paymentMethods.find((method) => method.type === "cash") ??
    paymentMethods[0] ??
    null;

  const [selectedMethodId, setSelectedMethodId] = useState<string>(
    defaultMethod?.id ?? "",
  );
  const [cashInput, setCashInput] = useState<string>("");
  const [referenceInput, setReferenceInput] = useState<string>("");
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const selectedMethod =
    paymentMethods.find((method) => method.id === selectedMethodId) ??
    defaultMethod;

  const isCash = selectedMethod?.type === "cash";
  const parsedCash = parseRupiahIntegerInput(cashInput);
  const cashDifference =
    isCash && parsedCash !== null ? parsedCash - totalAmount : null;

  const trimmedReference = referenceInput.trim();
  const isCashUnderpaid = isCash && (parsedCash === null || parsedCash < totalAmount);
  const isReferenceInvalid =
    !isCash &&
    selectedMethod !== null &&
    ((selectedMethod.requiresReference && trimmedReference.length < 4) ||
      (!selectedMethod.requiresReference &&
        trimmedReference.length > 0 &&
        trimmedReference.length < 4));

  const submitDisabled =
    isSubmitting ||
    !selectedMethod ||
    cartLines.length === 0 ||
    isCashUnderpaid ||
    isReferenceInvalid;

  function handleMethodChange(nextMethodId: string) {
    setSelectedMethodId(nextMethodId);
    setSubmitError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitDisabled || !selectedMethod) {
      return;
    }

    setIsSubmitting(true);
    setSubmitError(null);

    try {
      const paymentPayload =
        selectedMethod.type === "cash"
          ? {
              methodId: selectedMethod.id,
              cashReceived: parsedCash ?? 0,
            }
          : {
              methodId: selectedMethod.id,
              ...(trimmedReference.length > 0
                ? { referenceNumber: trimmedReference }
                : {}),
            };

      const response = await fetch("/api/sales", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          outletId,
          idempotencyKey,
          clientTotal: totalAmount,
          items: cartLines.map((line) => ({
            itemId: line.itemId,
            quantity: line.quantity,
          })),
          payment: paymentPayload,
        }),
      });

      if (response.status === 401) {
        toast.error("Sesi berakhir. Masuk kembali untuk melanjutkan.");
        router.push("/login");
        return;
      }

      const payload = (await response.json().catch(() => ({}))) as {
        sale?: SerializedCheckoutSale;
      } & ApiErrorPayload;

      if (!response.ok || !payload.sale) {
        setSubmitError(
          payload.error ?? "Pembayaran gagal disimpan. Periksa data lalu coba lagi.",
        );
        return;
      }

      if (payload.sale.hasPriceDiscrepancy) {
        toast.warning("Harga berubah, total disesuaikan oleh server");
      } else {
        toast.success("Pembayaran berhasil disimpan");
      }

      onSaleCreated(payload.sale);
    } catch {
      setSubmitError("Koneksi gagal. Tekan Simpan pembayaran untuk mencoba lagi.");
    } finally {
      setIsSubmitting(false);
    }
  }

  if (paymentMethods.length === 0) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="size-4" />
        <AlertTitle>Metode pembayaran belum tersedia</AlertTitle>
        <AlertDescription>
          Aktifkan minimal satu metode pembayaran sebelum memproses transaksi.
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="rounded-xl border border-border bg-muted/40 px-4 py-3">
        <p className="text-xs font-medium text-muted-foreground">Total tagihan</p>
        <p className="mt-0.5 text-[28px] leading-tight font-semibold tabular-nums text-foreground">
          {formatRupiah(totalAmount)}
        </p>
      </div>

      <div className="space-y-2">
        <Label>Metode pembayaran</Label>
        <Tabs value={selectedMethod?.id ?? ""} onValueChange={handleMethodChange}>
          <TabsList className="grid h-auto min-h-11 w-full grid-cols-2 gap-1.5 rounded-xl bg-muted p-1 sm:grid-cols-3">
            {paymentMethods.map((method) => (
              <TabsTrigger
                key={method.id}
                value={method.id}
                className="min-h-11 rounded-lg px-3 text-sm font-medium data-active:bg-primary data-active:text-primary-foreground data-active:hover:text-primary-foreground data-active:shadow-none"
              >
                {method.name}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      {isCash ? (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="pos-cash-received">Uang diterima</Label>
            <div className="relative">
              <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-base font-semibold text-muted-foreground">
                Rp
              </span>
              <Input
                id="pos-cash-received"
                type="text"
                inputMode="numeric"
                autoFocus
                value={cashInput}
                onChange={(event) => {
                  setCashInput(event.target.value.replace(/[^\d]/g, ""));
                  setSubmitError(null);
                }}
                placeholder="Masukkan uang diterima"
                className="h-14 min-h-14 pl-11 text-xl font-semibold tabular-nums"
              />
            </div>
            {parsedCash !== null ? (
              <p className="text-xs text-muted-foreground tabular-nums">
                Nominal: {formatRupiah(parsedCash)}
              </p>
            ) : null}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setCashInput(String(totalAmount));
                setSubmitError(null);
              }}
              className="min-h-11 font-semibold"
            >
              Uang Pas
            </Button>
            {QUICK_CASH_AMOUNTS.map((amount) => (
              <Button
                key={amount}
                type="button"
                variant="outline"
                onClick={() => {
                  setCashInput(String(amount));
                  setSubmitError(null);
                }}
                className="min-h-11 tabular-nums"
              >
                {formatRupiah(amount)}
              </Button>
            ))}
          </div>

          <div className="rounded-xl border border-border bg-card px-4 py-3">
            <p className="text-xs font-medium text-muted-foreground">
              {cashDifference !== null && cashDifference < 0
                ? "Kekurangan"
                : "Kembalian"}
            </p>
            {cashDifference === null ? (
              <p className="mt-0.5 text-lg font-medium text-muted-foreground">
                Masukkan nominal tunai
              </p>
            ) : cashDifference < 0 ? (
              <p className="mt-0.5 text-2xl font-semibold tabular-nums text-destructive">
                Kurang {formatRupiah(Math.abs(cashDifference))}
              </p>
            ) : (
              <p className="mt-0.5 text-[28px] leading-tight font-semibold tabular-nums text-emerald-700">
                {formatRupiah(cashDifference)}
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-1.5">
          <Label htmlFor="pos-reference-number">
            {selectedMethod?.requiresReference
              ? "Nomor referensi (wajib, min. 4 karakter)"
              : "Nomor referensi (opsional)"}
          </Label>
          <Input
            id="pos-reference-number"
            type="text"
            autoFocus
            value={referenceInput}
            onChange={(event) => {
              setReferenceInput(event.target.value);
              setSubmitError(null);
            }}
            maxLength={128}
            placeholder="Masukkan nomor referensi"
            className="h-12 min-h-12 text-base"
          />
          {isReferenceInvalid ? (
            <p className="text-xs font-medium text-destructive">
              Nomor referensi minimal 4 karakter
            </p>
          ) : null}
        </div>
      )}

      {submitError ? (
        <Alert variant="destructive">
          <AlertCircle className="size-4" />
          <AlertTitle>Gagal menyimpan pembayaran</AlertTitle>
          <AlertDescription>{submitError}</AlertDescription>
        </Alert>
      ) : null}

      <Button
        type="submit"
        disabled={submitDisabled}
        className="h-14 min-h-14 w-full text-base font-semibold"
      >
        {isSubmitting ? (
          <>
            <Loader2 className="size-4 animate-spin" />
            <span>Menyimpan...</span>
          </>
        ) : submitError ? (
          "Coba lagi"
        ) : (
          "Simpan pembayaran"
        )}
      </Button>
    </form>
  );
}

export function PosPaymentDialog({
  open,
  onOpenChange,
  outletId,
  idempotencyKey,
  cartLines,
  totalAmount,
  paymentMethods,
  onSaleCreated,
}: PosPaymentDialogProps) {
  const isDesktop = useIsDesktopModal();

  if (isDesktop) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-h-[90vh] overflow-y-auto p-6 sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle className="text-lg font-semibold">
              Pembayaran
            </DialogTitle>
            <DialogDescription className="sr-only">
              Pilih metode pembayaran dan masukkan nominal yang diterima.
            </DialogDescription>
          </DialogHeader>
          {open ? (
            <PaymentFormBody
              key={idempotencyKey}
              outletId={outletId}
              idempotencyKey={idempotencyKey}
              cartLines={cartLines}
              totalAmount={totalAmount}
              paymentMethods={paymentMethods}
              onSaleCreated={onSaleCreated}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="max-h-[92vh] overflow-y-auto rounded-t-2xl p-5"
      >
        <SheetHeader className="p-0 pb-3">
          <SheetTitle className="text-lg font-semibold">Pembayaran</SheetTitle>
          <SheetDescription className="sr-only">
            Pilih metode pembayaran dan masukkan nominal yang diterima.
          </SheetDescription>
        </SheetHeader>
        {open ? (
          <PaymentFormBody
            key={idempotencyKey}
            outletId={outletId}
            idempotencyKey={idempotencyKey}
            cartLines={cartLines}
            totalAmount={totalAmount}
            paymentMethods={paymentMethods}
            onSaleCreated={onSaleCreated}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}