/**
 * @file pos-payment-dialog.tsx
 * Modal pembayaran (checkout) POS yang otomatis tampil sebagai `Dialog` di desktop
 * dan `Sheet` bawah di perangkat mobile.
 *
 * Tanggung jawab utama:
 * - Memilih metode pembayaran aktif (tunai maupun non-tunai).
 * - Menyediakan saran pecahan uang pintar, input uang berpemisah ribuan dengan posisi kursor
 *   yang tetap stabil, serta perhitungan kembalian/kekurangan real-time untuk transaksi tunai.
 * - Menampilkan QRIS dinamis bernominal otomatis (jika payload EMVCo tersedia) atau gambar
 *   QRIS statis toko (jika tersedia dan aman), serta validasi nomor referensi untuk non-tunai.
 * - Mengirim transaksi ke `POST /api/sales` dengan `idempotencyKey` agar klik ganda atau
 *   retry jaringan tidak pernah mencatat transaksi duplikat.
 */
"use client";

import { AlertCircle, Loader2, QrCode } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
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
  buildDynamicQrisPayload,
  extractQrisMerchantInfo,
} from "@/lib/qris/emvco";
import {
  isSafeTenantQrisUrl,
  parseRupiahIntegerInput,
  type ApiErrorPayload,
  type PosCartLine,
  type PosPaymentMethod,
  type SerializedCheckoutSale,
} from "./pos-types";
import { useIsDesktopModal } from "./use-pos-viewport";

/**
 * Properti komponen {@link PosPaymentDialog}.
 */
interface PosPaymentDialogProps {
  /** Status terbuka/tertutupnya modal pembayaran. */
  open: boolean;
  /** Callback saat modal dibuka atau ditutup. */
  onOpenChange: (open: boolean) => void;
  /** ID outlet aktif tempat transaksi dicatat. */
  outletId: string;
  /** Kunci idempotensi UUIDv7 untuk mencegah pencatatan transaksi ganda saat retry. */
  idempotencyKey: string;
  /** Daftar item keranjang yang akan dikirim ke server. */
  cartLines: PosCartLine[];
  /** Total tagihan sementara hasil hitung klien (`clientTotal`). */
  totalAmount: number;
  /** Daftar metode pembayaran aktif milik tenant. */
  paymentMethods: PosPaymentMethod[];
  /** URL gambar QRIS statis toko opsional. */
  qrisImageUrl?: string | null;
  /** Payload string QRIS EMVCo statis opsional untuk merender QRIS Dinamis bernominal. */
  qrisPayload?: string | null;
  /** Callback saat server berhasil membuat transaksi baru. */
  onSaleCreated: (sale: SerializedCheckoutSale) => void;
}

/** Jumlah maksimum tombol saran nominal tunai selain tombol "Uang Pas". */
const SUGGESTION_LIMIT = 3;
/** Batas bawah kategori belanja kecil (< Rp10.000). */
const SMALL_TOTAL_THRESHOLD = 10_000;
/** Batas kategori belanja menengah (< Rp200.000). */
const MEDIUM_TOTAL_THRESHOLD = 200_000;
const STEP_FIVE_THOUSAND = 5_000;
const STEP_TEN_THOUSAND = 10_000;
const BILL_TWENTY_THOUSAND = 20_000;
const STEP_FIFTY_THOUSAND = 50_000;
const STEP_ONE_HUNDRED_THOUSAND = 100_000;
const STEP_FIVE_HUNDRED_THOUSAND = 500_000;
const STEP_ONE_MILLION = 1_000_000;

/** Formatter pemisah ribuan Rupiah tanpa simbol `Rp` untuk isi kotak input tunai. */
const CASH_INTEGER_FORMATTER = new Intl.NumberFormat("id-ID", {
  maximumFractionDigits: 0,
});

/**
 * Mengembalikan kelipatan `step` berikutnya yang nilainya benar-benar lebih besar dari `value`.
 * Contoh: `nextStrictMultiple(10000, 10000)` menghasilkan `20000`.
 *
 * @param value Nominal referensi saat ini.
 * @param step Ukuran pecahan kelipatan.
 * @returns Kelipatan bulat terdekat di atas `value`.
 */
function nextStrictMultiple(value: number, step: number): number {
  return Math.floor(value / step) * step + step;
}

