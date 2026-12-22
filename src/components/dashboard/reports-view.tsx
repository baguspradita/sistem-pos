"use client";

import {
  AlertCircle,
  Ban,
  BarChart3,
  Loader2,
  Receipt,
  RefreshCw,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  formatQuantityDisplay,
  formatReceiptDateTime,
  type ApiErrorPayload,
} from "@/components/pos/pos-types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
  PaymentMethodType,
  ShiftStatus,
  TenantTimezone,
} from "@/db/schema.mysql";
import { TIMEZONE_SHORT_LABELS } from "@/lib/constants/business";
import { businessDateString } from "@/lib/datetime";
import { formatRupiah } from "@/lib/money";

export interface ReportOutletOption {
  id: string;
  name: string;
}

export interface SerializedShiftReportRow {
  id: string;
  outletId: string;
  outletName: string;
  cashierId: string;
  cashierName: string;
  status: ShiftStatus;
  openingCash: number;
  expectedCash: number | null;
  actualCash: number | null;
  cashDifference: number | null;
  closingNote: string | null;
  openedAt: string;
  closedAt: string | null;
  paymentBreakdown: {
    methodName: string;
    methodType: PaymentMethodType;
    transactionCount: number;
    totalAmount: number;
  }[];
}

export interface SerializedBusinessReportDto {
  range: {
    dateFrom: string;
    dateTo: string;
  };
  timezone: TenantTimezone;
  outletId: string | null;
  summary: {
    completedRevenue: number;
    completedCount: number;
    voidedCount: number;
    voidedTotal: number;
    averageTicket: number;
  };
  dailyTrend: {
    date: string;
    revenue: number;
    transactionCount: number;
  }[];
  byPaymentMethod: {
    methodName: string;
    methodType: PaymentMethodType;
    transactionCount: number;
    totalAmount: number;
  }[];
  byItem: {
    itemName: string;
    unitName: string;
    unitPrice: number;
    totalQuantity: string;
    totalRevenue: number;
    lineCount: number;
  }[];
  byCategory: {
    categoryId: string | null;
    categoryName: string;
    totalQuantity: string;
    totalRevenue: number;
    lineCount: number;
  }[];
  shifts: SerializedShiftReportRow[];
}

interface ReportsViewProps {
  tenantName: string;
  outlets: ReportOutletOption[];
  initialReport: SerializedBusinessReportDto;
}

type ReportTabKey = "summary" | "items" | "categories" | "shifts";
type PresetKey = "today" | "yesterday" | "last7" | "last30";

const ALL_OUTLETS_VALUE = "__all__";
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const PAYMENT_TYPE_LABELS: Record<PaymentMethodType, string> = {
  cash: "Tunai",
  non_cash: "Non-tunai",
};

const TAB_TRIGGER_ACTIVE_CLASS =
  "data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm";

const DATE_ONLY_DISPLAY_FORMATTER = new Intl.DateTimeFormat("id-ID", {
  timeZone: "UTC",
  day: "2-digit",
  month: "short",
  year: "numeric",
});

function formatMoneySafe(amount: number): string {
  return formatRupiah(Number.isSafeInteger(amount) ? amount : Math.round(amount));
}

function formatSharePercent(value: number, total: number): string {
  if (total <= 0) {
    return "0,0%";
  }
  const pct = (value / total) * 100;
  return `${pct.toFixed(1).replace(".", ",")}%`;
}

function formatDateOnlyId(dateStr: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    return dateStr;
  }
  const utcDate = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  );
  return DATE_ONLY_DISPLAY_FORMATTER.format(utcDate);
}

function shiftBusinessDate(dateStr: string, deltaDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    return dateStr;
  }
  const shifted = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) +
      deltaDays * MS_PER_DAY,
  );
  const year = String(shifted.getUTCFullYear()).padStart(4, "0");
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function resolvePresetRange(
  preset: PresetKey,
  timezone: TenantTimezone,
): { dateFrom: string; dateTo: string } {
  const today = businessDateString(new Date(), timezone);
  switch (preset) {
    case "today":
      return { dateFrom: today, dateTo: today };
    case "yesterday": {
      const yesterday = shiftBusinessDate(today, -1);
      return { dateFrom: yesterday, dateTo: yesterday };
    }
    case "last7":
      return { dateFrom: shiftBusinessDate(today, -6), dateTo: today };
    case "last30":
      return { dateFrom: shiftBusinessDate(today, -29), dateTo: today };
  }
}

