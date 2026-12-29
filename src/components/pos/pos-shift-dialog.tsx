/**
 * @file pos-shift-dialog.tsx
 * Modal pembukaan dan penutupan shift kasir (buka/tutup kasir) yang adaptif
 * antara `Dialog` desktop dan `Sheet` bawah di perangkat mobile.
 *
 * Tanggung jawab utama:
 * - Mode `"open"`: mencatat saldo awal uang tunai di laci lewat `POST /api/shifts/open`.
 * - Mode `"close"`: menyegarkan ringkasan penjualan tunai terbaru dari `GET /api/shifts/current`,
 *   menghitung selisih kas secara real-time (`kas fisik - seharusnya di laci`),
 *   mewajibkan catatan bila terdapat selisih kas, lalu meminta konfirmasi akhir sebelum
 *   menutup shift lewat `POST /api/shifts/close`.
 */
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

/**
 * Properti komponen {@link PosShiftDialog}.
 */
interface PosShiftDialogProps {
  /** Status terbuka/tertutupnya modal shift. */
  open: boolean;
  /** Callback saat modal dibuka atau ditutup. */
  onOpenChange: (open: boolean) => void;
  /** Mode operasi modal: membuka shift baru (`"open"`) atau menutup shift aktif (`"close"`). */
  mode: "open" | "close";
  /** ID outlet aktif tempat shift berada. */
  outletId: string;
  /** Nama outlet opsional untuk kejelasan saat usaha memiliki lebih dari satu cabang. */
  outletName?: string | null;
  /** Data shift aktif saat ini (diperlukan pada mode `"close"`). */
  currentShift: SerializedShift | null;
  /** Callback saat shift baru berhasil dibuka di server. */
  onShiftOpened: (shift: SerializedShift) => void;
  /** Callback saat shift aktif berhasil ditutup di server. */
  onShiftClosed: () => void;
}

/**
 * Pembungkus tombol footer modal shift agar tata letaknya rapi di `Dialog` desktop
 * maupun tumpukan tombol vertikal di `Sheet` mobile.
 *
 * @param props Penanda viewport desktop dan elemen tombol aksi.
 * @returns Elemen footer sesuai jenis modal.
 */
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

/**
 * Properti komponen internal {@link OpenShiftBody}.
 */
interface OpenShiftBodyProps {
  /** ID outlet yang akan dibuka shift-nya. */
  outletId: string;
  /** Nama outlet opsional untuk konteks kasir. */
  outletName?: string | null;
  /** Penanda tata letak modal desktop. */
  isDesktop: boolean;
  /** Callback menutup modal. */
  onClose: () => void;
  /** Callback setelah server mengembalikan shift yang baru dibuka. */
  onShiftOpened: (shift: SerializedShift) => void;
}

/**
 * Isi formulir pembukaan shift kasir untuk mencatat modal saldo awal di laci.
 *
 * @param props Data outlet, status tampilan desktop, dan callback hasil.
 * @returns Elemen `<form>` buka kasir.
 */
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

  /**
   * Mengirim permintaan buka shift ke `POST /api/shifts/open` dengan saldo awal bulat.
   *
   * @param event Event submit form buka kasir.
   */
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

/**
 * Properti komponen internal {@link CloseShiftBody}.
 */
interface CloseShiftBodyProps {
  /** ID outlet tempat shift aktif berjalan. */
  outletId: string;
  /** Nama outlet opsional untuk label ringkasan kas. */
  outletName?: string | null;
  /** Data shift awal sebelum disegarkan ulang dari endpoint server. */
  initialShift: SerializedShift;
  /** Penanda tata letak modal desktop. */
  isDesktop: boolean;
  /** Callback menutup modal. */
  onClose: () => void;
  /** Callback setelah shift berhasil ditutup. */
  onShiftClosed: () => void;
}

/**
 * Menentukan teks, judul, dan varian warna alert berdasarkan nilai selisih kas.
 * Negatif berarti uang fisik kurang dari seharusnya, positif berarti lebih, dan `0` berarti cocok.
 *
 * @param difference Nilai `actualCash - expectedCash`.
 * @returns Metadata tampilan status selisih kas.
 */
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

/**
 * Isi formulir penutupan shift kasir lengkap dengan sinkronisasi ringkasan penjualan tunai,
 * penghitungan selisih kas otomatis, validasi catatan wajib saat selisih, dan dialog konfirmasi akhir.
 *
 * @param props Data shift awal, info outlet, dan callback penutupan.
 * @returns Form tutup kasir beserta `AlertDialog` konfirmasi sebelum dikirim.
 */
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

  // Selalu muat ulang ringkasan penjualan tunai terbaru dari server saat dialog tutup kasir dibuka
  // (atau saat tombol "Coba muat ulang" ditekan), dengan `AbortController` agar request lama batal rapi.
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

  /**
   * Memicu pengambilan ulang ringkasan kas shift terbaru dari server saat refresh awal gagal.
   */
  function handleRetryRefreshSummary() {
    setIsRefreshingSummary(true);
    setRefreshError(null);
    setRefreshTrigger((prev) => prev + 1);
  }

  // Hitung kas seharusnya di laci (`openingCash + cashSales`) dan selisih terhadap hitungan fisik kasir.
  const cashSales = shiftSummary.cashSales ?? 0;
  const expectedCash =
    shiftSummary.expectedCash ?? addMoney(shiftSummary.openingCash, cashSales);
  const parsedActualCash = parseRupiahIntegerInput(actualCashInput);
  const cashDifference =
    parsedActualCash !== null ? parsedActualCash - expectedCash : null;
  // Bila terdapat selisih (kurang ataupun lebih), catatan penjelasan menjadi wajib diisi.
  const requiresNote = cashDifference !== null && cashDifference !== 0;
  const trimmedNote = noteInput.trim();
  const isNoteMissing = requiresNote && trimmedNote.length === 0;

  const canSubmit =
    !isRefreshingSummary &&
    !isSubmitting &&
    parsedActualCash !== null &&
    !isNoteMissing;

  /**
   * Memvalidasi form lalu membuka dialog konfirmasi akhir karena shift yang sudah ditutup
   * bersifat permanen dan tidak bisa dibuka kembali.
   *
   * @param event Event submit form tutup kasir.
   */
  function handleRequestClose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSubmit) {
      return;
    }
    setErrorMessage(null);
    setConfirmOpen(true);
  }

  /**
   * Mengirim permintaan tutup shift final ke `POST /api/shifts/close` setelah kasir mengonfirmasi.
   */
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

/**
 * Pembungkus responsif modal buka/tutup shift kasir (`Dialog` desktop atau `Sheet` mobile).
 *
 * @param props Mode shift (`open`/`close`), data outlet, shift aktif, dan callback perubahan.
 * @returns Elemen dialog atau bottom sheet shift kasir.
 */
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

  // Beri `key` berbeda per outlet/shift agar state input otomatis bersih saat target berubah.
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