/**
 * Menghitung hingga 3 saran nominal uang tunai yang umum diberikan pelanggan
 * di atas total tagihan (mengikuti pecahan Rupiah yang lazim dipakai di kasir UMKM).
 *
 * @param totalAmount Total tagihan dalam Rupiah bulat.
 * @returns Daftar maksimal 3 nominal unik terurut naik yang lebih besar dari `totalAmount`.
 */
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

/**
 * Memformat teks input nominal uang dengan menghapus karakter non-angka lalu
 * menambahkan pemisah ribuan lokal Indonesia (mis. `"50000"` -> `"50.000"`).
 *
 * @param rawValue Teks mentah dari input.
 * @returns String berpemisah ribuan, atau string kosong bila tidak ada digit.
 */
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

/**
 * Mencari indeks posisi kursor yang tepat setelah sejumlah digit tertentu
 * pada string yang sudah diberi tanda titik ribuan. Dipakai agar kursor tidak
 * melompat ke ujung kanan saat kasir mengedit angka di tengah input.
 *
 * @param formattedValue String nominal terformat (mis. `"100.000"`).
 * @param targetDigitCount Jumlah digit yang berada di sebelah kiri kursor sebelumnya.
 * @returns Indeks posisi kursor baru pada `formattedValue`.
 */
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

/**
 * Properti komponen internal {@link PaymentFormBody}.
 */
interface PaymentFormBodyProps {
  /** ID outlet tempat transaksi dibuat. */
  outletId: string;
  /** Kunci idempotensi UUIDv7 untuk dikirim bersama payload checkout. */
  idempotencyKey: string;
  /** Daftar baris keranjang saat checkout. */
  cartLines: PosCartLine[];
  /** Total tagihan yang dihitung klien (`clientTotal`). */
  totalAmount: number;
  /** Daftar metode pembayaran aktif. */
  paymentMethods: PosPaymentMethod[];
  /** URL gambar QRIS statis opsional. */
  qrisImageUrl?: string | null;
  /** Payload string QRIS EMVCo statis opsional untuk merender QRIS Dinamis bernominal. */
  qrisPayload?: string | null;
  /** Callback saat transaksi sukses disimpan di server. */
  onSaleCreated: (sale: SerializedCheckoutSale) => void;
  /** Callback saat server mengembalikan HTTP `401` (sesi berakhir). */
  onSessionExpired: () => void;
}

/**
 * Isi formulir pembayaran yang dipakai ulang oleh `Dialog` desktop maupun `Sheet` mobile.
 * Komponen ini diberi `key={idempotencyKey}` oleh parent agar seluruh state input otomatis
 * di-reset saat sesi checkout baru dibuka.
 *
 * @param props Payload keranjang, metode pembayaran, kunci idempotensi, dan callback hasil.
 * @returns Elemen `<form>` pembayaran (atau peringatan jika belum ada metode pembayaran).
 */
