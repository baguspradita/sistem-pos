"use client";

import {
  Lock,
  Minus,
  Plus,
  Search,
  ShoppingBag,
  Trash2,
} from "lucide-react";
import { useState, type KeyboardEvent } from "react";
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
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  calculateSaleTotals,
  formatRupiah,
  multiplyMoney,
  QUANTITY_SCALE,
  quantityToMillis,
} from "@/lib/money";
import {
  formatInputQuantityString,
  formatQuantityDisplay,
  millisToQuantityDecimal,
  parseEditableQuantityToDecimal,
  type PosCartLine,
} from "./pos-types";

interface PosCartPanelProps {
  lines: PosCartLine[];
  moduleShift: boolean;
  hasOpenShift: boolean;
  moduleStock: boolean;
  onStepLine: (itemId: string, deltaWhole: number) => void;
  onSetLineQuantity: (itemId: string, nextQuantity: string) => void;
  onRemoveLine: (itemId: string) => void;
  onQuickRemoveLine?: (line: PosCartLine) => void;
  onClearCart: () => void;
  onCheckout: () => void;
  onOpenShift: () => void;
  onFocusSearch: () => void;
  mobileSheetOpen: boolean;
  onMobileSheetOpenChange: (open: boolean) => void;
}

const DECIMAL_STEP_MILLIS = 100;
const ZERO_QUANTITY_PATTERN = /^0+([.,]0+)?$/;
const DECIMAL_NUMBER_PATTERN = /^\d+\.\d+$/;
const EXCESS_DECIMAL_PATTERN = /^\d+\.\d{4,}$/;
const NEGATIVE_NUMBER_PATTERN = /^-\d/;

function getQuantityValidationError(
  trimmedValue: string,
  allowDecimal: boolean,
): string {
  const normalized = trimmedValue.replace(",", ".");
  if (NEGATIVE_NUMBER_PATTERN.test(normalized)) {
    return "Angka harus positif";
  }
  if (!allowDecimal && DECIMAL_NUMBER_PATTERN.test(normalized)) {
    return "Gunakan angka bulat";
  }
  if (allowDecimal && EXCESS_DECIMAL_PATTERN.test(normalized)) {
    return "Maks. 3 desimal";
  }
  return allowDecimal ? "Masukkan angka valid" : "Gunakan angka bulat";
}

interface CartQuantityInputProps {
  line: PosCartLine;
  errorId: string;
  hasError: boolean;
  onErrorChange: (message: string | null) => void;
  onCommitQuantity: (itemId: string, nextQuantity: string) => void;
  onRequestRemove: () => void;
}

function CartQuantityInput({
  line,
  errorId,
  hasError,
  onErrorChange,
  onCommitQuantity,
  onRequestRemove,
}: CartQuantityInputProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [draftValue, setDraftValue] = useState("");

  const displayValue = isEditing
    ? draftValue
    : formatInputQuantityString(line.quantity, line.unitAllowDecimal);

  function handleFocus() {
    setDraftValue(
      formatInputQuantityString(line.quantity, line.unitAllowDecimal),
    );
    onErrorChange(null);
    setIsEditing(true);
  }

  function commitValue(rawValue: string) {
    setIsEditing(false);
    const trimmed = rawValue.trim();
    if (!trimmed) {
      onErrorChange(null);
      return;
    }
    if (ZERO_QUANTITY_PATTERN.test(trimmed)) {
      onErrorChange(null);
      onRequestRemove();
      return;
    }

    const parsed = parseEditableQuantityToDecimal(
      trimmed,
      line.unitAllowDecimal,
    );
    if (!parsed) {
      onErrorChange(getQuantityValidationError(trimmed, line.unitAllowDecimal));
      return;
    }
    onErrorChange(null);
    onCommitQuantity(line.itemId, parsed);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.blur();
    } else if (event.key === "Escape") {
      event.preventDefault();
      onErrorChange(null);
      setIsEditing(false);
      event.currentTarget.blur();
    }
  }

  return (
    <Input
      type="text"
      inputMode={line.unitAllowDecimal ? "decimal" : "numeric"}
      value={displayValue}
      onFocus={handleFocus}
      onChange={(event) => {
        setDraftValue(event.target.value);
        onErrorChange(null);
      }}
      onBlur={(event) => commitValue(event.target.value)}
      onKeyDown={handleKeyDown}
      aria-label={`Jumlah ${line.name}`}
      aria-invalid={hasError}
      aria-describedby={hasError ? errorId : undefined}
      className="h-11 min-h-11 w-16 px-2 text-center text-base font-medium tabular-nums"
    />
  );
}