function renderCashDifference(diff: number | null) {
  if (diff === null) {
    return <span className="text-slate-500">-</span>;
  }

  if (diff === 0) {
    return (
      <div className="flex flex-col items-end gap-1">
        <span className="font-semibold text-slate-900 tabular-nums">
          {formatMoneySafe(0)}
        </span>
        <Badge
          variant="outline"
          className="border-emerald-200 bg-emerald-50 text-emerald-800"
        >
          cocok
        </Badge>
      </div>
    );
  }

  if (diff < 0) {
    return (
      <div className="flex flex-col items-end gap-1">
        <span className="font-semibold text-rose-700 tabular-nums">
          {formatMoneySafe(diff)}
        </span>
        <Badge
          variant="outline"
          className="border-rose-200 bg-rose-50 text-rose-800"
        >
          kurang
        </Badge>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <span className="font-semibold text-amber-800 tabular-nums">
        +{formatMoneySafe(diff)}
      </span>
      <Badge
        variant="outline"
        className="border-amber-200 bg-amber-50 text-amber-900"
      >
        lebih
      </Badge>
    </div>
  );
}

const PRESET_OPTIONS: ReadonlyArray<{ key: PresetKey; label: string }> = [
  { key: "today", label: "Hari ini" },
  { key: "yesterday", label: "Kemarin" },
  { key: "last7", label: "7 hari" },
  { key: "last30", label: "30 hari" },
];

export function ReportsView({
  tenantName,
  outlets,
  initialReport,
}: ReportsViewProps) {
  const [report, setReport] =
    useState<SerializedBusinessReportDto>(initialReport);
  const [activeTab, setActiveTab] = useState<ReportTabKey>("summary");
  const [dateFrom, setDateFrom] = useState(initialReport.range.dateFrom);
  const [dateTo, setDateTo] = useState(initialReport.range.dateTo);
  const [outletId, setOutletId] = useState(
    initialReport.outletId ?? ALL_OUTLETS_VALUE,
  );
  const [activePreset, setActivePreset] = useState<PresetKey | null>("today");
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  async function fetchReport(params: {
    nextDateFrom: string;
    nextDateTo: string;
    nextOutletId: string;
    reportType: ReportTabKey;
  }) {
    if (!params.nextDateFrom || !params.nextDateTo) {
      setErrorMessage("Tanggal awal dan tanggal akhir wajib diisi.");
      return;
    }

    if (params.nextDateFrom > params.nextDateTo) {
      setErrorMessage("Tanggal awal tidak boleh lebih besar dari tanggal akhir.");
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const requestSeq = ++requestSeqRef.current;

    setIsLoading(true);
    setErrorMessage(null);

    try {
      const query = new URLSearchParams({
        dateFrom: params.nextDateFrom,
        dateTo: params.nextDateTo,
        reportType: params.reportType,
      });

      if (params.nextOutletId !== ALL_OUTLETS_VALUE) {
        query.set("outletId", params.nextOutletId);
      }

      const response = await fetch(`/api/reports?${query.toString()}`, {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      });

      if (requestSeq !== requestSeqRef.current) {
        return;
      }

      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ApiErrorPayload;
        setErrorMessage(payload.error ?? "Gagal memuat laporan penjualan.");
        return;
      }

      const payload = (await response.json()) as {
        report: SerializedBusinessReportDto;
      };
      setReport(payload.report);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      if (requestSeq === requestSeqRef.current) {
        setErrorMessage("Tidak dapat terhubung ke server.");
      }
    } finally {
      if (requestSeq === requestSeqRef.current) {
        setIsLoading(false);
      }
    }
  }

  function handlePresetClick(preset: PresetKey) {
    const range = resolvePresetRange(preset, report.timezone);
    setDateFrom(range.dateFrom);
    setDateTo(range.dateTo);
    setActivePreset(preset);
    void fetchReport({
      nextDateFrom: range.dateFrom,
      nextDateTo: range.dateTo,
      nextOutletId: outletId,
      reportType: activeTab,
    });
  }

  function handleApplyFilter() {
    setActivePreset(null);
    void fetchReport({
      nextDateFrom: dateFrom,
      nextDateTo: dateTo,
      nextOutletId: outletId,
      reportType: activeTab,
    });
  }

  const totalPaymentAmount = report.byPaymentMethod.reduce(
    (sum, row) => sum + row.totalAmount,
    0,
  );
  const maxDailyRevenue = report.dailyTrend.reduce(
    (max, row) => Math.max(max, row.revenue),
    0,
  );
  const timezoneLabel = TIMEZONE_SHORT_LABELS[report.timezone];

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Laporan Penjualan
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Ringkasan omzet, metode bayar, penjualan item, kategori, dan shift{" "}
            <span className="font-semibold text-slate-800">{tenantName}</span>{" "}
            (zona {timezoneLabel}).
          </p>
        </div>
        <Badge
          variant="outline"
          className="h-7 w-fit border-emerald-200 bg-emerald-50 px-3 text-xs font-semibold text-emerald-800 tabular-nums"
        >
          {formatDateOnlyId(report.range.dateFrom)} -{" "}
          {formatDateOnlyId(report.range.dateTo)}
        </Badge>
      </div>

      {/* Filter Bar */}
      <Card className="border border-slate-200 shadow-sm">
        <CardContent className="space-y-4">
          <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label="Preset rentang tanggal"
          >
            {PRESET_OPTIONS.map((preset) => {
              const isSelected = activePreset === preset.key;
              return (
                <Button
                  key={preset.key}
                  type="button"
                  variant={isSelected ? "default" : "outline"}
                  onClick={() => handlePresetClick(preset.key)}
                  disabled={isLoading}
                  className={
                    isSelected
                      ? "min-h-11 bg-emerald-700 text-white hover:bg-emerald-800"
                      : "min-h-11 border-slate-300 text-slate-800 hover:bg-slate-50"
                  }
                >
                  {preset.label}
                </Button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="report-date-from">Dari Tanggal</Label>
              <Input
                id="report-date-from"
                type="date"
                value={dateFrom}
                onChange={(event) => {
                  setDateFrom(event.target.value);
                  setActivePreset(null);
                }}
                className="min-h-11 border-slate-300 bg-white"
              />
            </div>

            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="report-date-to">Sampai Tanggal</Label>
              <Input
                id="report-date-to"
                type="date"
                value={dateTo}
                onChange={(event) => {
                  setDateTo(event.target.value);
                  setActivePreset(null);
                }}
                className="min-h-11 border-slate-300 bg-white"
              />
            </div>

            {outlets.length > 1 ? (
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="report-outlet">Outlet</Label>
                <Select
                  value={outletId}
                  onValueChange={(value) => setOutletId(value)}
                >
                  <SelectTrigger
                    id="report-outlet"
                    className="min-h-11 w-full border-slate-300 bg-white"
                  >
                    <SelectValue placeholder="Pilih outlet" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_OUTLETS_VALUE}>
                      Semua outlet
                    </SelectItem>
                    {outlets.map((outlet) => (
                      <SelectItem key={outlet.id} value={outlet.id}>
                        {outlet.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}

            <div className="flex items-end gap-2">
              <Button
                type="button"
                onClick={handleApplyFilter}
                disabled={isLoading}
                className="min-h-11 w-full bg-emerald-700 text-white hover:bg-emerald-800 sm:w-auto"
              >
                {isLoading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4" />
                )}
                <span>Terapkan</span>
              </Button>
            </div>
          </div>

          {errorMessage ? (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertTitle>Gagal memuat laporan</AlertTitle>
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
      </Card>

      {/* 4 KPI Summary Cards */}
      <section aria-label="Ringkasan KPI laporan">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card className="border border-slate-200 shadow-sm">
            <CardContent className="space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
                <TrendingUp className="h-4 w-4 shrink-0 text-emerald-700" />
                <span>Total Penjualan</span>
              </div>
              <p className="text-2xl font-bold text-slate-900 tabular-nums">
                {formatMoneySafe(report.summary.completedRevenue)}
              </p>
              <p className="text-xs text-slate-600">
                Hanya transaksi berstatus selesai
              </p>
            </CardContent>
          </Card>

          <Card className="border border-slate-200 shadow-sm">
            <CardContent className="space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
                <Receipt className="h-4 w-4 shrink-0 text-emerald-700" />
                <span>Transaksi Selesai</span>
              </div>
              <p className="text-2xl font-bold text-slate-900 tabular-nums">
                {report.summary.completedCount}
              </p>
              <p className="text-xs text-slate-600">
                Dalam rentang tanggal terpilih
              </p>
            </CardContent>
          </Card>

          <Card className="border border-slate-200 shadow-sm">
            <CardContent className="space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
                <Wallet className="h-4 w-4 shrink-0 text-emerald-700" />
                <span>Rata-rata Transaksi</span>
              </div>
              <p className="text-2xl font-bold text-slate-900 tabular-nums">
                {formatMoneySafe(report.summary.averageTicket)}
              </p>
              <p className="text-xs text-slate-600">
                Total penjualan dibagi transaksi selesai
              </p>
            </CardContent>
          </Card>

          <Card className="border border-slate-200 shadow-sm">
            <CardContent className="space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-slate-600">
                <Ban className="h-4 w-4 shrink-0 text-rose-700" />
                <span>Transaksi Dibatalkan</span>
              </div>
              <p className="text-2xl font-bold text-slate-900 tabular-nums">
                {report.summary.voidedCount}
              </p>
              <p className="text-xs text-rose-700 tabular-nums">
                Nominal: {formatMoneySafe(report.summary.voidedTotal)}
              </p>
            </CardContent>
          </Card>
        </div>
      </section>

      {/* Tabs */}
      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as ReportTabKey)}
        className="min-w-0 space-y-4"
      >
        <div className="max-w-full overflow-x-auto pb-1">
          <TabsList className="w-max min-w-full sm:w-fit sm:min-w-0">
            <TabsTrigger value="summary" className={TAB_TRIGGER_ACTIVE_CLASS}>
              Ringkasan &amp; Metode Bayar
            </TabsTrigger>
            <TabsTrigger value="items" className={TAB_TRIGGER_ACTIVE_CLASS}>
              Per Item
            </TabsTrigger>
            <TabsTrigger
              value="categories"
              className={TAB_TRIGGER_ACTIVE_CLASS}
            >
              Per Kategori
            </TabsTrigger>
            <TabsTrigger value="shifts" className={TAB_TRIGGER_ACTIVE_CLASS}>
              Laporan Shift
            </TabsTrigger>
          </TabsList>
        </div>

        {/* Tab 1: Summary & Payment Methods + Daily Trend */}
        <TabsContent value="summary" className="min-w-0 space-y-4">
          <Card className="border border-slate-200 shadow-sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base font-bold text-slate-900">
                <BarChart3 className="h-4 w-4 text-emerald-700" />
                <span>Rincian Metode Bayar</span>
              </CardTitle>
              <CardDescription>
                Distribusi penerimaan pembayaran dari transaksi selesai.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Metode</TableHead>
                    <TableHead>Tipe</TableHead>
                    <TableHead className="text-right">Transaksi</TableHead>
                    <TableHead className="text-right">Total</TableHead>
                    <TableHead className="text-right">Porsi %</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.byPaymentMethod.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={5}
                        className="py-8 text-center text-slate-600"
                      >
                        Belum ada data pembayaran pada rentang tanggal ini.
                      </TableCell>
                    </TableRow>
                  ) : (
                    report.byPaymentMethod.map((row) => (
                      <TableRow key={`${row.methodName}-${row.methodType}`}>
                        <TableCell className="font-semibold text-slate-900">
                          {row.methodName}
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant="outline"
                            className={
                              row.methodType === "cash"
                                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                : "border-sky-200 bg-sky-50 text-sky-800"
                            }
                          >
                            {PAYMENT_TYPE_LABELS[row.methodType]}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {row.transactionCount}
                        </TableCell>
                        <TableCell className="text-right font-semibold text-slate-900 tabular-nums">
                          {formatMoneySafe(row.totalAmount)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-slate-700">
                          {formatSharePercent(
                            row.totalAmount,
                            totalPaymentAmount,
                          )}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <Card className="border border-slate-200 shadow-sm">
            <CardHeader>
              <CardTitle className="text-base font-bold text-slate-900">
                Tren Harian
              </CardTitle>
              <CardDescription>
                Perkembangan omzet harian mengikuti zona waktu {timezoneLabel}.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Tanggal</TableHead>
                    <TableHead className="text-right">Transaksi</TableHead>
                    <TableHead className="text-right">Omzet</TableHead>
                    <TableHead className="w-[220px]">Proporsi</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.dailyTrend.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={4}
                        className="py-8 text-center text-slate-600"
                      >
                        Belum ada data tren harian.
                      </TableCell>
                    </TableRow>
                  ) : (
                    report.dailyTrend.map((point) => {
                      const barPct =
                        maxDailyRevenue > 0
                          ? Math.round((point.revenue / maxDailyRevenue) * 100)
                          : 0;
                      return (
                        <TableRow key={point.date}>
                          <TableCell className="font-medium text-slate-900">
                            {formatDateOnlyId(point.date)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {point.transactionCount}
                          </TableCell>
                          <TableCell className="text-right font-semibold text-slate-900 tabular-nums">
                            {formatMoneySafe(point.revenue)}
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              <div
                                aria-hidden="true"
                                className="h-2.5 flex-1 overflow-hidden rounded-full bg-slate-100"
                              >
                                <div
                                  className="h-full rounded-full bg-emerald-700"
                                  style={{ width: `${barPct}%` }}
                                />
                              </div>
                              <span className="w-11 text-right text-xs text-slate-600 tabular-nums">
                                {barPct}%
                              </span>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 2: Per Item */}
        <TabsContent value="items" className="min-w-0 space-y-4">
          <Alert className="border-slate-200 bg-slate-50 text-slate-800">
            <AlertCircle className="h-4 w-4 text-emerald-700" />
            <AlertTitle className="font-semibold text-slate-900">
              Data historis mengikuti snapshot transaksi
            </AlertTitle>
            <AlertDescription className="text-slate-600">
              Nama item, satuan, dan harga satuan pada tabel ini mengikuti data
              saat transaksi terjadi (US-11), sehingga perubahan harga atau nama
              di katalog tidak mengubah histori penjualan.
            </AlertDescription>
          </Alert>

          <Card className="border border-slate-200 shadow-sm">
            <CardHeader>
              <CardTitle className="text-base font-bold text-slate-900">
                Penjualan Per Item
              </CardTitle>
              <CardDescription>
                Diurutkan dari total penjualan tertinggi.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Nama Item</TableHead>
                    <TableHead>Satuan</TableHead>
                    <TableHead className="text-right">Harga Satuan</TableHead>
                    <TableHead className="text-right">Terjual</TableHead>
                    <TableHead className="text-right">Baris</TableHead>
                    <TableHead className="text-right">Total Penjualan</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.byItem.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={6}
                        className="py-8 text-center text-slate-600"
                      >
                        Belum ada penjualan item pada rentang tanggal ini.
                      </TableCell>
                    </TableRow>
                  ) : (
                    report.byItem.map((row) => (
                      <TableRow
                        key={`${row.itemName}-${row.unitName}-${row.unitPrice}`}
                      >
                        <TableCell className="font-semibold text-slate-900">
                          {row.itemName}
                        </TableCell>
                        <TableCell className="text-slate-700">
                          {row.unitName}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-slate-700">
                          {formatMoneySafe(row.unitPrice)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatQuantityDisplay(row.totalQuantity, true)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-slate-700">
                          {row.lineCount}
                        </TableCell>
                        <TableCell className="text-right font-semibold text-slate-900 tabular-nums">
                          {formatMoneySafe(row.totalRevenue)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 3: Per Category */}
        <TabsContent value="categories" className="min-w-0 space-y-4">
          <Card className="border border-slate-200 shadow-sm">
            <CardHeader>
              <CardTitle className="text-base font-bold text-slate-900">
                Penjualan Per Kategori
              </CardTitle>
              <CardDescription>
                Ringkasan jumlah terjual dan nilai penjualan berdasarkan
                kategori item.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Kategori</TableHead>
                    <TableHead className="text-right">Terjual</TableHead>
                    <TableHead className="text-right">Baris</TableHead>
                    <TableHead className="text-right">Total Penjualan</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.byCategory.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={4}
                        className="py-8 text-center text-slate-600"
                      >
                        Belum ada penjualan per kategori pada rentang tanggal
                        ini.
                      </TableCell>
                    </TableRow>
                  ) : (
                    report.byCategory.map((row) => (
                      <TableRow key={row.categoryId ?? `none-${row.categoryName}`}>
                        <TableCell className="font-semibold text-slate-900">
                          {row.categoryName}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatQuantityDisplay(row.totalQuantity, true)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-slate-700">
                          {row.lineCount}
                        </TableCell>
                        <TableCell className="text-right font-semibold text-slate-900 tabular-nums">
                          {formatMoneySafe(row.totalRevenue)}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 4: Shift Report (FR-SHF-03) */}
        <TabsContent value="shifts" className="min-w-0 space-y-4">
          <Card className="border border-slate-200 shadow-sm">
            <CardHeader>
              <CardTitle className="text-base font-bold text-slate-900">
                Laporan Shift Kasir
              </CardTitle>
              <CardDescription>
                Rekonsiliasi modal awal, kas diharapkan, kas fisik, selisih, dan
                metode bayar tiap shift (FR-SHF-03).
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Outlet</TableHead>
                    <TableHead>Kasir</TableHead>
                    <TableHead>Waktu</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Modal Awal</TableHead>
                    <TableHead className="text-right">Kas Diharapkan</TableHead>
                    <TableHead className="text-right">Kas Fisik</TableHead>
                    <TableHead className="text-right">Selisih</TableHead>
                    <TableHead>Metode Bayar</TableHead>
                    <TableHead>Catatan</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.shifts.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={10}
                        className="py-8 text-center text-slate-600"
                      >
                        Belum ada data shift pada rentang tanggal ini.
                      </TableCell>
                    </TableRow>
                  ) : (
                    report.shifts.map((shift) => (
                      <TableRow key={shift.id}>
                        <TableCell className="font-semibold text-slate-900">
                          {shift.outletName}
                        </TableCell>
                        <TableCell className="text-slate-800">
                          {shift.cashierName}
                        </TableCell>
                        <TableCell className="text-xs text-slate-700">
                          <div className="space-y-0.5">
                            <p>
                              Buka:{" "}
                              {formatReceiptDateTime(
                                shift.openedAt,
                                report.timezone,
                              )}
                            </p>
                            <p className="text-slate-600">
                              Tutup:{" "}
                              {shift.closedAt
                                ? formatReceiptDateTime(
                                    shift.closedAt,
                                    report.timezone,
                                  )
                                : "Masih dibuka"}
                            </p>
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant="outline"
                            className={
                              shift.status === "open"
                                ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                                : "border-slate-300 bg-slate-100 text-slate-800"
                            }
                          >
                            {shift.status === "open" ? "Terbuka" : "Ditutup"}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatMoneySafe(shift.openingCash)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {shift.expectedCash !== null
                            ? formatMoneySafe(shift.expectedCash)
                            : "-"}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {shift.actualCash !== null
                            ? formatMoneySafe(shift.actualCash)
                            : "-"}
                        </TableCell>
                        <TableCell className="text-right">
                          {renderCashDifference(shift.cashDifference)}
                        </TableCell>
                        <TableCell>
                          {shift.paymentBreakdown.length === 0 ? (
                            <span className="text-slate-500">-</span>
                          ) : (
                            <div className="flex max-w-[240px] flex-wrap gap-1 whitespace-normal">
                              {shift.paymentBreakdown.map((pm) => (
                                <Badge
                                  key={`${shift.id}-${pm.methodName}-${pm.methodType}`}
                                  variant="outline"
                                  className="border-slate-200 bg-slate-50 text-slate-800 tabular-nums"
                                >
                                  {pm.methodName}:{" "}
                                  {formatMoneySafe(pm.totalAmount)} (
                                  {pm.transactionCount})
                                </Badge>
                              ))}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="max-w-[200px] whitespace-normal text-xs text-slate-700">
                          {shift.closingNote?.trim() ? shift.closingNote : "-"}
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}