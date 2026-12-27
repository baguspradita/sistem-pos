"use client";

import {
  AlertCircle,
  AlertTriangle,
  Ban,
  Banknote,
  BarChart3,
  Check,
  Clock,
  CreditCard,
  Info,
  Loader2,
  MinusCircle,
  Package,
  Receipt,
  RefreshCw,
  Tag,
  TrendingUp,
  Wallet,
  XCircle,
} from "lucide-react";
import type { ReactNode } from "react";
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

const SHORT_DATE_DISPLAY_FORMATTER = new Intl.DateTimeFormat("id-ID", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
});

const MILLION = 1_000_000;
const BILLION = 1_000_000_000;
const THOUSAND = 1_000;

function formatCompactDecimal(value: number): string {
  const fixed = value >= 100 ? value.toFixed(0) : value.toFixed(1);
  return fixed.replace(/\.0$/, "").replace(".", ",");
}

function formatCompactRupiah(amount: number): string {
  if (amount <= 0) {
    return "Rp 0";
  }
  if (amount >= BILLION) {
    return `Rp ${formatCompactDecimal(amount / BILLION)} M`;
  }
  if (amount >= MILLION) {
    const millions = amount / MILLION;
    if (millions >= 999.95) {
      return `Rp ${formatCompactDecimal(amount / BILLION)} M`;
    }
    return `Rp ${formatCompactDecimal(millions)} jt`;
  }
  if (amount >= THOUSAND) {
    const thousands = amount / THOUSAND;
    if (thousands >= 999.95) {
      return `Rp ${formatCompactDecimal(amount / MILLION)} jt`;
    }
    return `Rp ${formatCompactDecimal(thousands)} rb`;
  }
  return formatMoneySafe(amount);
}

function formatShortDateId(dateStr: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) {
    return dateStr;
  }
  const utcDate = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  );
  return SHORT_DATE_DISPLAY_FORMATTER.format(utcDate);
}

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

function ReportEmptyRow({
  colSpan,
  icon,
  message,
}: {
  colSpan: number;
  icon: ReactNode;
  message: string;
}) {
  return (
    <TableRow>
      <TableCell colSpan={colSpan} className="py-10 text-center">
        <div className="flex flex-col items-center justify-center gap-2.5">
          <div
            aria-hidden="true"
            className="inline-flex size-10 items-center justify-center rounded-[10px] bg-secondary text-ink-secondary"
          >
            {icon}
          </div>
          <p className="text-sm text-ink-secondary">{message}</p>
        </div>
      </TableCell>
    </TableRow>
  );
}