interface CartLineRowProps {
  line: PosCartLine;
  moduleStock: boolean;
  onStepLine: (itemId: string, deltaWhole: number) => void;
  onSetLineQuantity: (itemId: string, nextQuantity: string) => void;
  onDecrementLine: (line: PosCartLine) => void;
  onQuickRemove: (line: PosCartLine) => void;
  onRequestConfirmRemove: (line: PosCartLine) => void;
}

function CartLineRow({
  line,
  moduleStock,
  onStepLine,
  onSetLineQuantity,
  onDecrementLine,
  onQuickRemove,
  onRequestConfirmRemove,
}: CartLineRowProps) {
  const [quantityError, setQuantityError] = useState<string | null>(null);
  const errorId = `cart-qty-error-${line.itemId}`;
  const lineSubtotal = multiplyMoney(line.unitPrice, line.quantity);
  const stockRemainingNote =
    moduleStock && line.trackStock && line.outletStockMillis !== null
      ? `Stok: ${formatQuantityDisplay(
          millisToQuantityDecimal(line.outletStockMillis),
          line.unitAllowDecimal,
        )}`
      : null;

  return (
    <div className="flex min-h-[88px] flex-col justify-between gap-2 px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground">
            {line.name}
          </p>
          <p className="text-[13px] text-muted-foreground tabular-nums">
            {formatRupiah(line.unitPrice)} / {line.unitSymbol}
            {stockRemainingNote ? ` • ${stockRemainingNote}` : ""}
          </p>
        </div>
        <p className="shrink-0 text-[15px] font-semibold tabular-nums text-foreground">
          {formatRupiah(lineSubtotal)}
        </p>
      </div>

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={() => onDecrementLine(line)}
                aria-label={`Kurangi jumlah ${line.name}`}
              >
                <Minus className="size-4" strokeWidth={1.75} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Kurangi</TooltipContent>
          </Tooltip>

          <CartQuantityInput
            line={line}
            errorId={errorId}
            hasError={quantityError !== null}
            onErrorChange={setQuantityError}
            onCommitQuantity={onSetLineQuantity}
            onRequestRemove={() => onQuickRemove(line)}
          />

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={() => onStepLine(line.itemId, 1)}
                aria-label={`Tambah jumlah ${line.name}`}
              >
                <Plus className="size-4" strokeWidth={1.75} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Tambah</TooltipContent>
          </Tooltip>

          {line.unitAllowDecimal ? (
            <span className="pl-1 text-xs text-muted-foreground">
              {line.unitSymbol}
            </span>
          ) : null}
        </div>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => onRequestConfirmRemove(line)}
              aria-label={`Hapus ${line.name}`}
              className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 className="size-4" strokeWidth={1.75} />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Hapus baris</TooltipContent>
        </Tooltip>
      </div>

      {quantityError ? (
        <p
          id={errorId}
          role="alert"
          className="text-xs font-medium text-destructive"
        >
          {quantityError}
        </p>
      ) : null}
    </div>
  );
}

function getTotalItemUnitsLabel(lines: PosCartLine[]): string {
  if (lines.length === 0) {
    return "0 item";
  }

  const allInteger = lines.every((line) => !line.unitAllowDecimal);
  if (allInteger) {
    const totalUnits = lines.reduce(
      (sum, line) => sum + Math.round(quantityToMillis(line.quantity) / QUANTITY_SCALE),
      0,
    );
    return `${totalUnits} item`;
  }

  return `${lines.length} baris`;
}