function PaymentFormBody({
  outletId,
  idempotencyKey,
  cartLines,
  totalAmount,
  paymentMethods,
  qrisImageUrl,
  qrisPayload,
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
  // Simpan pasangan payload+dataUrl agar gambar QR nominal lama tidak pernah tampil sekilas saat total berubah.
  const [dynamicQrState, setDynamicQrState] = useState<{
    payload: string;
    dataUrl: string;
  } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const cashInputRef = useRef<HTMLInputElement | null>(null);
  // Menyimpan jumlah digit di kiri kursor sementara agar posisi caret terjaga setelah format titik ribuan.
  const pendingCursorDigitsRef = useRef<number | null>(null);

  // `useLayoutEffect` dijalankan sebelum browser menggambar frame sehingga lompatan kursor tidak berkedip.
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
  // Tampilkan gambar QRIS statis hanya untuk metode non-tunai yang namanya mengandung "qris".
  const isQrisMethod = Boolean(
    selectedMethod && !isCash && /qris/i.test(selectedMethod.name),
  );
  const safeQrisUrl = isSafeTenantQrisUrl(qrisImageUrl)
    ? qrisImageUrl.trim()
    : null;
  const isQrisBroken = safeQrisUrl !== null && brokenQrisUrl === safeQrisUrl;
  const activeQrisUrl =
    safeQrisUrl !== null && !isQrisBroken ? safeQrisUrl : null;
  const dynamicQrisPayload = useMemo(() => {
    if (!isQrisMethod || !qrisPayload || totalAmount <= 0) {
      return null;
    }
    try {
      return buildDynamicQrisPayload(qrisPayload, totalAmount);
    } catch {
      return null;
    }
  }, [isQrisMethod, qrisPayload, totalAmount]);
  const qrisMerchant = useMemo(
    () =>
      dynamicQrisPayload ? extractQrisMerchantInfo(dynamicQrisPayload) : null,
    [dynamicQrisPayload],
  );

  useEffect(() => {
    if (!dynamicQrisPayload) {
      return;
    }

    let cancelled = false;

    void import("qrcode")
      .then(({ default: QRCode }) => {
        if (cancelled) {
          return null;
        }
        return QRCode.toDataURL(dynamicQrisPayload, {
          width: 280,
          margin: 2,
          errorCorrectionLevel: "M",
          color: { dark: "#121921", light: "#ffffff" },
        });
      })
      .then((dataUrl) => {
        if (!cancelled && dataUrl) {
          setDynamicQrState({ payload: dynamicQrisPayload, dataUrl });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDynamicQrState(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dynamicQrisPayload]);

  const activeDynamicQrDataUrl =
    dynamicQrisPayload !== null &&
    dynamicQrState?.payload === dynamicQrisPayload
      ? dynamicQrState.dataUrl
      : null;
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

  /**
   * Mengganti metode pembayaran aktif sekaligus membersihkan pesan error percobaan sebelumnya.
   *
   * @param nextMethodId ID metode pembayaran yang baru dipilih.
   */
  function handleMethodChange(nextMethodId: string) {
    setSelectedMethodId(nextMethodId);
    setSubmitError(null);
  }

  /**
   * Mengirim transaksi checkout ke `POST /api/sales`.
   * Payload menyertakan `idempotencyKey` agar retry akibat koneksi putus tidak menggandakan
   * penjualan, serta `clientTotal` agar server dapat mendeteksi selisih bila harga baru berubah.
   *
   * @param event Event submit form pembayaran.
   */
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
                  // Jika kasir mengedit di tengah teks, catat berapa digit yang ada sebelum kursor.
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
          {/* Area visual khusus QRIS: utamakan QRIS Dinamis bernominal, fallback ke QRIS Statis atau panduan unggah. */}
          {isQrisMethod ? (
            dynamicQrisPayload && activeDynamicQrDataUrl ? (
              <div className="rounded-xl border border-border bg-white p-3.5 text-center">
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Badge variant="success">QRIS Dinamis</Badge>
                  {qrisMerchant?.merchantName ? (
                    <span className="max-w-full truncate text-xs font-medium text-ink-secondary">
                      {qrisMerchant.merchantName}
                    </span>
                  ) : null}
                </div>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={activeDynamicQrDataUrl}
                  alt={`QRIS Dinamis nominal ${formatRupiah(totalAmount)}`}
                  width={240}
                  height={240}
                  decoding="async"
                  className="mx-auto mt-3 size-56 rounded-lg object-contain sm:size-60"
                />
                <p className="mt-3 text-sm font-medium text-ink-secondary">
                  Nominal otomatis:{" "}
                  <span className="font-mono font-bold tabular-nums text-foreground">
                    {formatRupiah(totalAmount)}
                  </span>
                </p>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  Pastikan notifikasi uang masuk di aplikasi merchant sebelum menekan Simpan pembayaran.
                </p>
              </div>
            ) : activeQrisUrl ? (
              <div className="rounded-xl border border-border bg-white p-3.5 text-center">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={activeQrisUrl}
                  alt="QRIS Statis toko"
                  width={224}
                  height={224}
                  decoding="async"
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

/**
 * Pembungkus responsif modal pembayaran POS (`Dialog` di desktop, `Sheet` bawah di mobile).
 *
 * @param props Konfigurasi checkout, daftar metode pembayaran, dan callback transaksi berhasil.
 * @returns Elemen dialog atau bottom sheet pembayaran.
 */
export function PosPaymentDialog({
  open,
  onOpenChange,
  outletId,
  idempotencyKey,
  cartLines,
  totalAmount,
  paymentMethods,
  qrisImageUrl,
  qrisPayload,
  onSaleCreated,
}: PosPaymentDialogProps) {
  const router = useRouter();
  const isDesktop = useIsDesktopModal();

  /**
   * Menutup dialog pembayaran saat sesi habis dan menampilkan toast persisten dengan
   * tombol "Masuk Kembali". Keranjang tetap aman karena tersimpan di `localStorage`.
   */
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
              qrisPayload={qrisPayload}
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
            qrisPayload={qrisPayload}
            onSaleCreated={onSaleCreated}
            onSessionExpired={handleSessionExpired}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}