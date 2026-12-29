/**
 * @file Komponen halaman Manajemen Stok Barang (`/dashboard/stock`).
 *
 * File ini adalah **Client Component** (`"use client"`) yang menampilkan dua tab:
 * - **Level Stok**: saldo stok saat ini tiap barang berpelacak stok beserta pencarian debounced.
 * - **Riwayat Mutasi**: buku besar (ledger) seluruh perubahan stok (barang masuk,
 *   penyesuaian manual, penjualan, dan retur pembatalan/void).
 *
 * Endpoint API yang digunakan:
 * - `GET /api/stock?outletId=...&search=...`: memuat ulang level stok dan ledger.
 * - `POST /api/stock/adjust`: mencatat mutasi `purchase_in` (restok positif) atau
 *   `adjustment` (penyesuaian opname tambah/kurang).
 *
 * Konvensi umpan balik pengguna:
 * - Peringatan akses outlet, status `moduleStock` nonaktif, error load, dan error form
 *   modal ditampilkan sebagai `<Alert>` inline.
 * - Konfirmasi sukses pencatatan mutasi stok memakai `toast.success(...)`.
 */
"use client";

import {
  AlertCircle,
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Boxes,
  CheckCircle2,
  History,
  Loader2,
  PackageMinus,
  PackagePlus,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShoppingBag,
  SlidersHorizontal,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type {
  StockLedgerType,
  StockReferenceType,
  TenantTimezone,
} from "@/db/schema.mysql";
import {
  LOW_STOCK_THRESHOLD_MILLIS,
  SEARCH_DEBOUNCE_MS,
} from "@/lib/constants/limits";
import {
  computeStockAfterDelta,
  isSignedWholeQuantity,
  quantityToMillis,
  signedQuantityToMillis,
} from "@/lib/money";
import {
  adjustStockSchema,
  type StockAdjustmentType,
} from "@/lib/validators/stock";
import {
  formatDateTimeInTimezone,
  type ApiErrorPayload,
} from "./catalog-types";

/**
 * Opsi outlet untuk pemilih cabang di halaman Manajemen Stok.
 */
export interface StockOutletOption {
  /** ID unik outlet. */
  id: string;
  /** Nama outlet yang tampil di dropdown. */
  name: string;
}

/**
 * Ringkasan saldo stok satu barang di outlet tertentu.
 */
export interface SerializedStockItem {
  /** ID item katalog. */
  itemId: string;
  /** Nama item barang. */
  name: string;
  /** Kode SKU item, bila ada. */
  sku: string | null;
  /** Kode barcode item, bila ada. */
  barcode: string | null;
  /** Nama kategori item, atau `null` jika tidak berkategori. */
  categoryName: string | null;
  /** ID satuan dasar item. */
  unitId: string;
  /** Nama lengkap satuan (mis. Kilogram, Buah). */
  unitName: string;
  /** Singkatan satuan (mis. kg, pcs). */
  unitSymbol: string;
  /** Jika `false`, mutasi stok wajib berupa bilangan bulat tanpa desimal. */
  unitAllowDecimal: boolean;
  /** Kuantitas stok sebagai string desimal untuk menjaga presisi milidetail (3 digit). */
  quantity: string;
  /** Waktu pembaruan stok terakhir (string ISO), atau `null` jika belum pernah berubah. */
  updatedAt: string | null;
}

/**
 * Satu baris catatan riwayat mutasi stok (ledger) yang bersifat historis dan permanen.
 */
export interface SerializedStockLedgerEntry {
  /** ID unik baris ledger. */
  id: string;
  /** ID item barang yang stoknya berubah. */
  itemId: string;
  /** Nama barang pada riwayat mutasi. */
  itemName: string;
  /** Simbol satuan barang. */
  unitSymbol: string;
  /** Penanda apakah satuan mendukung angka desimal. */
  unitAllowDecimal: boolean;
  /** Jenis mutasi (`purchase_in`, `adjustment`, `void_return`, atau `sale`). */
  type: StockLedgerType;
  /** Selisih perubahan stok bertanda (`+` masuk, `-` keluar) sebagai string desimal. */
  quantityDelta: string;
  /** Saldo akhir setelah mutasi selesai diterapkan. */
  quantityAfter: string;
  /** Catatan alasan mutasi manual, bila ada. */
  reason: string | null;
  /** Jenis dokumen referensi pemicu mutasi (mis. sale, manual). */
  referenceType: StockReferenceType;
  /** ID record referensi terkait, bila ada. */
  referenceId: string | null;
  /** ID pengguna pelaku mutasi, atau `null` jika dijalankan sistem. */
  createdBy: string | null;
  /** Nama pengguna pelaku mutasi untuk ditampilkan di tabel. */
  actorName: string | null;
  /** Waktu pencatatan mutasi dalam format string ISO. */
  createdAt: string;
}

/**
 * Props awal untuk komponen `StockManagement` dari Server Component.
 */
export interface StockManagementProps {
  /** Daftar outlet yang boleh diakses pengguna. */
  outlets: StockOutletOption[];
  /** ID outlet aktif saat halaman pertama dibuka. */
  initialOutletId: string;
  /** Daftar awal saldo stok barang hasil query server. */
  initialItems: SerializedStockItem[];
  /** Daftar awal riwayat mutasi stok hasil query server. */
  initialLedger: SerializedStockLedgerEntry[];
  /** Status aktif modul pelacakan stok otomatis saat checkout di Pengaturan Usaha. */
  moduleStock: boolean;
  /** Zona waktu usaha untuk memformat stempel waktu ledger. */
  timezone: TenantTimezone;
}

// Formatter lokal Indonesia khusus bagian bilangan bulat agar pemisah ribuan berupa titik.
const WHOLE_NUMBER_FORMATTER = new Intl.NumberFormat("id-ID", {
  maximumFractionDigits: 0,
});

/**
 * Memformat string angka kuantitas ke gaya Indonesia (titik ribuan, koma desimal).
 * Dikerjakan berbasis string agar presisi desimal hingga 3 angka di belakang koma tetap terjaga.
 *
 * @param rawQuantity Nilai kuantitas mentah dalam bentuk string (mis. `"1250.500"`).
 * @param allowDecimal Jika `false`, bagian pecahan disembunyikan.
 * @returns Teks angka terformat (mis. `"1.250,5"` atau `"1.250"`).
 */
function formatDecimalQuantity(
  rawQuantity: string,
  allowDecimal: boolean,
): string {
  const trimmed = rawQuantity.trim();
  const isNegative = trimmed.startsWith("-");
  const unsigned =
    isNegative || trimmed.startsWith("+") ? trimmed.slice(1) : trimmed;
  const [wholePart = "0", fracPart = ""] = unsigned.split(".");
  const parsedWhole = /^\d+$/.test(wholePart)
    ? Number.parseInt(wholePart, 10)
    : 0;
  const formattedWhole = WHOLE_NUMBER_FORMATTER.format(
    Number.isSafeInteger(parsedWhole) ? parsedWhole : 0,
  );

  if (!allowDecimal) {
    return isNegative && formattedWhole !== "0"
      ? `-${formattedWhole}`
      : formattedWhole;
  }

  const trimmedFrac = fracPart.replace(/0+$/, "");
  const combined =
    trimmedFrac.length > 0
      ? `${formattedWhole},${trimmedFrac}`
      : formattedWhole;

  return isNegative && combined !== "0" ? `-${combined}` : combined;
}

/**
 * Memformat delta perubahan stok dengan tanda eksplisit `+` untuk penambahan dan `-` untuk pengurangan.
 *
 * @param rawDelta Nilai selisih kuantitas dari ledger.
 * @param allowDecimal Penanda apakah satuan mendukung angka desimal.
 * @returns Teks bertanda serta flag `isPositive` dan `isNegative` untuk pewarnaan UI.
 */
function formatSignedDelta(
  rawDelta: string,
  allowDecimal: boolean,
): { text: string; isPositive: boolean; isNegative: boolean } {
  const trimmed = rawDelta.trim();
  const isNegative = trimmed.startsWith("-");
  const formatted = formatDecimalQuantity(trimmed, allowDecimal);
  if (isNegative) {
    return { text: formatted, isPositive: false, isNegative: true };
  }
  const unsigned = trimmed.startsWith("+") ? trimmed.slice(1) : trimmed;
  const isZero = unsigned === "0" || unsigned === "0.000";
  return {
    text: isZero ? formatted : `+${formatted}`,
    isPositive: !isZero,
    isNegative: false,
  };
}

/**
 * Menentukan label dan status warna stok (Habis, Menipis, Tersedia).
 * Konversi memakai `quantityToMillis` (integer seperseribu) untuk menghindari galat floating-point.
 *
 * @param quantity String kuantitas stok saat ini.
 * @returns Objek label dan variasi status stok.
 */
function getStockStatusInfo(quantity: string): {
  label: string;
  variant: "empty" | "low" | "ok";
} {
  let millis = 0;
  try {
    millis = quantityToMillis(quantity);
  } catch {
    millis = 0;
  }

  if (millis <= 0) {
    return { label: "Habis", variant: "empty" };
  }
  if (millis <= LOW_STOCK_THRESHOLD_MILLIS) {
    return { label: "Menipis", variant: "low" };
  }
  return { label: "Tersedia", variant: "ok" };
}

/**
 * Memetakan jenis mutasi ledger ke label bahasa Indonesia, warna badge, dan ikon Lucide.
 *
 * @param type Kode jenis mutasi stok.
 * @returns Metadata tampilan badge untuk baris ledger.
 */
function getLedgerTypeMeta(type: StockLedgerType): {
  label: string;
  variant: "success" | "info" | "warning" | "neutral";
  icon: ReactNode;
} {
  switch (type) {
    case "purchase_in":
      return {
        label: "Barang Masuk",
        variant: "success",
        icon: <ArrowDownLeft className="size-3" strokeWidth={1.75} />,
      };
    case "adjustment":
      return {
        label: "Penyesuaian",
        variant: "info",
        icon: <SlidersHorizontal className="size-3" strokeWidth={1.75} />,
      };
    case "void_return":
      return {
        label: "Retur Batal",
        variant: "warning",
        icon: <RotateCcw className="size-3" strokeWidth={1.75} />,
      };
    case "sale":
      return {
        label: "Penjualan",
        variant: "neutral",
        icon: <ShoppingBag className="size-3" strokeWidth={1.75} />,
      };
  }
}

/**
 * Menyusun URL `GET /api/stock` dengan parameter `outletId` dan `search` yang sudah di-encode.
 *
 * @param outletId ID outlet yang sedang dilihat.
 * @param search Kata kunci pencarian nama barang, SKU, atau barcode.
 * @returns Path URL `/api/stock` lengkap dengan query string bila ada.
 */
function buildStockQueryUrl(outletId: string, search: string): string {
  const params = new URLSearchParams();
  if (outletId) {
    params.set("outletId", outletId);
  }
  const trimmedSearch = search.trim();
  if (trimmedSearch.length > 0) {
    params.set("search", trimmedSearch);
  }
  const query = params.toString();
  return query ? `/api/stock?${query}` : "/api/stock";
}

/**
 * Mengubah daftar error Zod menjadi objek error per field agar bisa dirender tepat di bawah input.
 *
 * @param issues Daftar isu hasil validasi `safeParse`.
 * @returns Dictionary array pesan error berdasarkan nama field.
 */
function mapZodIssuesToFieldErrors(
  issues: ReadonlyArray<{ path: readonly PropertyKey[]; message: string }>,
): Record<string, string[]> {
  const details: Record<string, string[]> = {};
  for (const issue of issues) {
    const key = issue.path.length > 0 ? String(issue.path[0]) : "_form";
    if (!details[key]) {
      details[key] = [];
    }
    details[key].push(issue.message);
  }
  return details;
}
/**
 * Props untuk wrapper modal `StockAdjustDialog`.
 */
interface StockAdjustDialogProps {
  /** Status buka/tutup modal mutasi stok. */
  open: boolean;
  /** Callback buka/tutup modal. */
  onOpenChange: (open: boolean) => void;
  /** ID outlet tujuan mutasi. */
  outletId: string;
  /** Daftar item barang yang tersedia untuk dipilih. */
  items: SerializedStockItem[];
  /** ID barang awal saat modal dibuka dari baris tabel tertentu. */
  initialItemId: string;
  /** Jenis mutasi awal (`purchase_in` atau `adjustment`). */
  initialType: StockAdjustmentType;
  /** Jika `true`, dropdown barang dikunci ke item baris yang diklik. */
  lockItemSelection: boolean;
  /** Callback setelah mutasi berhasil tersimpan di server. */
  onSaved: () => void;
}

/**
 * Isi form pencatatan mutasi stok (`purchase_in` vs `adjustment`).
 *
 * Perbedaan perilaku kedua jenis mutasi:
 * - `purchase_in` (Barang Masuk/Restok): arah selalu penambahan positif, tombol arah disembunyikan.
 * - `adjustment` (Penyesuaian Manual/Opname): menampilkan pilihan Tambah (+) atau Kurangi (-).
 *
 * @param props Konfigurasi outlet, item, jenis mutasi awal, dan callback simpan/tutup.
 * @returns Elemen `<form>` mutasi stok dengan pratinjau saldo akhir secara langsung.
 */
function StockAdjustFormBody({
  outletId,
  items,
  initialItemId,
  initialType,
  lockItemSelection,
  onClose,
  onSaved,
}: {
  outletId: string;
  items: SerializedStockItem[];
  initialItemId: string;
  initialType: StockAdjustmentType;
  lockItemSelection: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [itemId, setItemId] = useState(initialItemId || items[0]?.itemId || "");
  const [type, setType] = useState<StockAdjustmentType>(initialType);
  const [direction, setDirection] = useState<"increase" | "decrease">(
    "increase",
  );
  const [quantityInput, setQuantityInput] = useState("");
  const [reason, setReason] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});

  const selectedItem = useMemo(
    () => items.find((item) => item.itemId === itemId) ?? null,
    [itemId, items],
  );

  // Menormalisasi string delta berdasarkan jenis mutasi:
  // `purchase_in` selalu dikirim apa adanya (positif), sedangkan `adjustment`
  // menambahkan awalan `-` bila pengguna memilih mode "Kurangi (-)" tanpa tanda sendiri.
  const normalizedCandidateDelta = useMemo(() => {
    const trimmed = quantityInput.trim();
    if (trimmed.length === 0) {
      return "";
    }
    if (type === "purchase_in") {
      return trimmed;
    }
    if (trimmed.startsWith("+") || trimmed.startsWith("-")) {
      return trimmed;
    }
    return direction === "decrease" ? `-${trimmed}` : trimmed;
  }, [direction, quantityInput, type]);

  // Hitung pratinjau saldo akhir memakai integer milidetail (`computeStockAfterDelta`)
  // agar bebas bug pembulatan float (mis. `0.1 + 0.2`) sekaligus mendeteksi stok negatif
  // atau desimal ilegal lebih awal sebelum tombol Simpan ditekan.
  const previewResult = useMemo<
    | { kind: "ok"; quantityAfter: string }
    | { kind: "error"; error: string }
    | null
  >(() => {
    if (!selectedItem || normalizedCandidateDelta.length === 0) {
      return null;
    }
    if (!/^[+-]?\d+(\.\d{1,3})?$/.test(normalizedCandidateDelta)) {
      return null;
    }
    try {
      const deltaMillis = signedQuantityToMillis(normalizedCandidateDelta);
      if (deltaMillis === 0) {
        return null;
      }
      if (type === "purchase_in" && deltaMillis < 0) {
        return null;
      }
      if (
        !selectedItem.unitAllowDecimal &&
        !isSignedWholeQuantity(normalizedCandidateDelta)
      ) {
        return {
          kind: "error",
          error: `Satuan ${selectedItem.unitName} hanya mendukung bilangan bulat.`,
        };
      }
      const computed = computeStockAfterDelta(
        selectedItem.quantity,
        normalizedCandidateDelta,
      );
      if (computed.afterMillis < 0 || computed.quantityAfter === null) {
        return {
          kind: "error",
          error: "Jumlah pengurangan melebihi stok yang tersedia saat ini.",
        };
      }
      return {
        kind: "ok",
        quantityAfter: computed.quantityAfter,
      };
    } catch {
      return null;
    }
  }, [normalizedCandidateDelta, selectedItem, type]);

  /**
   * Memvalidasi mutasi stok dengan Zod dan aturan desimal satuan, lalu mengirim `POST /api/stock/adjust`.
   *
   * @param event Event submit form HTML.
   */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;

    setFormError(null);
    setFieldErrors({});

    if (!selectedItem) {
      setFieldErrors({ itemId: ["Pilih barang terlebih dahulu."] });
      return;
    }

    const validation = adjustStockSchema.safeParse({
      outletId: outletId || undefined,
      itemId: selectedItem.itemId,
      type,
      quantityDelta: normalizedCandidateDelta,
      reason,
    });

    if (!validation.success) {
      setFieldErrors(mapZodIssuesToFieldErrors(validation.error.issues));
      setFormError(
        validation.error.issues[0]?.message ??
          "Periksa kembali data mutasi stok Anda.",
      );
      return;
    }

    if (
      !selectedItem.unitAllowDecimal &&
      !isSignedWholeQuantity(validation.data.quantityDelta)
    ) {
      const message = `Item ${selectedItem.name} tidak boleh menggunakan kuantitas desimal.`;
      setFieldErrors({ quantityDelta: [message] });
      setFormError(message);
      return;
    }

    setIsSubmitting(true);
    try {
      const response = await fetch("/api/stock/adjust", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validation.data),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        adjustment?: {
          itemName: string;
          quantityAfter: string;
          unitSymbol: string;
        };
      } & ApiErrorPayload;

      if (!response.ok || !payload.adjustment) {
        setFormError(payload.error ?? "Gagal menyimpan mutasi stok.");
        if (payload.details) {
          setFieldErrors(payload.details);
        }
        return;
      }

      const formattedAfter = formatDecimalQuantity(
        payload.adjustment.quantityAfter,
        selectedItem.unitAllowDecimal,
      );
      toast.success(
        `Stok ${payload.adjustment.itemName} diperbarui menjadi ${formattedAfter} ${payload.adjustment.unitSymbol}.`,
      );
      onSaved();
      onClose();
    } catch {
      setFormError("Tidak dapat terhubung ke server.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {formError ? (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Mutasi stok gagal</AlertTitle>
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-1.5">
        <Label htmlFor="stock-item">Barang</Label>
        <Select
          value={itemId}
          onValueChange={setItemId}
          disabled={lockItemSelection || items.length === 0}
        >
          <SelectTrigger id="stock-item" className="w-full">
            <SelectValue placeholder="Pilih barang" />
          </SelectTrigger>
          <SelectContent>
            {items.map((item) => (
              <SelectItem key={item.itemId} value={item.itemId}>
                {item.name} (
                {formatDecimalQuantity(item.quantity, item.unitAllowDecimal)}{" "}
                {item.unitSymbol})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {fieldErrors.itemId?.[0] ? (
          <p className="text-xs text-destructive">{fieldErrors.itemId[0]}</p>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="stock-type">Jenis Mutasi</Label>
        <Select
          value={type}
          onValueChange={(value) => {
            const nextType = value as StockAdjustmentType;
            setType(nextType);
            // Saat berpindah ke `purchase_in`, kembalikan arah ke penambahan agar tidak ada sisa state `decrease`.
            if (nextType === "purchase_in") {
              setDirection("increase");
            }
          }}
        >
          <SelectTrigger id="stock-type" className="w-full">
            <SelectValue placeholder="Pilih jenis mutasi" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="purchase_in">
              Barang Masuk (Pembelian / Restok)
            </SelectItem>
            <SelectItem value="adjustment">
              Penyesuaian Manual (Opname / Koreksi)
            </SelectItem>
          </SelectContent>
        </Select>
        {fieldErrors.type?.[0] ? (
          <p className="text-xs text-destructive">{fieldErrors.type[0]}</p>
        ) : null}
      </div>

      {/* Pilihan arah (+ / -) hanya relevan untuk penyesuaian manual, bukan barang masuk */}
      {type === "adjustment" ? (
        <div className="space-y-1.5">
          <span className="block text-sm font-medium text-foreground">
            Arah Penyesuaian
          </span>
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant={direction === "increase" ? "default" : "outline"}
              className="min-h-11"
              onClick={() => setDirection("increase")}
            >
              <PackagePlus className="h-4 w-4" />
              <span>Tambah (+)</span>
            </Button>
            <Button
              type="button"
              variant={direction === "decrease" ? "destructive" : "outline"}
              className="min-h-11"
              onClick={() => setDirection("decrease")}
            >
              <PackageMinus className="h-4 w-4" />
              <span>Kurangi (-)</span>
            </Button>
          </div>
        </div>
      ) : null}

      <div className="space-y-1.5">
        <Label htmlFor="stock-quantity">
          Jumlah {selectedItem ? `(${selectedItem.unitSymbol})` : ""}
        </Label>
        <Input
          id="stock-quantity"
          type="text"
          inputMode={selectedItem?.unitAllowDecimal ? "decimal" : "numeric"}
          value={quantityInput}
          onChange={(event) => setQuantityInput(event.target.value)}
          placeholder={
            selectedItem?.unitAllowDecimal
              ? "Contoh: 2.5 atau 10"
              : "Contoh: 10"
          }
          aria-invalid={Boolean(fieldErrors.quantityDelta?.[0])}
          required
        />
        {selectedItem ? (
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>
              Stok saat ini:{" "}
              <strong className="font-semibold text-foreground tabular-nums">
                {formatDecimalQuantity(
                  selectedItem.quantity,
                  selectedItem.unitAllowDecimal,
                )}{" "}
                {selectedItem.unitSymbol}
              </strong>
            </span>
            <span>
              {selectedItem.unitAllowDecimal
                ? "Mendukung desimal (maks. 3 angka di belakang koma)."
                : `Satuan ${selectedItem.unitName} hanya bilangan bulat.`}
            </span>
          </div>
        ) : null}
        {previewResult?.kind === "ok" ? (
          <p className="text-xs font-medium text-emerald-700 tabular-nums">
            Perkiraan stok setelah mutasi:{" "}
            {formatDecimalQuantity(
              previewResult.quantityAfter,
              selectedItem?.unitAllowDecimal ?? false,
            )}{" "}
            {selectedItem?.unitSymbol}
          </p>
        ) : null}
        {previewResult?.kind === "error" ? (
          <p className="text-xs font-medium text-destructive">
            {previewResult.error}
          </p>
        ) : null}
        {fieldErrors.quantityDelta?.[0] ? (
          <p className="text-xs text-destructive">
            {fieldErrors.quantityDelta[0]}
          </p>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="stock-reason">Alasan</Label>
        <Input
          id="stock-reason"
          type="text"
          maxLength={255}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          placeholder={
            type === "purchase_in"
              ? "Contoh: Pembelian stok dari supplier pagi"
              : "Contoh: Koreksi selisih stok opname"
          }
          aria-invalid={Boolean(fieldErrors.reason?.[0])}
          required
        />
        {fieldErrors.reason?.[0] ? (
          <p className="text-xs text-destructive">{fieldErrors.reason[0]}</p>
        ) : null}
      </div>

      <DialogFooter className="pt-2">
        <Button
          type="button"
          variant="outline"
          onClick={onClose}
          disabled={isSubmitting}
        >
          Batal
        </Button>
        <Button type="submit" disabled={isSubmitting || !selectedItem}>
          {isSubmitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Menyimpan...</span>
            </>
          ) : (
            <>
              <Plus className="h-4 w-4" />
              <span>Simpan Mutasi</span>
            </>
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * Wrapper modal pencatatan barang masuk dan penyesuaian stok manual.
 *
 * @param props Status buka dialog, outlet, daftar barang, jenis mutasi, dan callback simpan.
 * @returns Elemen `Dialog` yang me-reset form otomatis lewat `key` saat item/jenis berubah.
 */
function StockAdjustDialog({
  open,
  onOpenChange,
  outletId,
  items,
  initialItemId,
  initialType,
  lockItemSelection,
  onSaved,
}: StockAdjustDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {initialType === "purchase_in"
              ? "Catat Barang Masuk"
              : "Penyesuaian Stok Manual"}
          </DialogTitle>
          <DialogDescription>
            Setiap mutasi stok tercatat permanen pada riwayat mutasi outlet dan
            log audit.
          </DialogDescription>
        </DialogHeader>

        {/* `key` gabungan membuat ulang state form saat outlet, item, atau jenis mutasi berganti */}
        {open ? (
          <StockAdjustFormBody
            key={`${outletId}-${initialItemId}-${initialType}`}
            outletId={outletId}
            items={items}
            initialItemId={initialItemId}
            initialType={initialType}
            lockItemSelection={lockItemSelection}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
/**
 * Komponen utama halaman Manajemen Stok Barang dengan tab Level Stok, tab Riwayat Mutasi,
 * filter outlet, pencarian debounced, dan dialog barang masuk / penyesuaian manual.
 *
 * @param props Data outlet, stok awal, ledger awal, status `moduleStock`, dan zona waktu usaha.
 * @returns Tampilan lengkap halaman manajemen stok.
 */
export function StockManagement({
  outlets,
  initialOutletId,
  initialItems,
  initialLedger,
  moduleStock,
  timezone,
}: StockManagementProps) {
  const router = useRouter();

  const [selectedOutletId, setSelectedOutletId] = useState(initialOutletId);
  const [items, setItems] = useState<SerializedStockItem[]>(initialItems);
  const [ledger, setLedger] =
    useState<SerializedStockLedgerEntry[]>(initialLedger);

  const [search, setSearch] = useState("");
  const [activeTab, setActiveTab] = useState<"levels" | "ledger">("levels");
  const [isLoading, setIsLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const [dialogState, setDialogState] = useState<{
    open: boolean;
    itemId: string;
    type: StockAdjustmentType;
    lockItem: boolean;
  }>({
    open: false,
    itemId: initialItems[0]?.itemId ?? "",
    type: "purchase_in",
    lockItem: false,
  });

  // `hasInteractedRef` mencegah fetch ganda saat mount awal karena data sudah dikirim dari SSR.
  const hasInteractedRef = useRef(false);
  const appliedSearchRef = useRef("");
  const abortControllerRef = useRef<AbortController | null>(null);

  /**
   * Mengambil saldo stok dan riwayat mutasi terbaru dari `GET /api/stock`.
   *
   * @param outletId ID outlet yang dipilih.
   * @param searchQuery Kata kunci filter barang.
   * @param signal Opsional `AbortSignal` untuk membatalkan request usang.
   */
  const fetchOverview = useCallback(
    async (outletId: string, searchQuery: string, signal?: AbortSignal) => {
      if (!outletId) return;
      setIsLoading(true);
      setFetchError(null);

      try {
        const response = await fetch(
          buildStockQueryUrl(outletId, searchQuery),
          { signal },
        );
        const payload = (await response.json().catch(() => ({}))) as {
          outletId?: string;
          items?: SerializedStockItem[];
          ledger?: SerializedStockLedgerEntry[];
        } & ApiErrorPayload;

        if (!response.ok || !payload.items || !payload.ledger) {
          setFetchError(payload.error ?? "Gagal memuat data stok outlet.");
          return;
        }

        setItems(payload.items);
        setLedger(payload.ledger);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setFetchError("Tidak dapat terhubung ke server.");
      } finally {
        if (!signal?.aborted) {
          setIsLoading(false);
        }
      }
    },
    [],
  );

  /**
   * Memuat ulang tampilan stok sesuai outlet dan kata kunci pencarian aktif sambil
   * membatalkan request sebelumnya yang mungkin masih berjalan.
   */
  const reloadCurrentOverview = useCallback(async () => {
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    await fetchOverview(selectedOutletId, search, controller.signal);
  }, [fetchOverview, search, selectedOutletId]);

  // Efek debounce pencarian dan perpindahan outlet:
  // Menunda request selama `SEARCH_DEBOUNCE_MS` saat pengguna mengetik kata kunci baru,
  // namun langsung fetch tanpa jeda ketika mengganti outlet atau mengosongkan pencarian.
  useEffect(() => {
    if (!hasInteractedRef.current) {
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;

    const isSearchChanged = search !== appliedSearchRef.current;
    const delay = isSearchChanged && search.length > 0 ? SEARCH_DEBOUNCE_MS : 0;

    const timer = window.setTimeout(() => {
      appliedSearchRef.current = search;
      void fetchOverview(selectedOutletId, search, controller.signal);
    }, delay);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [fetchOverview, search, selectedOutletId]);

  /**
   * Membuka modal mutasi stok dengan jenis mutasi dan barang terpilih (jika dipicu dari baris tabel).
   *
   * @param type Jenis mutasi (`purchase_in` atau `adjustment`).
   * @param item Barang target yang diklik pada baris tabel, jika ada.
   */
  function openAdjustmentDialog(
    type: StockAdjustmentType,
    item?: SerializedStockItem,
  ) {
    setDialogState({
      open: true,
      itemId: item?.itemId ?? items[0]?.itemId ?? "",
      type,
      lockItem: Boolean(item),
    });
  }

  const noOutletsAssigned = outlets.length === 0;
  const isMultiOutlet = outlets.length > 1;
  const activeOutletName = isMultiOutlet
    ? (outlets.find((outlet) => outlet.id === selectedOutletId)?.name ?? null)
    : null;

  return (
    <div className="min-w-0 space-y-6">
      <div className="min-w-0">
        <h1 className="text-2xl font-bold tracking-tight text-foreground">
          Manajemen Stok Barang
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {activeOutletName ? (
            <>
              Pantau stok barang aktif di{" "}
              <span className="font-semibold text-foreground">
                {activeOutletName}
              </span>
              , catat barang masuk, dan lakukan penyesuaian manual.
            </>
          ) : (
            "Pantau stok barang aktif, catat barang masuk, dan lakukan penyesuaian manual."
          )}
        </p>
      </div>

      {noOutletsAssigned ? (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Belum ada akses outlet aktif</AlertTitle>
          <AlertDescription>
            Akun Anda belum terdaftar di outlet aktif mana pun. Hubungi Pemilik
            usaha untuk menetapkan akses outlet.
          </AlertDescription>
        </Alert>
      ) : null}

      {!moduleStock ? (
        <Alert>
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Modul stok sedang nonaktif</AlertTitle>
          <AlertDescription>
            Pelacakan stok otomatis saat checkout sedang dimatikan di Pengaturan
            Usaha, namun pencatatan stok manual tetap tersedia di sini.
          </AlertDescription>
        </Alert>
      ) : null}

      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as "levels" | "ledger")}
        className="space-y-4"
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <TabsList className="w-full sm:w-auto">
            <TabsTrigger value="levels" className="min-h-11 px-4">
              <Boxes className="h-4 w-4" />
              <span>Level Stok ({items.length})</span>
            </TabsTrigger>
            <TabsTrigger value="ledger" className="min-h-11 px-4">
              <History className="h-4 w-4" />
              <span>Riwayat Mutasi ({ledger.length})</span>
            </TabsTrigger>
          </TabsList>

          {isMultiOutlet ? (
            <div className="w-full sm:w-64">
              <Select
                value={selectedOutletId}
                onValueChange={(nextOutletId) => {
                  hasInteractedRef.current = true;
                  setSelectedOutletId(nextOutletId);
                }}
              >
                <SelectTrigger aria-label="Pilih outlet" className="w-full">
                  <SelectValue placeholder="Pilih outlet" />
                </SelectTrigger>
                <SelectContent>
                  {outlets.map((outlet) => (
                    <SelectItem key={outlet.id} value={outlet.id}>
                      {outlet.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
        </div>

        {fetchError ? (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>Gagal memuat data stok</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{fetchError}</span>
              <Button
                type="button"
                variant="outline"
                onClick={() => void reloadCurrentOverview()}
              >
                <RefreshCw className="h-4 w-4" />
                <span>Coba Lagi</span>
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        <TabsContent value="levels" className="space-y-4">
          <Card>
            <CardContent className="space-y-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <div className="relative min-w-0 flex-1">
                  <Search
                    aria-hidden="true"
                    className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                  />
                  <Input
                    type="search"
                    aria-label="Cari barang berdasarkan nama, SKU, atau barcode"
                    placeholder="Cari nama barang, SKU, atau barcode..."
                    value={search}
                    onChange={(event) => {
                      hasInteractedRef.current = true;
                      setSearch(event.target.value);
                    }}
                    className="pl-9 pr-11"
                  />
                  {search.length > 0 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Hapus pencarian stok"
                      onClick={() => {
                        hasInteractedRef.current = true;
                        setSearch("");
                      }}
                      className="absolute top-1/2 right-0 -translate-y-1/2"
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  ) : null}
                </div>

                {search.trim().length > 0 ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      hasInteractedRef.current = true;
                      setSearch("");
                    }}
                  >
                    <RotateCcw className="h-4 w-4" />
                    <span>Reset</span>
                  </Button>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  Menampilkan {items.length} barang dengan pelacakan stok aktif
                </span>
                {isLoading ? (
                  <span className="inline-flex items-center gap-1 text-primary">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Memperbarui...</span>
                  </span>
                ) : null}
              </div>
            </CardContent>
          </Card>

          <Card className="py-0">
            {items.length === 0 ? (
              <CardContent className="flex flex-col items-center justify-center gap-3 py-12 text-center">
                <div className="inline-flex size-10 items-center justify-center rounded-[10px] bg-secondary text-ink-secondary">
                  <Boxes className="size-5" strokeWidth={1.75} />
                </div>
                <div className="space-y-1">
                  <p className="text-base font-semibold text-foreground">
                    {search.trim().length > 0
                      ? "Barang tidak ditemukan"
                      : "Belum ada barang yang melacak stok"}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {search.trim().length > 0
                      ? "Ubah kata kunci pencarian untuk melihat barang lainnya."
                      : "Aktifkan Lacak Stok Barang pada item di Katalog agar saldo stoknya dapat dikelola di sini."}
                  </p>
                </div>
                {search.trim().length > 0 ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      hasInteractedRef.current = true;
                      setSearch("");
                    }}
                  >
                    <RotateCcw className="h-4 w-4" />
                    <span>Reset Pencarian</span>
                  </Button>
                ) : (
                  <Button asChild variant="outline">
                    <Link href="/dashboard/catalog">Buka Katalog</Link>
                  </Button>
                )}
              </CardContent>
            ) : (
              <Table>
                <TableHeader className="bg-muted/40">
                  <TableRow>
                    <TableHead>Barang</TableHead>
                    <TableHead>Kategori</TableHead>
                    <TableHead className="text-right">Stok Saat Ini</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Aksi</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {items.map((item) => {
                    const status = getStockStatusInfo(item.quantity);
                    const codeParts = [
                      item.sku ? `SKU: ${item.sku}` : null,
                      item.barcode ? `Barcode: ${item.barcode}` : null,
                    ].filter((part): part is string => part !== null);

                    return (
                      <TableRow key={item.itemId}>
                        <TableCell className="min-w-44 whitespace-normal">
                          <p className="font-semibold text-foreground">
                            {item.name}
                          </p>
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            Satuan: {item.unitName} ({item.unitSymbol})
                            {codeParts.length > 0
                              ? ` • ${codeParts.join(" • ")}`
                              : ""}
                          </p>
                        </TableCell>
                        <TableCell>
                          {item.categoryName ?? (
                            <span className="text-muted-foreground">
                              Tanpa kategori
                            </span>
                          )}
                        </TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">
                          {formatDecimalQuantity(
                            item.quantity,
                            item.unitAllowDecimal,
                          )}{" "}
                          {item.unitSymbol}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant="secondary"
                            className={
                              status.variant === "empty"
                                ? "border border-rose-200 bg-rose-50 text-rose-800"
                                : status.variant === "low"
                                  ? "border border-amber-200 bg-amber-50 text-amber-800"
                                  : "border border-emerald-200 bg-emerald-50 text-emerald-800"
                            }
                          >
                            {status.variant === "empty" ? (
                              <AlertCircle className="h-3 w-3" />
                            ) : status.variant === "low" ? (
                              <AlertTriangle className="h-3 w-3" />
                            ) : (
                              <CheckCircle2 className="h-3 w-3" />
                            )}
                            <span>{status.label}</span>
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              className="min-h-11 px-3"
                              aria-label={`Barang masuk untuk ${item.name}`}
                              onClick={() =>
                                openAdjustmentDialog("purchase_in", item)
                              }
                            >
                              <PackagePlus className="h-4 w-4" />
                              <span>Masuk</span>
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              className="min-h-11 px-3"
                              aria-label={`Sesuaikan stok ${item.name}`}
                              onClick={() =>
                                openAdjustmentDialog("adjustment", item)
                              }
                            >
                              <SlidersHorizontal className="h-4 w-4" />
                              <span>Sesuaikan</span>
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </Card>
        </TabsContent>

        <TabsContent value="ledger">
          <Card className="py-0">
            {ledger.length === 0 ? (
              <CardContent className="flex flex-col items-center justify-center gap-3 py-12 text-center">
                <div className="inline-flex size-10 items-center justify-center rounded-[10px] bg-secondary text-ink-secondary">
                  <History className="size-5" strokeWidth={1.75} />
                </div>
                <div className="space-y-1">
                  <p className="text-base font-semibold text-foreground">
                    Belum ada riwayat mutasi stok
                  </p>
                  <p className="text-sm text-muted-foreground">
                    Riwayat barang masuk, penyesuaian manual, penjualan, dan
                    void akan tercatat di sini secara berurutan.
                  </p>
                </div>
              </CardContent>
            ) : (
              <Table>
                <TableHeader className="bg-muted/40">
                  <TableRow>
                    <TableHead>Waktu</TableHead>
                    <TableHead>Barang</TableHead>
                    <TableHead>Jenis</TableHead>
                    <TableHead className="text-right">Perubahan</TableHead>
                    <TableHead className="text-right">Stok Akhir</TableHead>
                    <TableHead>Alasan</TableHead>
                    <TableHead>Pelaku</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {ledger.map((entry) => {
                    const typeMeta = getLedgerTypeMeta(entry.type);
                    const deltaInfo = formatSignedDelta(
                      entry.quantityDelta,
                      entry.unitAllowDecimal,
                    );

                    return (
                      <TableRow key={entry.id}>
                        <TableCell className="text-xs sm:text-sm">
                          {formatDateTimeInTimezone(entry.createdAt, timezone)}
                        </TableCell>
                        <TableCell className="font-medium text-foreground">
                          {entry.itemName}
                        </TableCell>
                        <TableCell>
                          <Badge variant={typeMeta.variant}>
                            {typeMeta.icon}
                            <span>{typeMeta.label}</span>
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">
                          <span
                            className={
                              deltaInfo.isNegative
                                ? "inline-flex items-center gap-1 text-rose-700"
                                : "inline-flex items-center gap-1 text-emerald-700"
                            }
                          >
                            {deltaInfo.isNegative ? (
                              <ArrowDownLeft className="h-3.5 w-3.5" />
                            ) : (
                              <ArrowUpRight className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {deltaInfo.text} {entry.unitSymbol}
                            </span>
                          </span>
                        </TableCell>
                        <TableCell className="text-right font-medium tabular-nums">
                          {formatDecimalQuantity(
                            entry.quantityAfter,
                            entry.unitAllowDecimal,
                          )}{" "}
                          {entry.unitSymbol}
                        </TableCell>
                        <TableCell className="max-w-xs whitespace-normal text-sm text-muted-foreground">
                          {entry.reason ?? (
                            <span>Referensi: {entry.referenceType}</span>
                          )}
                        </TableCell>
                        <TableCell>{entry.actorName ?? "Sistem"}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </Card>
        </TabsContent>
      </Tabs>

      <StockAdjustDialog
        open={dialogState.open}
        onOpenChange={(nextOpen) =>
          setDialogState((prev) => ({ ...prev, open: nextOpen }))
        }
        outletId={selectedOutletId}
        items={items}
        initialItemId={dialogState.itemId}
        initialType={dialogState.type}
        lockItemSelection={dialogState.lockItem}
        onSaved={() => {
          void reloadCurrentOverview();
          router.refresh();
        }}
      />
    </div>
  );
}