export function PosCartPanel({
  lines,
  moduleShift,
  hasOpenShift,
  moduleStock,
  onStepLine,
  onSetLineQuantity,
  onRemoveLine,
  onQuickRemoveLine,
  onClearCart,
  onCheckout,
  onOpenShift,
  onFocusSearch,
  mobileSheetOpen,
  onMobileSheetOpenChange,
}: PosCartPanelProps) {
  const [pendingRemoveLine, setPendingRemoveLine] =
    useState<PosCartLine | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const shiftBlocked = moduleShift && !hasOpenShift;
  const totals =
    lines.length > 0
      ? calculateSaleTotals(
          lines.map((line) => ({
            unitPrice: line.unitPrice,
            quantity: line.quantity,
          })),
        )
      : { subtotal: 0, total: 0 };

  const countLabel = getTotalItemUnitsLabel(lines);
  const cartStatusAnnouncement =
    lines.length === 0
      ? "Keranjang kosong"
      : `Keranjang: ${countLabel}, total ${formatRupiah(totals.total)}`;

  function handleQuickRemove(line: PosCartLine) {
    if (onQuickRemoveLine) {
      onQuickRemoveLine(line);
      return;
    }
    onRemoveLine(line.itemId);
  }

  function handleDecrement(line: PosCartLine) {
    const currentMillis = quantityToMillis(line.quantity);
    if (line.unitAllowDecimal) {
      if (currentMillis > QUANTITY_SCALE) {
        onStepLine(line.itemId, -1);
        return;
      }
      if (currentMillis > DECIMAL_STEP_MILLIS) {
        const nextMillis = currentMillis - DECIMAL_STEP_MILLIS;
        onSetLineQuantity(line.itemId, millisToQuantityDecimal(nextMillis));
        return;
      }
      handleQuickRemove(line);
      return;
    }

    if (currentMillis <= QUANTITY_SCALE) {
      handleQuickRemove(line);
      return;
    }
    onStepLine(line.itemId, -1);
  }

  const cartBody = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-border px-4">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-semibold text-foreground">Keranjang</h2>
          <span className="text-[13px] text-muted-foreground tabular-nums">
            {countLabel}
          </span>
        </div>

        {lines.length > 0 && !shiftBlocked ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => setConfirmClearOpen(true)}
            className="min-h-11 px-3 text-xs font-semibold text-destructive hover:bg-destructive/10 hover:text-destructive"
          >
            Hapus
          </Button>
        ) : null}
      </div>

      {shiftBlocked ? (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <div className="flex size-10 items-center justify-center rounded-[10px] bg-amber-50 text-amber-800">
            <Lock aria-hidden="true" className="size-5" strokeWidth={1.75} />
          </div>
          <p className="mt-4 text-base font-semibold text-foreground">
            Buka kasir dulu
          </p>
          <p className="mt-1 max-w-xs text-sm text-muted-foreground">
            Shift kasir belum aktif. Buka kasir untuk mulai mencatat transaksi.
          </p>
          <Button
            type="button"
            onClick={() => {
              onMobileSheetOpenChange(false);
              onOpenShift();
            }}
            className="mt-5 h-12 min-h-12 w-full max-w-xs text-base font-semibold"
          >
            Buka kasir
          </Button>
        </div>
      ) : lines.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
          <div className="flex size-10 items-center justify-center rounded-[10px] bg-secondary text-ink-secondary">
            <ShoppingBag
              aria-hidden="true"
              className="size-5"
              strokeWidth={1.75}
            />
          </div>
          <p className="mt-4 text-base font-semibold text-foreground">
            Keranjang kosong
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            Scan barcode atau pilih produk
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              onMobileSheetOpenChange(false);
              onFocusSearch();
            }}
            className="mt-4 min-h-11"
          >
            <Search className="size-4" strokeWidth={1.75} />
            <span>Fokus ke pencarian</span>
          </Button>
        </div>
      ) : (
        <ScrollArea className="min-h-0 flex-1">
          <div className="divide-y divide-border">
            {lines.map((line) => (
              <CartLineRow
                key={line.itemId}
                line={line}
                moduleStock={moduleStock}
                onStepLine={onStepLine}
                onSetLineQuantity={onSetLineQuantity}
                onDecrementLine={handleDecrement}
                onQuickRemove={handleQuickRemove}
                onRequestConfirmRemove={setPendingRemoveLine}
              />
            ))}
          </div>
        </ScrollArea>
      )}

      <div className="shrink-0 border-t border-border bg-card p-4">
        <div className="mb-3 flex items-baseline justify-between gap-2">
          <div className="min-w-0">
            <span className="block text-sm font-semibold text-foreground">
              Total
            </span>
            <span className="block text-xs text-muted-foreground tabular-nums">
              {countLabel}
            </span>
          </div>
          <span className="text-4xl font-semibold tracking-tight tabular-nums text-foreground">
            {formatRupiah(totals.total)}
          </span>
        </div>

        <Button
          type="button"
          size="lg"
          disabled={lines.length === 0 || shiftBlocked}
          onClick={() => {
            onMobileSheetOpenChange(false);
            onCheckout();
          }}
          className="h-14 min-h-14 w-full text-lg font-semibold"
        >
          {lines.length === 0 || shiftBlocked ? "Bayar" : "BAYAR · F4"}
        </Button>
      </div>
    </div>
  );

  return (
    <>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {cartStatusAnnouncement}
      </div>

      <aside
        aria-label="Panel keranjang"
        className="hidden lg:flex lg:w-[420px] lg:shrink-0 lg:flex-col lg:border-l lg:border-border lg:bg-card"
      >
        {cartBody}
      </aside>

      <div className="flex h-[72px] shrink-0 items-center justify-between gap-3 border-t border-border bg-card px-4 lg:hidden">
        {shiftBlocked ? (
          <>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-foreground">
                Kasir belum dibuka
              </p>
              <p className="truncate text-xs text-muted-foreground">
                Buka kasir untuk mulai bertransaksi
              </p>
            </div>
            <Button
              type="button"
              onClick={onOpenShift}
              className="h-14 min-h-14 min-w-[144px] shrink-0 text-base font-semibold"
            >
              Buka kasir
            </Button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => onMobileSheetOpenChange(true)}
              className="flex min-h-11 min-w-0 flex-1 flex-col items-start justify-center rounded-lg px-2 py-1 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={`Buka keranjang (${countLabel})`}
            >
              <span className="text-xs font-medium text-muted-foreground">
                {countLabel} • Ketuk lihat keranjang
              </span>
              <span className="truncate text-[22px] leading-tight font-semibold tabular-nums text-foreground">
                {formatRupiah(totals.total)}
              </span>
            </button>
            <Button
              type="button"
              disabled={lines.length === 0}
              onClick={onCheckout}
              className="h-14 min-h-14 min-w-[144px] shrink-0 text-base font-semibold sm:min-w-[168px]"
            >
              {lines.length === 0 ? "Bayar" : "BAYAR"}
            </Button>
          </>
        )}
      </div>

      <Sheet open={mobileSheetOpen} onOpenChange={onMobileSheetOpenChange}>
        <SheetContent
          side="bottom"
          className="flex h-[85vh] flex-col gap-0 rounded-t-2xl p-0"
        >
          <div className="mx-auto mt-2.5 h-1 w-9 shrink-0 rounded-full bg-border" />
          <SheetHeader className="sr-only">
            <SheetTitle>Keranjang belanja</SheetTitle>
          </SheetHeader>
          {cartBody}
        </SheetContent>
      </Sheet>

      <AlertDialog
        open={pendingRemoveLine !== null}
        onOpenChange={(open) => {
          if (!open) setPendingRemoveLine(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Hapus produk dari keranjang?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingRemoveLine
                ? `Hapus ${pendingRemoveLine.name} dari daftar transaksi saat ini.`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Batal</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                if (pendingRemoveLine) {
                  onRemoveLine(pendingRemoveLine.itemId);
                  setPendingRemoveLine(null);
                }
              }}
            >
              Hapus
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmClearOpen} onOpenChange={setConfirmClearOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Kosongkan keranjang?</AlertDialogTitle>
            <AlertDialogDescription>
              Seluruh item di keranjang saat ini akan dihapus.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Batal</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                onClearCart();
                setConfirmClearOpen(false);
              }}
            >
              Kosongkan
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}