"use client";

import { AlertCircle, AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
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
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { addMoney, formatRupiah } from "@/lib/money";
import {
  parseRupiahIntegerInput,
  type ApiErrorPayload,
  type SerializedShift,
} from "./pos-types";
import { useIsDesktopModal } from "./use-pos-viewport";

interface PosShiftDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "open" | "close";
  outletId: string;
  outletName?: string | null;
  currentShift: SerializedShift | null;
  onShiftOpened: (shift: SerializedShift) => void;
  onShiftClosed: () => void;
}

function ShiftModalFooter({
  isDesktop,
  children,
}: {
  isDesktop: boolean;
  children: ReactNode;
}) {
  if (isDesktop) {
    return (
      <DialogFooter className="-mx-6 -mb-6 mt-2 px-6">{children}</DialogFooter>
    );
  }
  return (
    <div className="mt-2 flex flex-col-reverse gap-2 border-t border-border pt-4">
      {children}
    </div>
  );
}

interface OpenShiftBodyProps {
  outletId: string;
  outletName?: string | null;
  isDesktop: boolean;
  onClose: () => void;
  onShiftOpened: (shift: SerializedShift) => void;
}

function OpenShiftBody({
  outletId,
  outletName,
  isDesktop,
  onClose,
  onShiftOpened,
}: OpenShiftBodyProps) {
  const [openingCashInput, setOpeningCashInput] = useState("0");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const parsedOpeningCash = parseRupiahIntegerInput(openingCashInput);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting || parsedOpeningCash === null) {
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const response = await fetch("/api/shifts/open", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          outletId,
          openingCash: parsedOpeningCash,
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        shift?: SerializedShift;
      } & ApiErrorPayload;

      if (!response.ok || !payload.shift) {
        setErrorMessage(payload.error ?? "Gagal membuka kasir.");
        return;
      }

      toast.success("Kasir berhasil dibuka");
      onShiftOpened({
        ...payload.shift,
        cashSales: payload.shift.cashSales ?? 0,
        expectedCash: payload.shift.expectedCash ?? payload.shift.openingCash,
      });
      onClose();
    } catch {
      setErrorMessage("Koneksi gagal. Periksa jaringan lalu coba lagi.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {outletName ? (
        <div className="rounded-xl border border-border bg-muted/40 px-4 py-2.5 text-sm">
          <span className="text-muted-foreground">Outlet: </span>
          <span className="font-semibold text-foreground">{outletName}</span>
        </div>
      ) : null}

      <div className="space-y-1.5">
        <Label htmlFor="pos-opening-cash">Saldo awal</Label>
        <div className="relative">
          <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-base font-semibold text-muted-foreground">
            Rp
          </span>
          <Input
            id="pos-opening-cash"
            type="text"
            inputMode="numeric"
            autoFocus
            value={openingCashInput}
            onChange={(event) => {
              setOpeningCashInput(event.target.value.replace(/[^\d]/g, ""));
              setErrorMessage(null);
            }}
            placeholder="0"
            className="h-14 min-h-14 pl-11 text-xl font-semibold tabular-nums"
          />
        </div>
        <p className="text-xs text-muted-foreground">
          Uang di laci sebelum transaksi pertama.{" "}
          {parsedOpeningCash !== null ? formatRupiah(parsedOpeningCash) : ""}
        </p>
      </div>

      {errorMessage ? (
        <Alert variant="destructive">
          <AlertCircle className="size-4" strokeWidth={1.75} />
          <AlertTitle>Gagal membuka kasir</AlertTitle>
          <AlertDescription>{errorMessage}</AlertDescription>
        </Alert>
      ) : null}

      <ShiftModalFooter isDesktop={isDesktop}>
        <Button
          type="button"
          variant="outline"
          onClick={onClose}
          disabled={isSubmitting}
          className="min-h-11"
        >
          Batal
        </Button>
        <Button
          type="submit"
          disabled={isSubmitting || parsedOpeningCash === null}
          className="h-14 min-h-14 w-full text-base font-semibold sm:w-auto sm:min-w-40"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="size-4 animate-spin" strokeWidth={1.75} />
              <span>Membuka...</span>
            </>
          ) : (
            "Buka kasir"
          )}
        </Button>
      </ShiftModalFooter>
    </form>
  );
}

