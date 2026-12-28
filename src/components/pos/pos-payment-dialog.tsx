"use client";

import { AlertCircle, Loader2, QrCode } from "lucide-react";
import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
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
import { formatRupiah, MAX_MONEY_AMOUNT } from "@/lib/money";
import {
  isSafeTenantQrisUrl,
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
  qrisImageUrl?: string | null;
  onSaleCreated: (sale: SerializedCheckoutSale) => void;
}

const SUGGESTION_LIMIT = 3;
const SMALL_TOTAL_THRESHOLD = 10_000;
const MEDIUM_TOTAL_THRESHOLD = 200_000;
const STEP_FIVE_THOUSAND = 5_000;
const STEP_TEN_THOUSAND = 10_000;
const BILL_TWENTY_THOUSAND = 20_000;
const STEP_FIFTY_THOUSAND = 50_000;
const STEP_ONE_HUNDRED_THOUSAND = 100_000;
const STEP_FIVE_HUNDRED_THOUSAND = 500_000;
const STEP_ONE_MILLION = 1_000_000;

const CASH_INTEGER_FORMATTER = new Intl.NumberFormat("id-ID", {
  maximumFractionDigits: 0,
});

function nextStrictMultiple(value: number, step: number): number {
  return Math.floor(value / step) * step + step;
}

export function getSmartCashSuggestions(totalAmount: number): number[] {
  if (!Number.isFinite(totalAmount) || totalAmount < 0) {
    return [];
  }

  const safeTotal = Math.floor(totalAmount);
  const next50k = nextStrictMultiple(safeTotal, STEP_FIFTY_THOUSAND);
  const next100k = nextStrictMultiple(safeTotal, STEP_ONE_HUNDRED_THOUSAND);

  const candidates =
    safeTotal < SMALL_TOTAL_THRESHOLD
      ? [
          nextStrictMultiple(safeTotal, STEP_FIVE_THOUSAND),
          STEP_TEN_THOUSAND,
          BILL_TWENTY_THOUSAND,
          STEP_FIFTY_THOUSAND,
        ]
      : safeTotal < MEDIUM_TOTAL_THRESHOLD
        ? [
            nextStrictMultiple(safeTotal, STEP_TEN_THOUSAND),
            next50k,
            next100k,
            next50k + STEP_FIFTY_THOUSAND,
            next100k + STEP_ONE_HUNDRED_THOUSAND,
          ]
        : [
            next50k,
            next100k,
            next50k + STEP_FIFTY_THOUSAND,
            nextStrictMultiple(safeTotal, STEP_FIVE_HUNDRED_THOUSAND),
            nextStrictMultiple(safeTotal, STEP_ONE_MILLION),
          ];

  const seen = new Set<number>();
  const suggestions: number[] = [];

  for (const amount of candidates) {
    if (
      amount > safeTotal &&
      amount <= MAX_MONEY_AMOUNT &&
      Number.isSafeInteger(amount) &&
      !seen.has(amount)
    ) {
      seen.add(amount);
      suggestions.push(amount);
      if (suggestions.length >= SUGGESTION_LIMIT) {
        break;
      }
    }
  }

  return suggestions.sort((left, right) => left - right);
}

function formatCashInputValue(rawValue: string): string {
  const digitsOnly = rawValue.replace(/[^\d]/g, "");
  if (!digitsOnly) {
    return "";
  }
  const parsed = Number(digitsOnly);
  if (!Number.isSafeInteger(parsed)) {
    return digitsOnly;
  }
  return CASH_INTEGER_FORMATTER.format(parsed);
}

function findCursorIndexAfterDigits(
  formattedValue: string,
  targetDigitCount: number,
): number {
  if (targetDigitCount <= 0) {
    return 0;
  }
  let seenDigits = 0;
  for (let index = 0; index < formattedValue.length; index += 1) {
    const char = formattedValue[index];
    if (char >= "0" && char <= "9") {
      seenDigits += 1;
      if (seenDigits === targetDigitCount) {
        return index + 1;
      }
    }
  }
  return formattedValue.length;
}

interface PaymentFormBodyProps {
  outletId: string;
  idempotencyKey: string;
  cartLines: PosCartLine[];
  totalAmount: number;
  paymentMethods: PosPaymentMethod[];
  qrisImageUrl?: string | null;
  onSaleCreated: (sale: SerializedCheckoutSale) => void;
  onSessionExpired: () => void;
}

