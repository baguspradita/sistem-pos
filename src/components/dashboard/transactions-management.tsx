/**
 * @file Komponen halaman Riwayat Transaksi (`/dashboard/transactions`).
 *
 * File ini adalah **Client Component** (`"use client"`) yang menampilkan daftar
 * transaksi penjualan per outlet, filter tanggal dan status, cetak ulang struk,
 * serta pembatalan (void) transaksi bagi pengguna yang memiliki izin `canVoid`.
 *
 * Alur kerja di Next.js App Router:
 * 1. Halaman server `src/app/dashboard/transactions/page.tsx` mengirim daftar outlet,
 *    `initialSales`, info profil `tenant`, dan izin `canVoid`.
 * 2. Perubahan filter memanggil `GET /api/sales` dengan query string dari `buildSalesQueryUrl`.
 * 3. Tombol cetak ulang mengambil detail lengkap dari `GET /api/sales/[id]` secara
 *    on-demand (hanya saat diklik) agar beban daftar awal tetap ringan.
 * 4. Pembatalan transaksi memanggil `POST /api/sales/[id]/void` lalu memperbarui
 *    status baris di state lokal menjadi `voided`.
 *
 * Konvensi umpan balik pengguna:
 * - Error filter/fetch daftar dan error di dalam modal void memakai `<Alert variant="destructive">`
 *   agar tetap terlihat sampai pengguna memperbaiki input atau mencoba ulang.
 * - Error cetak ulang dan konfirmasi sukses void memakai `toast`.
 */
"use client";

import {
  AlertCircle,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Download,
  Loader2,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { toast } from "sonner";
import {
  PosReceiptDialog,
  type ReceiptVoidInfo,
} from "@/components/pos/pos-receipt-dialog";
import {
  formatReceiptDateTime,
  type ApiErrorPayload,
  type PosTenantInfo,
  type SerializedCheckoutSale,
} from "@/components/pos/pos-types";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { formatRupiah } from "@/lib/money";
import type { SalesExportPayload } from "@/lib/pdf/export-pdf";
import { voidSaleSchema } from "@/lib/validators/sale";
import {
  buildSalesQueryUrl,
  mapSaleDetailToReceipt,
  type SerializedSaleDetailResponse,
  type SerializedSaleListItem,
  type TransactionOutletOption,
  type TransactionStatusFilter,
} from "./transactions-types";

/**
 * Props awal untuk komponen `TransactionsManagement` dari Server Component.
 */
export interface TransactionsManagementProps {
  /** Daftar outlet yang boleh diakses pengguna saat ini. */
  outlets: TransactionOutletOption[];
  /** ID outlet awal yang aktif pada filter. */
  initialOutletId: string;
  /** Daftar awal transaksi hasil render server. */
  initialSales: SerializedSaleListItem[];
  /** Informasi profil toko untuk formatting zona waktu dan fallback struk. */
  tenant: PosTenantInfo;
  /** Menentukan apakah tombol Batalkan (void) ditampilkan kepada pengguna ini. */
  canVoid: boolean;
}

// Array index tetap untuk merender 5 baris skeleton loading.
const SKELETON_ROWS = [0, 1, 2, 3, 4] as const;

/**
 * Merender badge status transaksi (Lunas/Dibatalkan) dan peringatan selisih harga
 * bila total yang dikirim layar kasir berbeda dari hitungan resmi server.
 *
 * @param sale Data ringkas satu baris transaksi.
 * @returns Kumpulan komponen `Badge` status transaksi.
 */
function renderStatusBadges(sale: SerializedSaleListItem) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {sale.status === "completed" ? (
        <Badge variant="success">
          <CheckCircle2
            className="size-3"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>Lunas</span>
        </Badge>
      ) : (
        <Badge variant="danger">
          <Ban className="size-3" strokeWidth={1.75} aria-hidden="true" />
          <span>Dibatalkan</span>
        </Badge>
      )}

      {sale.hasPriceDiscrepancy ? (
        <Badge variant="warning">
          <AlertTriangle
            className="size-3"
            strokeWidth={1.75}
            aria-hidden="true"
          />
          <span>Selisih Harga</span>
        </Badge>
      ) : null}
    </div>
  );
}

