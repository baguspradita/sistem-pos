/**
 * @file pos-cart-panel.tsx
 * Panel keranjang transaksi POS yang tampil sebagai sidebar kanan di desktop (`>= lg`)
 * dan sebagai bar ringkasan bawah + drawer `Sheet` di layar mobile/tablet.
 *
 * Tanggung jawab utama:
 * - Menampilkan daftar item di keranjang lengkap dengan harga satuan, sisa stok, dan subtotal.
 * - Mengelola input kuantitas bulat maupun desimal (mis. `1,5 kg`) dengan validasi inline
 *   dan tombol `+`/`-` bertahap.
 * - Memblokir transaksi saat modul shift aktif namun kasir belum membuka shift.
 * - Menyediakan dialog konfirmasi sebelum menghapus satu baris (ikon tempat sampah) atau
 *   mengosongkan seluruh keranjang.
 */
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

/**
 * Properti komponen {@link PosCartPanel}.
 */
interface PosCartPanelProps {
  /** Daftar baris produk yang sedang berada di keranjang. */
  lines: PosCartLine[];
  /** Status aktif modul buka/tutup shift pada tenant. */
  moduleShift: boolean;
  /** Menandai apakah kasir sudah memiliki shift terbuka di outlet aktif. */
  hasOpenShift: boolean;
  /** Status aktif modul pelacakan stok. */
  moduleStock: boolean;
  /** Mengubah kuantitas baris dengan selisih bilangan bulat (`+1` atau `-1`). */
  onStepLine: (itemId: string, deltaWhole: number) => void;
  /** Menetapkan kuantitas baru pada baris dalam format string desimal 3 digit. */
  onSetLineQuantity: (itemId: string, nextQuantity: string) => void;
  /** Menghapus baris item secara permanen (dipakai dialog konfirmasi). */
  onRemoveLine: (itemId: string) => void;
  /** Penghapusan cepat opsional (mis. dengan toast "Urungkan" saat jumlah dikurangi hingga nol). */
  onQuickRemoveLine?: (line: PosCartLine) => void;
  /** Mengosongkan seluruh isi keranjang. */
  onClearCart: () => void;
  /** Membuka dialog pembayaran (checkout). */
  onCheckout: () => void;
  /** Membuka dialog pembukaan shift kasir. */
  onOpenShift: () => void;
  /** Mengarahkan fokus kembali ke kolom pencarian produk. */
  onFocusSearch: () => void;
  /** Status terbuka/tertutup drawer keranjang versi mobile. */
  mobileSheetOpen: boolean;
  /** Callback perubahan status drawer keranjang versi mobile. */
  onMobileSheetOpenChange: (open: boolean) => void;
}

/** Langkah pengurangan halus untuk item desimal saat kuantitas sudah di bawah 1 (`0,1` unit = `100` millis). */
const DECIMAL_STEP_MILLIS = 100;
/** Pola teks bernilai nol (mis. `"0"`, `"0,0"`, `"0.000"`) yang memicu penghapusan baris. */
const ZERO_QUANTITY_PATTERN = /^0+([.,]0+)?$/;
/** Pola angka desimal untuk mendeteksi pecahan yang tidak diizinkan pada satuan bulat. */
const DECIMAL_NUMBER_PATTERN = /^\d+\.\d+$/;
/** Pola angka dengan lebih dari 3 digit di belakang koma (melebihi presisi millis). */
const EXCESS_DECIMAL_PATTERN = /^\d+\.\d{4,}$/;
/** Pola angka negatif untuk menampilkan pesan validasi yang spesifik. */
const NEGATIVE_NUMBER_PATTERN = /^-\d/;

/**
 * Menghasilkan pesan error validasi bahasa Indonesia yang sesuai dengan kesalahan ketik kasir.
 *
 * @param trimmedValue Teks input setelah `.trim()`.
 * @param allowDecimal Apakah item mengizinkan angka desimal.
 * @returns Pesan kesalahan singkat siap tampil di bawah baris keranjang.
 */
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

/**
 * Properti komponen internal {@link CartQuantityInput}.
 */
interface CartQuantityInputProps {
  /** Baris keranjang yang sedang diedit kuantitasnya. */
  line: PosCartLine;
  /** ID elemen pesan error untuk dihubungkan lewat `aria-describedby`. */
  errorId: string;
  /** Menandai apakah input sedang berada dalam kondisi tidak valid. */
  hasError: boolean;
  /** Callback untuk memperbarui atau menghapus pesan error pada baris induk. */
  onErrorChange: (message: string | null) => void;
  /** Callback untuk menyimpan kuantitas valid ke state keranjang utama. */
  onCommitQuantity: (itemId: string, nextQuantity: string) => void;
  /** Callback saat kasir mengetik `0` agar baris langsung dihapus. */
  onRequestRemove: () => void;
}