function PaymentFormBody({
  outletId,
  idempotencyKey,
  cartLines,
  totalAmount,
  paymentMethods,
  qrisImageUrl,
  onSaleCreated,
  onSessionExpired,
}: PaymentFormBodyProps) {
  const defaultMethod =
    paymentMethods.find((method) => method.type === "cash") ??
    paymentMethods[0] ??
    null;

  const [selectedMethodId, setSelectedMethodId] = useState<string>(
    defaultMethod?.id ?? "",
  );
  const [cashInput, setCashInput] = useState<string>("");
  const [referenceInput, setReferenceInput] = useState<string>("");
  const [brokenQrisUrl, setBrokenQrisUrl] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const cashInputRef = useRef<HTMLInputElement | null>(null);
  const pendingCursorDigitsRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    const targetDigits = pendingCursorDigitsRef.current;
    if (targetDigits === null) {
      return;
    }
    pendingCursorDigitsRef.current = null;
    const inputElement = cashInputRef.current;
    if (!inputElement) {
      return;
    }
    const nextCursor = findCursorIndexAfterDigits(cashInput, targetDigits);
    inputElement.setSelectionRange(nextCursor, nextCursor);
  }, [cashInput]);

  const cashSuggestions = getSmartCashSuggestions(totalAmount);

  const selectedMethod =
    paymentMethods.find((method) => method.id === selectedMethodId) ??
    defaultMethod;

  const isCash = selectedMethod?.type === "cash";
  const isQrisMethod = Boolean(
    selectedMethod && !isCash && /qris/i.test(selectedMethod.name),
  );
  const safeQrisUrl = isSafeTenantQrisUrl(qrisImageUrl)
    ? qrisImageUrl.trim()
    : null;
  const isQrisBroken = safeQrisUrl !== null && brokenQrisUrl === safeQrisUrl;
  const activeQrisUrl =
    safeQrisUrl !== null && !isQrisBroken ? safeQrisUrl : null;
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
        onSessionExpired();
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
        <AlertCircle className="size-4" strokeWidth={1.75} />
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
                className="min-h-11 rounded-lg px-2 text-center text-sm leading-tight font-medium whitespace-normal data-active:bg-primary data-active:text-primary-foreground data-active:hover:text-primary-foreground data-active:shadow-none"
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
                ref={cashInputRef}
                id="pos-cash-received"
                type="text"
                inputMode="numeric"
                autoFocus
                value={cashInput}
                onChange={(event) => {
                  const rawValue = event.target.value;
                  const selectionStart = event.target.selectionStart;
                  if (selectionStart !== null && selectionStart < rawValue.length) {
                    pendingCursorDigitsRef.current = rawValue
                      .slice(0, selectionStart)
                      .replace(/[^\d]/g, "").length;
                  } else {
                    pendingCursorDigitsRef.current = null;
                  }
                  setCashInput(formatCashInputValue(rawValue));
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
                pendingCursorDigitsRef.current = null;
                setCashInput(formatCashInputValue(String(totalAmount)));
                setSubmitError(null);
              }}
              className="min-h-11 px-2 font-semibold"
            >
              Uang Pas
            </Button>
            {cashSuggestions.map((amount) => (
              <Button
                key={amount}
                type="button"
                variant="outline"
                onClick={() => {
                  pendingCursorDigitsRef.current = null;
                  setCashInput(formatCashInputValue(String(amount)));
                  setSubmitError(null);
                }}
                className="min-h-11 px-2 tabular-nums"
              >
                {formatRupiah(amount)}
              </Button>
            ))}
          </div>

          <div
            role="status"
            aria-live="polite"
            className="rounded-xl border border-border bg-card px-4 py-3"
          >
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
              <p className="mt-0.5 text-[28px] leading-tight font-semibold tabular-nums text-emerald-800">
                {formatRupiah(cashDifference)}
              </p>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          {isQrisMethod ? (
            activeQrisUrl ? (
              <div className="rounded-xl border border-border bg-white p-3.5 text-center">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={activeQrisUrl}
                  alt="QRIS Statis toko"
                  width={224}
                  height={224}
                  onError={() => setBrokenQrisUrl(activeQrisUrl)}
                  className="mx-auto aspect-square w-52 max-w-full rounded-lg object-contain sm:w-56"
                />
                <p className="mt-3 text-sm font-medium text-ink-secondary">
                  Bayar tepat{" "}
                  <span className="font-mono font-bold tabular-nums text-foreground">
                    {formatRupiah(totalAmount)}
                  </span>
                </p>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  Pindai kode QRIS di atas, pastikan nominal sesuai, lalu masukkan nomor referensi.
                </p>
              </div>
            ) : (
              <div className="flex items-start gap-2.5 rounded-xl border border-border bg-secondary/60 px-3.5 py-3 text-xs leading-relaxed text-ink-secondary">
                <QrCode
                  strokeWidth={1.75}
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
                <p className="min-w-0">
                  {isQrisBroken
                    ? "Gambar QRIS gagal dimuat. Periksa kembali unggahan di Pengaturan Usaha."
                    : "Gambar QRIS belum diunggah. Pemilik dapat mengunggahnya di Pengaturan Usaha."}
                </p>
              </div>
            )
          ) : null}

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
        </div>
      )}

      {submitError ? (
        <Alert variant="destructive" role="alert" aria-live="assertive">
          <AlertCircle className="size-4" strokeWidth={1.75} />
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
            <Loader2 className="size-4 animate-spin" strokeWidth={1.75} />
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
  qrisImageUrl,
  onSaleCreated,
}: PosPaymentDialogProps) {
  const router = useRouter();
  const isDesktop = useIsDesktopModal();

  function handleSessionExpired() {
    onOpenChange(false);
    toast.error(
      "Sesi berakhir. Keranjang tersimpan aman di perangkat ini, masuk kembali untuk melanjutkan.",
      {
        id: "pos-session-expired",
        duration: Infinity,
        action: {
          label: "Masuk Kembali",
          onClick: () => {
            router.push("/login");
          },
        },
      },
    );
  }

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
              qrisImageUrl={qrisImageUrl}
              onSaleCreated={onSaleCreated}
              onSessionExpired={handleSessionExpired}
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
            qrisImageUrl={qrisImageUrl}
            onSaleCreated={onSaleCreated}
            onSessionExpired={handleSessionExpired}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}