/**
 * Props untuk dialog konfirmasi pembatalan (void) transaksi.
 */
interface VoidSaleDialogProps {
  /** Transaksi yang akan dibatalkan, atau `null` saat dialog tertutup. */
  sale: SerializedSaleListItem | null;
  /** Callback buka/tutup dialog konfirmasi void. */
  onOpenChange: (open: boolean) => void;
  /** Callback setelah server sukses membatalkan transaksi dan mengembalikan stok. */
  onVoided: (updated: {
    id: string;
    voidReason: string;
    voidedBy: string | null;
    voidedAt: string | null;
  }) => void;
}

/**
 * Dialog konfirmasi pembatalan (void) transaksi memakai `AlertDialog`.
 *
 * Memaksa pengguna mengisi alasan audit (3-500 karakter) dan menahan dialog tetap
 * terbuka sampai request `POST /api/sales/[id]/void` selesai.
 *
 * @param props Target transaksi dan callback perubahan status/hasil void.
 * @returns Elemen `AlertDialog` konfirmasi pembatalan transaksi.
 */
function VoidSaleAlertDialog({
  sale,
  onOpenChange,
  onVoided,
}: VoidSaleDialogProps) {
  const [reason, setReason] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const trimmedReason = reason.trim();
  const isReasonValid =
    trimmedReason.length >= 3 && trimmedReason.length <= 500;

  /**
   * Memvalidasi alasan pembatalan dengan Zod lalu mengirim `POST /api/sales/[id]/void`.
   */
  async function handleConfirmVoid() {
    if (!sale || isSubmitting) {
      return;
    }

    const validation = voidSaleSchema.safeParse({ reason });
    if (!validation.success) {
      setErrorMessage(
        validation.error.issues[0]?.message ??
          "Alasan pembatalan minimal 3 karakter.",
      );
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const response = await fetch(`/api/sales/${sale.id}/void`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validation.data),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        sale?: {
          id: string;
          receiptNumber: string;
          status: "voided";
          voidReason: string;
          voidedBy: string;
          voidedAt: string;
        };
      } & ApiErrorPayload;

      if (!response.ok || !payload.sale) {
        setErrorMessage(
          payload.error ?? "Gagal membatalkan transaksi. Coba lagi.",
        );
        return;
      }

      onVoided({
        id: payload.sale.id,
        voidReason: payload.sale.voidReason ?? validation.data.reason,
        voidedBy: payload.sale.voidedBy ?? null,
        voidedAt: payload.sale.voidedAt ?? null,
      });
      toast.success("Transaksi dibatalkan dan stok dikembalikan.");
      onOpenChange(false);
    } catch {
      setErrorMessage("Tidak dapat terhubung ke server.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <AlertDialog
      open={sale !== null}
      // Cegah dialog ditutup oleh tombol Escape atau klik luar selama request void berlangsung.
      onOpenChange={(nextOpen) => {
        if (!isSubmitting) {
          onOpenChange(nextOpen);
        }
      }}
    >
      <AlertDialogContent className="sm:max-w-[440px]">
        <AlertDialogHeader>
          <AlertDialogTitle>
            Batalkan transaksi {sale?.receiptNumber ?? ""}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {sale
              ? `Total transaksi ${formatRupiah(sale.total)}. Stok barang yang terjual akan dikembalikan dan aksi ini tidak dapat dibatalkan ulang.`
              : ""}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-2">
          <Label htmlFor="void-reason-input">Alasan pembatalan</Label>
          <Textarea
            id="void-reason-input"
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              setErrorMessage(null);
            }}
            rows={3}
            maxLength={500}
            disabled={isSubmitting}
            placeholder="Masukkan alasan pembatalan (minimal 3 karakter)"
            aria-invalid={
              (trimmedReason.length > 0 && !isReasonValid) ||
              Boolean(errorMessage)
            }
            className="min-h-24"
          />
          <p className="text-xs text-muted-foreground">
            {trimmedReason.length > 0 && trimmedReason.length < 3
              ? "Alasan pembatalan minimal 3 karakter."
              : "Wajib diisi minimal 3 karakter untuk catatan audit."}
          </p>
        </div>

        {errorMessage ? (
          <Alert variant="destructive">
            <AlertCircle
              className="size-4"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <AlertTitle>Pembatalan gagal</AlertTitle>
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}

        <AlertDialogFooter>
          <AlertDialogCancel disabled={isSubmitting} className="min-h-11">
            Kembali
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={isSubmitting || !isReasonValid}
            // Panggil `preventDefault()` agar `AlertDialog` tidak langsung tertutup otomatis;
            // penutupan hanya dilakukan setelah respons API sukses.
            onClick={(event) => {
              event.preventDefault();
              void handleConfirmVoid();
            }}
            className="min-h-11"
          >
            {isSubmitting ? (
              <>
                <Loader2
                  className="size-4 animate-spin"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>Membatalkan...</span>
              </>
            ) : (
              "Batalkan transaksi"
            )}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * Komponen utama halaman Riwayat Transaksi dengan filter outlet/tanggal/status,
 * tampilan responsif kartu mobile dan tabel desktop, cetak ulang struk, serta void.
 *
 * @param props Daftar outlet, outlet aktif awal, daftar transaksi awal, data tenant, dan izin void.
 * @returns Tampilan lengkap halaman Riwayat Transaksi.
 */
export function TransactionsManagement({
  outlets,
  initialOutletId,
  initialSales,
  tenant,
  canVoid,
}: TransactionsManagementProps) {
  const [selectedOutletId, setSelectedOutletId] = useState(initialOutletId);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [statusFilter, setStatusFilter] =
    useState<TransactionStatusFilter>("all");

  const [sales, setSales] = useState<SerializedSaleListItem[]>(initialSales);
  const [isLoading, setIsLoading] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [isExportingPdf, setIsExportingPdf] = useState(false);

  // Menyimpan ID transaksi yang detail struknya sedang diambil dari server.
  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [receiptData, setReceiptData] = useState<{
    sale: SerializedCheckoutSale;
    tenant: PosTenantInfo;
    cashierName: string;
    outletName: string | null;
    voidInfo: ReceiptVoidInfo | null;
  } | null>(null);

  const [voidTarget, setVoidTarget] = useState<SerializedSaleListItem | null>(
    null,
  );

  // Menyimpan `AbortController` aktif untuk membatalkan fetch sebelumnya saat filter diganti cepat.
  const abortControllerRef = useRef<AbortController | null>(null);

  // Batalkan request yang masih berjalan ketika pengguna meninggalkan halaman.
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  /**
   * Mengambil ulang daftar transaksi dari `GET /api/sales` sesuai filter aktif.
   *
   * @param filters Filter outlet, rentang tanggal (`YYYY-MM-DD`), dan status transaksi.
   */
  const fetchSales = useCallback(
    async (filters: {
      outletId: string;
      dateFrom: string;
      dateTo: string;
      status: TransactionStatusFilter;
    }) => {
      if (!filters.outletId) {
        return;
      }

      // Perbandingan string bekerja langsung untuk format tanggal ISO `YYYY-MM-DD`.
      if (
        filters.dateFrom.trim() &&
        filters.dateTo.trim() &&
        filters.dateFrom.trim() > filters.dateTo.trim()
      ) {
        setFetchError("Tanggal mulai tidak boleh melebihi tanggal akhir.");
        return;
      }

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setIsLoading(true);
      setFetchError(null);

      try {
        const response = await fetch(buildSalesQueryUrl(filters), {
          signal: controller.signal,
        });
        const payload = (await response.json().catch(() => ({}))) as {
          outletId?: string;
          sales?: SerializedSaleListItem[];
        } & ApiErrorPayload;

        if (!response.ok || !payload.sales) {
          setFetchError(payload.error ?? "Gagal memuat riwayat transaksi.");
          return;
        }

        setSales(payload.sales);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setFetchError("Tidak dapat terhubung ke server.");
      } finally {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      }
    },
    [],
  );

  /**
   * Menjalankan filter ketika pengguna menekan tombol "Terapkan".
   *
   * @param event Event submit form filter.
   */
  function handleApplyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void fetchSales({
      outletId: selectedOutletId,
      dateFrom,
      dateTo,
      status: statusFilter,
    });
  }

  /**
   * Mengganti outlet aktif dan langsung memuat ulang transaksi outlet tersebut.
   *
   * @param nextOutletId ID outlet baru yang dipilih.
   */
  function handleOutletChange(nextOutletId: string) {
    setSelectedOutletId(nextOutletId);
    void fetchSales({
      outletId: nextOutletId,
      dateFrom,
      dateTo,
      status: statusFilter,
    });
  }

  /**
   * Menghapus filter tanggal serta status lalu memuat ulang daftar outlet aktif.
   */
  function handleResetFilters() {
    setDateFrom("");
    setDateTo("");
    setStatusFilter("all");
    void fetchSales({
      outletId: selectedOutletId,
      dateFrom: "",
      dateTo: "",
      status: "all",
    });
  }

  /**
   * Mengambil data ekspor transaksi sesuai filter aktif lalu memuat generator PDF
   * secara dinamis agar `jspdf` tidak masuk ke bundle awal halaman.
   */
  async function handleExportPdf() {
    if (isExportingPdf || noOutletsAssigned || !selectedOutletId) {
      return;
    }

    const trimmedFrom = dateFrom.trim();
    const trimmedTo = dateTo.trim();
    if (trimmedFrom && trimmedTo && trimmedFrom > trimmedTo) {
      toast.error("Tanggal mulai tidak boleh melebihi tanggal akhir.");
      return;
    }

    setIsExportingPdf(true);
    try {
      const params = new URLSearchParams({ outletId: selectedOutletId });
      if (statusFilter === "completed" || statusFilter === "voided") {
        params.set("status", statusFilter);
      }
      if (trimmedFrom) {
        params.set("dateFrom", trimmedFrom);
      }
      if (trimmedTo) {
        params.set("dateTo", trimmedTo);
      }

      const { exportSalesPdf, fetchExportJson } = await import(
        "@/lib/pdf/export-pdf"
      );
      const data = await fetchExportJson<SalesExportPayload>(
        `/api/sales/export?${params.toString()}`,
      );
      const filename = await exportSalesPdf(data);
      toast.success(`Berhasil mengunduh ${filename}`);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Gagal mengekspor PDF riwayat transaksi.",
      );
    } finally {
      setIsExportingPdf(false);
    }
  }

  /**
   * Mengambil detail lengkap satu transaksi dari `GET /api/sales/[id]` lalu membuka
   * dialog cetak ulang struk (`PosReceiptDialog`). Data detail diambil saat diklik
   * agar query daftar awal tidak perlu memuat seluruh item setiap transaksi.
   *
   * @param saleId ID transaksi yang ingin dilihat atau dicetak ulang struknya.
   */
  async function handleOpenReceipt(saleId: string) {
    if (loadingDetailId) {
      return;
    }

    setLoadingDetailId(saleId);
    try {
      const response = await fetch(`/api/sales/${saleId}`);
      const payload = (await response.json().catch(() => ({}))) as
        | (SerializedSaleDetailResponse & ApiErrorPayload)
        | ApiErrorPayload;

      if (
        !response.ok ||
        !("sale" in payload) ||
        !payload.sale ||
        !payload.items
      ) {
        // Error aksi tunggal memakai toast agar tidak menggeser tabel atau filter.
        toast.error(payload.error ?? "Gagal memuat detail transaksi.");
        return;
      }

      const mapped = mapSaleDetailToReceipt(
        payload as SerializedSaleDetailResponse,
        tenant,
        outlets.length > 1,
      );
      setReceiptData(mapped);
      setReceiptOpen(true);
    } catch {
      toast.error("Tidak dapat terhubung ke server.");
    } finally {
      setLoadingDetailId(null);
    }
  }

  const noOutletsAssigned = outlets.length === 0;
  const isMultiOutlet = outlets.length > 1;
  const hasActiveFilter =
    dateFrom.trim().length > 0 ||
    dateTo.trim().length > 0 ||
    statusFilter !== "all";
  const activeOutletName = isMultiOutlet
    ? (outlets.find((outlet) => outlet.id === selectedOutletId)?.name ?? null)
    : null;

  return (
    <TooltipProvider delayDuration={300}>
      <div className="min-w-0 space-y-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">
              Riwayat Transaksi
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {activeOutletName ? (
                <>
                  Pantau transaksi pada{" "}
                  <span className="font-semibold text-foreground">
                    {activeOutletName}
                  </span>
                  , cetak ulang struk, atau batalkan transaksi yang keliru.
                </>
              ) : (
                "Pantau transaksi, cetak ulang struk, atau batalkan transaksi yang keliru."
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <Button
              type="button"
              variant="outline"
              disabled={isExportingPdf || noOutletsAssigned}
              onClick={() => void handleExportPdf()}
              className="min-h-11 gap-1.5"
            >
              {isExportingPdf ? (
                <Loader2
                  className="size-4 animate-spin"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              ) : (
                <Download
                  className="size-4"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
              )}
              <span>{isExportingPdf ? "Menyiapkan PDF..." : "Ekspor PDF"}</span>
            </Button>

            <Button variant="outline" asChild className="min-h-11">
              <Link href="/pos">
                <Receipt
                  className="size-4"
                  strokeWidth={1.75}
                  aria-hidden="true"
                />
                <span>Buka Kasir</span>
              </Link>
            </Button>
          </div>
        </div>

        {noOutletsAssigned ? (
          <Alert variant="destructive">
            <AlertCircle
              className="size-4"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <AlertTitle>Belum ada akses outlet aktif</AlertTitle>
            <AlertDescription>
              Akun belum terdaftar di outlet aktif mana pun. Hubungi Pemilik
              usaha untuk menetapkan akses outlet.
            </AlertDescription>
          </Alert>
        ) : null}

        <Card>
          <CardContent className="px-4 py-0">
            <form
              onSubmit={handleApplyFilters}
              className={
                isMultiOutlet
                  ? "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
                  : "grid grid-cols-1 gap-3 sm:grid-cols-3 xl:grid-cols-[repeat(3,minmax(0,1fr))_auto] xl:items-end"
              }
              noValidate
            >
              {isMultiOutlet ? (
                <div className="flex min-w-0 flex-col gap-1.5">
                  <Label
                    htmlFor="tx-outlet-filter"
                    className="text-xs font-semibold leading-none text-ink-secondary"
                  >
                    Outlet
                  </Label>
                  <Select
                    value={selectedOutletId}
                    onValueChange={handleOutletChange}
                    disabled={isLoading}
                  >
                    <SelectTrigger
                      id="tx-outlet-filter"
                      className="h-11 w-full text-sm"
                    >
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

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label
                  htmlFor="tx-date-from"
                  className="text-xs font-semibold leading-none text-ink-secondary"
                >
                  Dari Tanggal
                </Label>
                <Input
                  id="tx-date-from"
                  type="date"
                  value={dateFrom}
                  onChange={(event) => setDateFrom(event.target.value)}
                  className="h-11 w-full text-sm leading-normal"
                />
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label
                  htmlFor="tx-date-to"
                  className="text-xs font-semibold leading-none text-ink-secondary"
                >
                  Sampai Tanggal
                </Label>
                <Input
                  id="tx-date-to"
                  type="date"
                  value={dateTo}
                  onChange={(event) => setDateTo(event.target.value)}
                  className="h-11 w-full text-sm leading-normal"
                />
              </div>

              <div className="flex min-w-0 flex-col gap-1.5">
                <Label
                  htmlFor="tx-status-filter"
                  className="text-xs font-semibold leading-none text-ink-secondary"
                >
                  Status
                </Label>
                <Select
                  value={statusFilter}
                  onValueChange={(value) =>
                    setStatusFilter(value as TransactionStatusFilter)
                  }
                >
                  <SelectTrigger
                    id="tx-status-filter"
                    className="h-11 w-full text-sm"
                  >
                    <SelectValue placeholder="Pilih status" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Semua</SelectItem>
                    <SelectItem value="completed">Selesai</SelectItem>
                    <SelectItem value="voided">Dibatalkan</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div
                className={
                  isMultiOutlet
                    ? "grid grid-cols-2 gap-2 sm:col-span-2 sm:flex sm:flex-wrap sm:items-center sm:justify-end lg:col-span-4"
                    : "grid grid-cols-2 gap-2 sm:col-span-3 sm:flex sm:flex-wrap sm:items-center sm:justify-end xl:col-span-1 xl:flex-nowrap"
                }
              >
                <Button
                  type="submit"
                  disabled={isLoading || noOutletsAssigned}
                  className="h-11"
                >
                  Terapkan
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={isLoading || noOutletsAssigned}
                  onClick={() =>
                    void fetchSales({
                      outletId: selectedOutletId,
                      dateFrom,
                      dateTo,
                      status: statusFilter,
                    })
                  }
                  aria-label="Muat ulang riwayat transaksi"
                  className="h-11 min-w-11 gap-1.5"
                >
                  <RefreshCw
                    className={`size-4 ${isLoading ? "animate-spin" : ""}`}
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                  <span>Muat ulang</span>
                </Button>
                {hasActiveFilter ? (
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={isLoading}
                    onClick={handleResetFilters}
                    className="col-span-2 h-11 gap-1.5 sm:col-span-1"
                  >
                    <RotateCcw
                      className="size-4"
                      strokeWidth={1.75}
                      aria-hidden="true"
                    />
                    <span>Reset filter</span>
                  </Button>
                ) : null}
              </div>
            </form>
          </CardContent>
        </Card>

        {fetchError ? (
          <Alert variant="destructive">
            <AlertCircle
              className="size-4"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            <AlertTitle>Gagal memuat riwayat transaksi</AlertTitle>
            <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <span>{fetchError}</span>
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  void fetchSales({
                    outletId: selectedOutletId,
                    dateFrom,
                    dateTo,
                    status: statusFilter,
                  })
                }
                className="min-h-11 self-start sm:self-auto"
              >
                Coba lagi
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        <Card>
          <CardContent className="p-0">
            {isLoading ? (
              <div
                className="space-y-3 p-4"
                aria-label="Memuat riwayat transaksi"
              >
                {SKELETON_ROWS.map((rowIndex) => (
                  <Skeleton key={rowIndex} className="h-12 w-full rounded-lg" />
                ))}
              </div>
            ) : sales.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
                <div className="inline-flex size-10 items-center justify-center rounded-[10px] bg-secondary text-ink-secondary">
                  <Receipt
                    className="size-5"
                    strokeWidth={1.75}
                    aria-hidden="true"
                  />
                </div>
                <div className="space-y-1">
                  <p className="text-base font-semibold text-foreground">
                    {hasActiveFilter
                      ? "Tidak ada transaksi yang sesuai filter"
                      : "Belum ada transaksi"}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {hasActiveFilter
                      ? "Ubah rentang tanggal atau status untuk melihat transaksi lainnya."
                      : "Mulai transaksi penjualan dari layar kasir."}
                  </p>
                </div>
                {hasActiveFilter ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleResetFilters}
                    className="min-h-11"
                  >
                    Reset filter
                  </Button>
                ) : (
                  <Button asChild className="min-h-11">
                    <Link href="/pos">Buka Kasir</Link>
                  </Button>
                )}
              </div>
            ) : (
              <>
                {/* Daftar kartu khusus layar mobile (di bawah md) agar bebas overflow tabel */}
                <div className="divide-y divide-border md:hidden">
                  {sales.map((sale) => {
                    const primaryRef = sale.payments[0]?.referenceNumber;
                    return (
                      <article key={sale.id} className="p-4">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1.5">
                            <p className="font-mono text-xs font-semibold tabular-nums text-foreground">
                              {sale.receiptNumber}
                            </p>
                            {renderStatusBadges(sale)}
                          </div>
                          <p
                            className={
                              sale.status === "voided"
                                ? "shrink-0 font-mono text-sm font-bold tabular-nums text-muted-foreground line-through"
                                : "shrink-0 font-mono text-sm font-bold tabular-nums text-foreground"
                            }
                          >
                            {formatRupiah(sale.total)}
                          </p>
                        </div>

                        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                          <span className="tabular-nums">
                            {formatReceiptDateTime(
                              sale.soldAt,
                              tenant.timezone,
                            )}
                          </span>
                          <span aria-hidden="true">&middot;</span>
                          <span>{sale.cashierName}</span>
                          <span aria-hidden="true">&middot;</span>
                          <span>
                            {sale.paymentMethodName ?? "-"}
                            {primaryRef ? ` (Ref: ${primaryRef})` : ""}
                          </span>
                          {sale.status === "voided" && sale.voidReason ? (
                            <span className="w-full break-words text-xs text-muted-foreground">
                              Alasan: {sale.voidReason}
                            </span>
                          ) : null}
                        </div>

                        <div className="mt-3 flex flex-wrap gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            onClick={() => void handleOpenReceipt(sale.id)}
                            disabled={loadingDetailId === sale.id}
                            aria-label={`Detail dan cetak ulang ${sale.receiptNumber}`}
                            className="min-h-11 flex-1 gap-1.5"
                          >
                            {loadingDetailId === sale.id ? (
                              <Loader2
                                className="size-4 animate-spin"
                                strokeWidth={1.75}
                                aria-hidden="true"
                              />
                            ) : (
                              <Printer
                                className="size-4"
                                strokeWidth={1.75}
                                aria-hidden="true"
                              />
                            )}
                            <span>Detail / Cetak</span>
                          </Button>

                          {canVoid && sale.status === "completed" ? (
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() => setVoidTarget(sale)}
                              aria-label={`Batalkan transaksi ${sale.receiptNumber}`}
                              className="min-h-11 gap-1.5 border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                            >
                              <Ban
                                className="size-4"
                                strokeWidth={1.75}
                                aria-hidden="true"
                              />
                              <span>Batalkan</span>
                            </Button>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
                </div>

                {/* Tabel riwayat transaksi untuk layar tablet dan desktop (md ke atas) */}
                <div className="hidden md:block">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>No. Struk</TableHead>
                        <TableHead>Waktu</TableHead>
                        <TableHead>Kasir</TableHead>
                        <TableHead>Metode</TableHead>
                        <TableHead className="text-right">Total</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead className="text-right">Aksi</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {sales.map((sale) => {
                        const primaryRef = sale.payments[0]?.referenceNumber;
                        return (
                          <TableRow key={sale.id}>
                            <TableCell className="font-mono text-xs font-semibold tabular-nums sm:text-sm">
                              {sale.receiptNumber}
                            </TableCell>
                            <TableCell className="tabular-nums text-muted-foreground">
                              {formatReceiptDateTime(
                                sale.soldAt,
                                tenant.timezone,
                              )}
                            </TableCell>
                            <TableCell className="font-medium text-foreground">
                              {sale.cashierName}
                            </TableCell>
                            <TableCell>
                              <div className="min-w-0">
                                <span className="font-medium text-foreground">
                                  {sale.paymentMethodName ?? "-"}
                                </span>
                                {primaryRef ? (
                                  <span className="block text-xs text-muted-foreground">
                                    Ref: {primaryRef}
                                  </span>
                                ) : null}
                              </div>
                            </TableCell>
                            <TableCell className="text-right font-semibold tabular-nums">
                              {formatRupiah(sale.total)}
                            </TableCell>
                            <TableCell>
                              <div className="flex flex-col items-start gap-1">
                                {renderStatusBadges(sale)}

                                {sale.status === "voided" && sale.voidReason ? (
                                  <p
                                    className="max-w-52 truncate text-xs text-muted-foreground"
                                    title={sale.voidReason}
                                  >
                                    {sale.voidReason}
                                  </p>
                                ) : null}
                              </div>
                            </TableCell>
                            <TableCell className="text-right">
                              <div className="flex items-center justify-end gap-2">
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      type="button"
                                      variant="outline"
                                      onClick={() =>
                                        void handleOpenReceipt(sale.id)
                                      }
                                      disabled={loadingDetailId === sale.id}
                                      aria-label={`Detail dan cetak ulang ${sale.receiptNumber}`}
                                      className="min-h-11 min-w-11 gap-1.5 px-3"
                                    >
                                      {loadingDetailId === sale.id ? (
                                        <Loader2
                                          className="size-4 animate-spin"
                                          strokeWidth={1.75}
                                          aria-hidden="true"
                                        />
                                      ) : (
                                        <Printer
                                          className="size-4"
                                          strokeWidth={1.75}
                                          aria-hidden="true"
                                        />
                                      )}
                                      <span>Cetak ulang</span>
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>
                                    Lihat detail &amp; cetak ulang struk
                                  </TooltipContent>
                                </Tooltip>

                                {canVoid && sale.status === "completed" ? (
                                  <Tooltip>
                                    <TooltipTrigger asChild>
                                      <Button
                                        type="button"
                                        variant="destructive"
                                        onClick={() => setVoidTarget(sale)}
                                        aria-label={`Batalkan transaksi ${sale.receiptNumber}`}
                                        className="min-h-11 min-w-11 gap-1.5 px-3"
                                      >
                                        <Ban
                                          className="size-4"
                                          strokeWidth={1.75}
                                          aria-hidden="true"
                                        />
                                        <span>Batalkan</span>
                                      </Button>
                                    </TooltipTrigger>
                                    <TooltipContent>
                                      Batalkan transaksi &amp; kembalikan stok
                                    </TooltipContent>
                                  </Tooltip>
                                ) : null}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <PosReceiptDialog
          open={receiptOpen}
          onOpenChange={setReceiptOpen}
          sale={receiptData?.sale ?? null}
          tenant={receiptData?.tenant ?? tenant}
          cashierName={receiptData?.cashierName ?? ""}
          outletName={receiptData?.outletName ?? null}
          mode="reprint"
          voidInfo={receiptData?.voidInfo ?? null}
        />

        {/* `key` memastikan input alasan void selalu bersih saat berpindah transaksi target */}
        <VoidSaleAlertDialog
          key={voidTarget?.id ?? "none"}
          sale={voidTarget}
          onOpenChange={(open) => {
            if (!open) {
              setVoidTarget(null);
            }
          }}
          onVoided={(updated) => {
            // Perbarui status baris langsung di state lokal tanpa menunggu refetch seluruh tabel.
            setSales((prev) =>
              prev.map((row) =>
                row.id === updated.id
                  ? {
                      ...row,
                      status: "voided",
                      voidReason: updated.voidReason,
                      voidedBy: updated.voidedBy,
                      voidedAt: updated.voidedAt,
                    }
                  : row,
              ),
            );
          }}
        />
      </div>
    </TooltipProvider>
  );
}