/**
 * Input jumlah per baris yang memisahkan mode teks draf saat mengetik (`isEditing`)
 * dari nilai terformat saat tidak fokus, sehingga kasir bebas mengetik `"0,"` atau `"1.25"`
 * tanpa terpotong oleh format ulang otomatis di setiap ketukan tombol.
 *
 * @param props Data baris keranjang dan handler commit/validasi.
 * @returns Elemen `<Input>` teks yang adaptif (`inputMode` numerik atau desimal).
 */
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

  /**
   * Memvalidasi dan mengonfirmasi nilai draf ketika kasir keluar dari kolom input.
   * Nilai kosong membatalkan edit tanpa mengubah keranjang, sedangkan nilai `0` menghapus baris.
   *
   * @param rawValue Nilai mentah di dalam input saat `onBlur`.
   */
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

  /**
   * `Enter` menyimpan perubahan (dengan memicu `blur`), sedangkan `Escape` membatalkan draf edit.
   *
   * @param event Event keyboard pada kolom kuantitas.
   */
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

/**
 * Properti komponen internal {@link CartLineRow}.
 */
interface CartLineRowProps {
  /** Data satu baris produk dalam keranjang. */
  line: PosCartLine;
  /** Menandai apakah catatan sisa stok perlu ditampilkan. */
  moduleStock: boolean;
  /** Callback tambah/kurang bilangan bulat. */
  onStepLine: (itemId: string, deltaWhole: number) => void;
  /** Callback set kuantitas langsung dari input teks. */
  onSetLineQuantity: (itemId: string, nextQuantity: string) => void;
  /** Callback tombol minus dengan aturan langkah desimal/bulat. */
  onDecrementLine: (line: PosCartLine) => void;
  /** Callback hapus cepat tanpa dialog (dipakai ketika jumlah menjadi 0). */
  onQuickRemove: (line: PosCartLine) => void;
  /** Callback untuk membuka dialog konfirmasi hapus satu baris. */
  onRequestConfirmRemove: (line: PosCartLine) => void;
}

/**
 * Menampilkan satu baris produk di keranjang beserta subtotal, kontrol jumlah, dan validasi inline.
 *
 * @param props Data baris dan seluruh aksi manipulasi kuantitas/hapus.
 * @returns Elemen baris keranjang.
 */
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

/**
 * Menyusun label ringkasan jumlah isi keranjang:
 * bila seluruh item berupa satuan bulat, tampilkan total unit (mis. `"5 item"`);
 * bila ada item desimal (mis. kg/liter), tampilkan jumlah baris (mis. `"3 baris"`)
 * agar tidak menjumlahkan satuan yang berbeda makna secara menyesatkan.
 *
 * @param lines Daftar baris keranjang saat ini.
 * @returns Label jumlah ringkas untuk header dan footer keranjang.
 */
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

/**
 * Komponen panel keranjang belanja POS yang adaptif antara sidebar desktop dan bottom sheet mobile.
 *
 * @param props Daftar baris keranjang, status shift/stok, dan seluruh callback aksi keranjang.
 * @returns Sidebar desktop, bar total mobile, sheet keranjang mobile, serta dialog konfirmasi hapus.
 */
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

  /**
   * Menghapus satu baris secara cepat (menggunakan toast "Urungkan" bila disediakan parent).
   *
   * @param line Baris produk yang akan dihapus.
   */
  function handleQuickRemove(line: PosCartLine) {
    if (onQuickRemoveLine) {
      onQuickRemoveLine(line);
      return;
    }
    onRemoveLine(line.itemId);
  }

  /**
   * Menangani tombol kurangi (`-`) dengan aturan ramah kasir:
   * - Item desimal > 1 unit: kurangi 1 unit penuh (`-1`).
   * - Item desimal <= 1 unit dan > 0,1: kurangi bertahap `0,1` unit (`DECIMAL_STEP_MILLIS`).
   * - Item bulat <= 1 unit atau item desimal <= 0,1: hapus baris dari keranjang.
   *
   * @param line Baris produk yang sedang dikurangi jumlahnya.
   */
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
          {lines.length === 0 || shiftBlocked ? "Bayar" : "BAYAR"}
        </Button>
      </div>
    </div>
  );

  return (
    <>
      {/* Sidebar keranjang tetap di sisi kanan pada layar desktop (>= lg). */}
      <aside
        aria-label="Panel keranjang"
        className="hidden lg:flex lg:w-[420px] lg:shrink-0 lg:flex-col lg:border-l lg:border-border lg:bg-card"
      >
        {cartBody}
      </aside>

      {/* Bar ringkasan menempel di bawah layar untuk mobile/tablet sebelum drawer dibuka. */}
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

      {/* Dialog konfirmasi hapus satu item ketika kasir menekan ikon tempat sampah. */}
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