interface CloseShiftBodyProps {
  outletId: string;
  outletName?: string | null;
  initialShift: SerializedShift;
  isDesktop: boolean;
  onClose: () => void;
  onShiftClosed: () => void;
}

function formatCashDifferenceLabel(difference: number): {
  text: string;
  title: string;
  variant: "destructive" | "warning" | "success";
} {
  if (difference < 0) {
    return {
      text: `${formatRupiah(difference)} (kurang)`,
      title: "Selisih kas kurang",
      variant: "destructive",
    };
  }
  if (difference > 0) {
    return {
      text: `+${formatRupiah(difference)} (lebih)`,
      title: "Selisih kas lebih",
      variant: "warning",
    };
  }
  return {
    text: "Rp 0 (cocok)",
    title: "Selisih kas cocok",
    variant: "success",
  };
}

function CloseShiftBody({
  outletId,
  outletName,
  initialShift,
  isDesktop,
  onClose,
  onShiftClosed,
}: CloseShiftBodyProps) {
  const [shiftSummary, setShiftSummary] = useState<SerializedShift>(initialShift);
  const [isRefreshingSummary, setIsRefreshingSummary] = useState(true);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [actualCashInput, setActualCashInput] = useState("");
  const [noteInput, setNoteInput] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    const controller = new AbortController();

    async function loadShiftSummary() {
      try {
        const response = await fetch(
          `/api/shifts/current?outletId=${encodeURIComponent(outletId)}`,
          { signal: controller.signal },
        );
        if (!response.ok) {
          throw new Error("Summary refresh failed");
        }
        const payload = (await response.json()) as {
          shift?: SerializedShift | null;
        };
        if (payload?.shift) {
          setShiftSummary(payload.shift);
        }
        if (!controller.signal.aborted) {
          setRefreshError(null);
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        if (!controller.signal.aborted) {
          setRefreshError(
            "Ringkasan kas terbaru gagal dimuat. Data yang tampil mungkin belum mutakhir.",
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsRefreshingSummary(false);
        }
      }
    }

    void loadShiftSummary();
    return () => controller.abort();
  }, [outletId, refreshTrigger]);

  function handleRetryRefreshSummary() {
    setIsRefreshingSummary(true);
    setRefreshError(null);
    setRefreshTrigger((prev) => prev + 1);
  }

  const cashSales = shiftSummary.cashSales ?? 0;
  const expectedCash =
    shiftSummary.expectedCash ?? addMoney(shiftSummary.openingCash, cashSales);
  const parsedActualCash = parseRupiahIntegerInput(actualCashInput);
  const cashDifference =
    parsedActualCash !== null ? parsedActualCash - expectedCash : null;
  const requiresNote = cashDifference !== null && cashDifference !== 0;
  const trimmedNote = noteInput.trim();
  const isNoteMissing = requiresNote && trimmedNote.length === 0;

  const canSubmit =
    !isRefreshingSummary &&
    !isSubmitting &&
    parsedActualCash !== null &&
    !isNoteMissing;

  function handleRequestClose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) {
      return;
    }
    setErrorMessage(null);
    setConfirmOpen(true);
  }

  async function executeCloseShift() {
    if (isSubmitting || parsedActualCash === null) {
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const response = await fetch("/api/shifts/close", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          outletId,
          actualCash: parsedActualCash,
          ...(trimmedNote.length > 0 ? { note: trimmedNote } : {}),
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        shift?: SerializedShift;
      } & ApiErrorPayload;

      if (!response.ok || !payload.shift) {
        setConfirmOpen(false);
        setErrorMessage(payload.error ?? "Gagal menutup kasir.");
        return;
      }

      setConfirmOpen(false);
      toast.success("Kasir berhasil ditutup");
      onShiftClosed();
      onClose();
    } catch {
      setConfirmOpen(false);
      setErrorMessage("Koneksi gagal. Periksa jaringan lalu coba lagi.");
    } finally {
      setIsSubmitting(false);
    }
  }

  const diffMeta =
    cashDifference !== null ? formatCashDifferenceLabel(cashDifference) : null;

  return (
    <>
      <form onSubmit={handleRequestClose} className="space-y-4">
        <div className="rounded-xl border border-border bg-muted/40 p-4 text-sm">
          <p className="mb-2 text-xs font-medium text-muted-foreground">
            {outletName ? `Ringkasan kas ${outletName}` : "Ringkasan kas toko"}
          </p>
          {isRefreshingSummary ? (
            <div className="space-y-2">
              <Skeleton className="h-5 w-full" />
              <Skeleton className="h-5 w-full" />
              <Skeleton className="h-5 w-full" />
            </div>
          ) : (
            <div className="space-y-1.5 tabular-nums">
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Saldo awal</span>
                <span className="font-medium text-foreground">
                  {formatRupiah(shiftSummary.openingCash)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Penjualan tunai</span>
                <span className="font-medium text-foreground">
                  {formatRupiah(cashSales)}
                </span>
              </div>
              <div className="flex justify-between gap-2 border-t border-border pt-1.5">
                <span className="font-semibold text-foreground">
                  Seharusnya di laci
                </span>
                <span className="font-semibold text-foreground">
                  {formatRupiah(expectedCash)}
                </span>
              </div>
            </div>
          )}
        </div>

        {refreshError ? (
          <Alert variant="warning" className="min-w-0">
            <AlertTriangle
              aria-hidden="true"
              className="size-4"
              strokeWidth={1.75}
            />
            <AlertTitle className="font-semibold">
              Gagal menyegarkan ringkasan kas
            </AlertTitle>
            <AlertDescription className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <span>{refreshError}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleRetryRefreshSummary}
                disabled={isRefreshingSummary}
                className="min-h-11 shrink-0"
              >
                Coba muat ulang
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="pos-actual-cash">Kas fisik</Label>
          <div className="relative">
            <span className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-base font-semibold text-muted-foreground">
              Rp
            </span>
            <Input
              id="pos-actual-cash"
              type="text"
              inputMode="numeric"
              autoFocus
              value={actualCashInput}
              onChange={(event) => {
                setActualCashInput(event.target.value.replace(/[^\d]/g, ""));
                setErrorMessage(null);
              }}
              placeholder="Masukkan kas fisik di laci"
              className="h-14 min-h-14 pl-11 text-xl font-semibold tabular-nums"
            />
          </div>
          {parsedActualCash !== null ? (
            <p className="text-xs text-muted-foreground tabular-nums">
              Nominal: {formatRupiah(parsedActualCash)}
            </p>
          ) : null}
        </div>

        {diffMeta ? (
          <Alert
            variant={diffMeta.variant}
            role="status"
            aria-live="polite"
            className="py-2.5"
          >
            {diffMeta.variant === "success" ? (
              <CheckCircle2
                aria-hidden="true"
                className="size-4"
                strokeWidth={1.75}
              />
            ) : (
              <AlertTriangle
                aria-hidden="true"
                className="size-4"
                strokeWidth={1.75}
              />
            )}
            <AlertTitle className="font-semibold">{diffMeta.title}</AlertTitle>
            <AlertDescription className="font-semibold tabular-nums">
              {diffMeta.text}
            </AlertDescription>
          </Alert>
        ) : (
          <div className="flex items-center justify-between rounded-xl border border-border bg-card px-4 py-3 text-sm tabular-nums">
            <span className="font-medium text-muted-foreground">Selisih</span>
            <span className="text-muted-foreground">Masukkan kas fisik</span>
          </div>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="pos-closing-note">
            {requiresNote
              ? "Catatan (wajib bila selisih)"
              : "Catatan (opsional)"}
          </Label>
          <Textarea
            id="pos-closing-note"
            value={noteInput}
            onChange={(event) => {
              setNoteInput(event.target.value);
              setErrorMessage(null);
            }}
            maxLength={500}
            rows={3}
            placeholder="Jelaskan selisih kas atau catatan serah terima"
            className="min-h-24"
          />
          {isNoteMissing ? (
            <p className="text-xs font-medium text-destructive">
              Catatan wajib diisi bila kas fisik berbeda dari seharusnya
            </p>
          ) : null}
        </div>

        {errorMessage ? (
          <Alert variant="destructive">
            <AlertCircle className="size-4" strokeWidth={1.75} />
            <AlertTitle>Gagal menutup kasir</AlertTitle>
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}

        <ShiftModalFooter isDesktop={isDesktop}>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={isSubmitting}
            className="min-h-11"
          >
            Batal
          </Button>
          <Button
            type="submit"
            disabled={!canSubmit}
            className="min-h-11 w-full font-semibold sm:w-auto sm:min-w-36"
          >
            Tutup kasir
          </Button>
        </ShiftModalFooter>
      </form>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Konfirmasi tutup kasir?</AlertDialogTitle>
            <AlertDialogDescription>
              {parsedActualCash !== null && diffMeta
                ? `Kas fisik ${formatRupiah(parsedActualCash)} dengan selisih ${diffMeta.text}. Shift yang sudah ditutup tidak dapat dibuka kembali.`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isSubmitting}>Kembali</AlertDialogCancel>
            <AlertDialogAction
              disabled={isSubmitting}
              onClick={(event) => {
                event.preventDefault();
                void executeCloseShift();
              }}
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="size-4 animate-spin" strokeWidth={1.75} />
                  <span>Menutup...</span>
                </>
              ) : (
                "Tutup kasir"
              )}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export function PosShiftDialog({
  open,
  onOpenChange,
  mode,
  outletId,
  outletName,
  currentShift,
  onShiftOpened,
  onShiftClosed,
}: PosShiftDialogProps) {
  const isDesktop = useIsDesktopModal();
  const normalizedOutletName = outletName?.trim() || null;
  const title = mode === "close" ? "Tutup kasir" : "Buka kasir";
  const description = `${normalizedOutletName ? `${normalizedOutletName} · ` : ""}${
    mode === "close"
      ? "Hitung kas fisik di laci sebelum mengakhiri shift."
      : "Catat saldo awal laci kasir sebelum memulai transaksi."
  }`;

  const body =
    open && mode === "open" ? (
      <OpenShiftBody
        key={`open-${outletId}`}
        outletId={outletId}
        outletName={normalizedOutletName}
        isDesktop={isDesktop}
        onClose={() => onOpenChange(false)}
        onShiftOpened={onShiftOpened}
      />
    ) : open && mode === "close" && currentShift ? (
      <CloseShiftBody
        key={`close-${currentShift.id}`}
        outletId={outletId}
        outletName={normalizedOutletName}
        initialShift={currentShift}
        isDesktop={isDesktop}
        onClose={() => onOpenChange(false)}
        onShiftClosed={onShiftClosed}
      />
    ) : null;

  if (isDesktop) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className={
            mode === "close"
              ? "max-h-[92vh] overflow-y-auto p-6 sm:max-w-[520px]"
              : "max-h-[92vh] overflow-y-auto p-6 sm:max-w-[420px]"
          }
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {body}
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        className="max-h-[90vh] overflow-y-auto rounded-t-2xl p-5"
      >
        <SheetHeader className="p-0 pb-3">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        {body}
      </SheetContent>
    </Sheet>
  );
}