function renderCashDifference(diff: number | null) {
  if (diff === null) {
    return <span className="text-muted-foreground">-</span>;
  }

  if (diff === 0) {
    return (
      <div className="flex flex-col items-end gap-1">
        <span className="font-semibold text-foreground tabular-nums">
          {formatMoneySafe(0)}
        </span>
        <Badge variant="success">
          <Check className="size-3" strokeWidth={1.75} />
          <span>Pas</span>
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
        <Badge variant="danger">
          <XCircle className="size-3" strokeWidth={1.75} />
          <span>Kurang</span>
        </Badge>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <span className="font-semibold text-amber-800 tabular-nums">
        +{formatMoneySafe(diff)}
      </span>
      <Badge variant="warning">
        <AlertTriangle className="size-3" strokeWidth={1.75} />
        <span>Lebih</span>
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
  const midpointDailyRevenue = Math.round(maxDailyRevenue / 2);
  const totalTrendRevenue = report.dailyTrend.reduce(
    (sum, row) => sum + row.revenue,
    0,
  );
  const totalTrendTransactions = report.dailyTrend.reduce(
    (sum, row) => sum + row.transactionCount,
    0,
  );
  const showAllBarValues = report.dailyTrend.length <= 7;
  const showOutletColumn = outlets.length > 1;
  const timezoneLabel = TIMEZONE_SHORT_LABELS[report.timezone];

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            Laporan Penjualan
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Ringkasan omzet, metode bayar, penjualan item, kategori, dan shift{" "}
            <span className="font-semibold text-foreground">{tenantName}</span>{" "}
            (zona {timezoneLabel}).
          </p>
        </div>
        <Badge
          variant="outline"
          className="h-7 w-fit border-primary-border bg-primary-soft px-3 text-xs font-semibold text-primary tabular-nums"
        >
          {formatDateOnlyId(report.range.dateFrom)} -{" "}
          {formatDateOnlyId(report.range.dateTo)}
        </Badge>
      </div>

      {/* Filter Bar */}
      <Card className="border border-border shadow-sm">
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
                      ? "min-h-11 bg-primary text-primary-foreground hover:bg-primary-hover"
                      : "min-h-11 border-control-border text-foreground hover:bg-secondary"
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
                className="min-h-11 border-control-border bg-card"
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
                className="min-h-11 border-control-border bg-card"
              />
            </div>

            {showOutletColumn ? (
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="report-outlet">Outlet</Label>
                <Select
                  value={outletId}
                  onValueChange={(value) => setOutletId(value)}
                >
                  <SelectTrigger
                    id="report-outlet"
                    className="min-h-11 w-full border-control-border bg-card"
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
                className="min-h-11 w-full bg-primary text-primary-foreground hover:bg-primary-hover sm:w-auto"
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

      {/* Asymmetric Hero KPI Grid */}
      <section aria-label="Ringkasan KPI laporan">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border-2 border-primary bg-primary-soft/50 p-5 lg:col-span-5">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-primary">
              <TrendingUp
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-primary"
                strokeWidth={1.75}
              />
              <span>Total Penjualan</span>
            </div>
            <p className="font-mono text-3xl font-bold tracking-tight text-foreground tabular-nums">
              {formatMoneySafe(report.summary.completedRevenue)}
            </p>
            <p className="text-xs text-ink-secondary">
              Hanya transaksi berstatus selesai
            </p>
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-4 sm:grid-cols-3 lg:col-span-7">
            <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border bg-card p-5">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                <Receipt
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-primary"
                  strokeWidth={1.75}
                />
                <span>Transaksi Selesai</span>
              </div>
              <p className="text-xl font-bold text-foreground tabular-nums xl:text-2xl">
                {report.summary.completedCount}
              </p>
              <p className="text-xs text-ink-secondary">
                Dalam rentang tanggal terpilih
              </p>
            </div>

            <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border bg-card p-5">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                <Wallet
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-primary"
                  strokeWidth={1.75}
                />
                <span>Rata-Rata Transaksi</span>
              </div>
              <p className="text-xl font-bold text-foreground tabular-nums xl:text-2xl">
                {formatMoneySafe(report.summary.averageTicket)}
              </p>
              <p className="text-xs text-ink-secondary">
                Total penjualan dibagi transaksi selesai
              </p>
            </div>

            <div className="flex min-w-0 flex-col justify-between gap-2 rounded-xl border border-border bg-card p-5">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-rose-700">
                <Ban
                  aria-hidden="true"
                  className="h-4 w-4 shrink-0 text-rose-700"
                  strokeWidth={1.75}
                />
                <span>Transaksi Dibatalkan</span>
              </div>
              <p className="text-xl font-bold text-rose-700 tabular-nums xl:text-2xl">
                {report.summary.voidedCount}
              </p>
              <p className="text-xs text-rose-700 tabular-nums">
                Nominal: {formatMoneySafe(report.summary.voidedTotal)}
              </p>
            </div>
          </div>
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
          <Card className="border border-border shadow-sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base font-bold text-foreground">
                <BarChart3 className="h-4 w-4 text-primary" />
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
                    <ReportEmptyRow
                      colSpan={5}
                      icon={<CreditCard className="size-5" strokeWidth={1.75} />}
                      message="Belum ada data pembayaran pada rentang tanggal ini."
                    />
                  ) : (
                    report.byPaymentMethod.map((row) => (
                      <TableRow key={`${row.methodName}-${row.methodType}`}>
                        <TableCell className="font-semibold text-foreground">
                          {row.methodName}
                        </TableCell>
                        <TableCell>
                          {row.methodType === "cash" ? (
                            <Badge variant="success">
                              <Banknote className="size-3" strokeWidth={1.75} />
                              <span>{PAYMENT_TYPE_LABELS[row.methodType]}</span>
                            </Badge>
                          ) : (
                            <Badge variant="info">
                              <CreditCard className="size-3" strokeWidth={1.75} />
                              <span>{PAYMENT_TYPE_LABELS[row.methodType]}</span>
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {row.transactionCount}
                        </TableCell>
                        <TableCell className="text-right font-semibold text-foreground tabular-nums">
                          {formatMoneySafe(row.totalAmount)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-ink-secondary">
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

          <Card className="min-w-0 border border-border shadow-sm">
            <CardHeader>
              <CardTitle className="text-base font-bold text-foreground">
                Bagaimana tren penjualan harian pada periode ini?
              </CardTitle>
              <CardDescription>
                Satuan Rupiah · Batang gelap menandai hari puncak (zona{" "}
                {timezoneLabel}).
              </CardDescription>
            </CardHeader>
            <CardContent className="min-w-0 space-y-4">
              {report.dailyTrend.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2.5 py-10 text-center">
                  <div
                    aria-hidden="true"
                    className="inline-flex size-10 items-center justify-center rounded-[10px] bg-secondary text-ink-secondary"
                  >
                    <BarChart3 className="size-5" strokeWidth={1.75} />
                  </div>
                  <p className="text-sm text-ink-secondary">
                    Belum ada data tren harian.
                  </p>
                </div>
              ) : (
                <>
                  <div
                    className="flex min-w-0 items-start gap-3"
                    role="region"
                    aria-label="Grafik batang tren penjualan harian"
                  >
                    {/* Left Y-axis ticks aligned to the 192px (h-48) bar plot */}
                    <div
                      aria-hidden="true"
                      className="mt-7 flex h-48 shrink-0 flex-col justify-between text-right font-mono text-xs leading-none text-ink-secondary tabular-nums"
                    >
                      <span>{formatCompactRupiah(maxDailyRevenue)}</span>
                      <span>{formatCompactRupiah(midpointDailyRevenue)}</span>
                      <span>Rp 0</span>
                    </div>

                    <div className="min-w-0 flex-1 overflow-x-auto pb-2">
                      <div className="relative w-max min-w-full px-6 pt-7">
                        {/* Horizontal reference lines at 100%, 50%, and 0% */}
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-x-0 top-7 flex h-48 flex-col justify-between"
                        >
                          <div className="border-t border-dashed border-border" />
                          <div className="border-t border-dashed border-border" />
                          <div className="border-b border-border" />
                        </div>

                        <div className="relative flex items-end justify-between gap-3">
                          {report.dailyTrend.map((point) => {
                            const isPeak =
                              maxDailyRevenue > 0 &&
                              point.revenue === maxDailyRevenue;
                            const hasRevenue =
                              maxDailyRevenue > 0 && point.revenue > 0;
                            const barHeightPct = hasRevenue
                              ? Math.max(
                                  (point.revenue / maxDailyRevenue) * 100,
                                  2,
                                )
                              : 0;
                            const fullLabel = `${formatDateOnlyId(point.date)}: ${formatMoneySafe(point.revenue)} (${point.transactionCount} transaksi)`;

                            return (
                              <div
                                key={point.date}
                                className="flex min-w-[32px] flex-1 flex-col items-center"
                              >
                                <div
                                  role="img"
                                  aria-label={fullLabel}
                                  title={fullLabel}
                                  className="relative flex h-48 w-full max-w-14 items-end justify-center"
                                >
                                  {hasRevenue ? (
                                    <div
                                      className={
                                        isPeak
                                          ? "relative w-full max-w-12 rounded-t-sm bg-primary"
                                          : "relative w-full max-w-12 rounded-t-sm bg-chart-2"
                                      }
                                      style={{ height: `${barHeightPct}%` }}
                                    >
                                      {isPeak ? (
                                        <span
                                          aria-hidden="true"
                                          className="absolute -top-6 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap font-mono text-xs font-bold text-primary tabular-nums"
                                        >
                                          {formatCompactRupiah(point.revenue)}
                                        </span>
                                      ) : showAllBarValues ? (
                                        <span
                                          aria-hidden="true"
                                          className="absolute -top-6 left-1/2 hidden -translate-x-1/2 whitespace-nowrap font-mono text-xs font-medium text-ink-secondary tabular-nums sm:block"
                                        >
                                          {formatCompactRupiah(point.revenue)}
                                        </span>
                                      ) : null}
                                    </div>
                                  ) : (
                                    <div className="h-0.5 w-full max-w-12 rounded-full bg-border" />
                                  )}
                                </div>
                                <span className="mt-2 whitespace-nowrap text-center text-xs text-ink-secondary tabular-nums">
                                  {formatShortDateId(point.date)}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3 text-xs text-ink-secondary">
                    <div className="flex flex-wrap items-center gap-4">
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className="inline-block size-2.5 rounded-xs bg-primary"
                        />
                        <span>Hari puncak</span>
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className="inline-block size-2.5 rounded-xs bg-chart-2"
                        />
                        <span>Hari reguler</span>
                      </span>
                    </div>
                    <p className="font-mono text-foreground tabular-nums">
                      Total periode:{" "}
                      <span className="font-bold">
                        {formatMoneySafe(totalTrendRevenue)}
                      </span>{" "}
                      ({totalTrendTransactions} transaksi)
                    </p>
                  </div>

                  <details className="rounded-lg border border-border bg-secondary/40">
                    <summary className="flex min-h-11 items-center justify-between px-4 py-2 text-sm font-semibold text-foreground">
                      <span>Lihat rincian tabel tren harian</span>
                      <span className="text-xs font-normal text-ink-secondary tabular-nums">
                        {report.dailyTrend.length} hari
                      </span>
                    </summary>
                    <div className="border-t border-border bg-card p-3">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Tanggal</TableHead>
                            <TableHead className="text-right">
                              Transaksi
                            </TableHead>
                            <TableHead className="text-right">Omzet</TableHead>
                            <TableHead className="w-[220px]">
                              Proporsi
                            </TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {report.dailyTrend.map((point) => {
                            const barPct =
                              maxDailyRevenue > 0
                                ? Math.round(
                                    (point.revenue / maxDailyRevenue) * 100,
                                  )
                                : 0;
                            return (
                              <TableRow key={point.date}>
                                <TableCell className="font-medium text-foreground">
                                  {formatDateOnlyId(point.date)}
                                </TableCell>
                                <TableCell className="text-right tabular-nums">
                                  {point.transactionCount}
                                </TableCell>
                                <TableCell className="text-right font-semibold text-foreground tabular-nums">
                                  {formatMoneySafe(point.revenue)}
                                </TableCell>
                                <TableCell>
                                  <div className="flex items-center gap-2">
                                    <div
                                      aria-hidden="true"
                                      className="h-2.5 flex-1 overflow-hidden rounded-full bg-secondary"
                                    >
                                      <div
                                        className={
                                          maxDailyRevenue > 0 &&
                                          point.revenue === maxDailyRevenue
                                            ? "h-full rounded-full bg-primary"
                                            : "h-full rounded-full bg-chart-2"
                                        }
                                        style={{ width: `${barPct}%` }}
                                      />
                                    </div>
                                    <span className="w-11 text-right text-xs text-ink-secondary tabular-nums">
                                      {barPct}%
                                    </span>
                                  </div>
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    </div>
                  </details>
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 2: Per Item */}
        <TabsContent value="items" className="min-w-0 space-y-4">
          <Alert variant="info">
            <Info className="size-4" strokeWidth={1.75} />
            <AlertTitle>Data historis mengikuti snapshot transaksi</AlertTitle>
            <AlertDescription>
              Nama item, satuan, dan harga satuan pada tabel ini mengikuti data
              saat transaksi terjadi, sehingga perubahan harga atau nama di
              katalog tidak mengubah histori penjualan.
            </AlertDescription>
          </Alert>

          <Card className="border border-border shadow-sm">
            <CardHeader>
              <CardTitle className="text-base font-bold text-foreground">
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
                    <ReportEmptyRow
                      colSpan={6}
                      icon={<Package className="size-5" strokeWidth={1.75} />}
                      message="Belum ada penjualan item pada rentang tanggal ini."
                    />
                  ) : (
                    report.byItem.map((row) => (
                      <TableRow
                        key={`${row.itemName}-${row.unitName}-${row.unitPrice}`}
                      >
                        <TableCell className="font-semibold text-foreground">
                          {row.itemName}
                        </TableCell>
                        <TableCell className="text-ink-secondary">
                          {row.unitName}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-ink-secondary">
                          {formatMoneySafe(row.unitPrice)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatQuantityDisplay(row.totalQuantity, true)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-ink-secondary">
                          {row.lineCount}
                        </TableCell>
                        <TableCell className="text-right font-semibold text-foreground tabular-nums">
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
          <Card className="border border-border shadow-sm">
            <CardHeader>
              <CardTitle className="text-base font-bold text-foreground">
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
                    <ReportEmptyRow
                      colSpan={4}
                      icon={<Tag className="size-5" strokeWidth={1.75} />}
                      message="Belum ada penjualan per kategori pada rentang tanggal ini."
                    />
                  ) : (
                    report.byCategory.map((row) => (
                      <TableRow key={row.categoryId ?? `none-${row.categoryName}`}>
                        <TableCell className="font-semibold text-foreground">
                          {row.categoryName}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatQuantityDisplay(row.totalQuantity, true)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums text-ink-secondary">
                          {row.lineCount}
                        </TableCell>
                        <TableCell className="text-right font-semibold text-foreground tabular-nums">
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

        {/* Tab 4: Shift Report */}
        <TabsContent value="shifts" className="min-w-0 space-y-4">
          <Card className="border border-border shadow-sm">
            <CardHeader>
              <CardTitle className="text-base font-bold text-foreground">
                Laporan Shift Kasir
              </CardTitle>
              <CardDescription>
                Rekonsiliasi modal awal, kas diharapkan, kas fisik, selisih, dan
                metode bayar tiap shift.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    {showOutletColumn ? <TableHead>Outlet</TableHead> : null}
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
                    <ReportEmptyRow
                      colSpan={showOutletColumn ? 10 : 9}
                      icon={<Clock className="size-5" strokeWidth={1.75} />}
                      message="Belum ada data shift pada rentang tanggal ini."
                    />
                  ) : (
                    report.shifts.map((shift) => (
                      <TableRow key={shift.id}>
                        {showOutletColumn ? (
                          <TableCell className="font-semibold text-foreground">
                            {shift.outletName}
                          </TableCell>
                        ) : null}
                        <TableCell className="text-foreground">
                          {shift.cashierName}
                        </TableCell>
                        <TableCell className="text-xs text-ink-secondary">
                          <div className="space-y-0.5">
                            <p>
                              Buka:{" "}
                              {formatReceiptDateTime(
                                shift.openedAt,
                                report.timezone,
                              )}
                            </p>
                            <p className="text-muted-foreground">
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
                          {shift.status === "open" ? (
                            <Badge variant="success">
                              <Check className="size-3" strokeWidth={1.75} />
                              <span>Terbuka</span>
                            </Badge>
                          ) : (
                            <Badge variant="neutral">
                              <MinusCircle
                                className="size-3"
                                strokeWidth={1.75}
                              />
                              <span>Ditutup</span>
                            </Badge>
                          )}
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
                            <span className="text-muted-foreground">-</span>
                          ) : (
                            <div className="flex max-w-[240px] flex-wrap gap-1 whitespace-normal">
                              {shift.paymentBreakdown.map((pm) => (
                                <Badge
                                  key={`${shift.id}-${pm.methodName}-${pm.methodType}`}
                                  variant="outline"
                                  className="border-border bg-secondary text-foreground tabular-nums"
                                >
                                  {pm.methodName}:{" "}
                                  {formatMoneySafe(pm.totalAmount)} (
                                  {pm.transactionCount})
                                </Badge>
                              ))}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="max-w-[200px] whitespace-normal text-xs text-ink-secondary">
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