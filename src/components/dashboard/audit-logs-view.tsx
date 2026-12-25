"use client";

import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Eye,
  Info,
  Loader2,
  RotateCcw,
  Search,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  formatReceiptDateTime,
  type ApiErrorPayload,
} from "@/components/pos/pos-types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import type { TenantTimezone } from "@/db/schema.mysql";
import { TIMEZONE_SHORT_LABELS } from "@/lib/constants/business";

export interface SerializedAuditLogDto {
  id: string;
  tenantId: string;
  actorId: string | null;
  actorNameSnapshot: string;
  action: string;
  entityType: string;
  entityId: string;
  beforeValue: Record<string, unknown> | null;
  afterValue: Record<string, unknown> | null;
  createdAt: string;
}

export interface SerializedAuditLogListResult {
  items: SerializedAuditLogDto[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  filters: {
    actions: string[];
    entityTypes: string[];
  };
}

interface AuditLogsViewProps {
  tenantName: string;
  timezone: TenantTimezone;
  initialData: SerializedAuditLogListResult;
}

interface AppliedAuditFilters {
  action: string;
  entityType: string;
  dateFrom: string;
  dateTo: string;
}

const ALL_FILTER_VALUE = "__all__";
const DEFAULT_LIMIT = 25;

function shortenEntityId(id: string): string {
  if (id.length <= 16) {
    return id;
  }
  return `${id.slice(0, 8)}...${id.slice(-4)}`;
}

function formatJsonBlock(value: Record<string, unknown> | null): string {
  if (value === null) {
    return "null";
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function mergeUniqueSorted(existing: string[], incoming: string[]): string[] {
  const merged = new Set<string>([...existing, ...incoming]);
  return Array.from(merged).sort((left, right) => left.localeCompare(right));
}

export function AuditLogsView({
  tenantName,
  timezone,
  initialData,
}: AuditLogsViewProps) {
  const [data, setData] = useState<SerializedAuditLogListResult>(initialData);
  const [availableActions, setAvailableActions] = useState<string[]>(
    initialData.filters.actions,
  );
  const [availableEntityTypes, setAvailableEntityTypes] = useState<string[]>(
    initialData.filters.entityTypes,
  );

  const [actionFilter, setActionFilter] = useState(ALL_FILTER_VALUE);
  const [entityTypeFilter, setEntityTypeFilter] = useState(ALL_FILTER_VALUE);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [appliedFilters, setAppliedFilters] = useState<AppliedAuditFilters>({
    action: ALL_FILTER_VALUE,
    entityType: ALL_FILTER_VALUE,
    dateFrom: "",
    dateTo: "",
  });

  const [selectedLog, setSelectedLog] = useState<SerializedAuditLogDto | null>(
    null,
  );
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  async function fetchAuditLogs(
    filters: AppliedAuditFilters,
    page: number,
  ) {
    if (filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo) {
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
        page: String(page),
        limit: String(DEFAULT_LIMIT),
      });

      if (filters.action !== ALL_FILTER_VALUE) {
        query.set("action", filters.action);
      }
      if (filters.entityType !== ALL_FILTER_VALUE) {
        query.set("entityType", filters.entityType);
      }
      if (filters.dateFrom) {
        query.set("dateFrom", filters.dateFrom);
      }
      if (filters.dateTo) {
        query.set("dateTo", filters.dateTo);
      }

      const response = await fetch(`/api/audit-logs?${query.toString()}`, {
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
        setErrorMessage(payload.error ?? "Gagal memuat log audit.");
        return;
      }

      const payload = (await response.json()) as {
        auditLogs: SerializedAuditLogListResult;
      };
      setData(payload.auditLogs);
      setAvailableActions((prev) =>
        mergeUniqueSorted(prev, payload.auditLogs.filters.actions),
      );
      setAvailableEntityTypes((prev) =>
        mergeUniqueSorted(prev, payload.auditLogs.filters.entityTypes),
      );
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

  function handleApplyFilters() {
    const nextFilters: AppliedAuditFilters = {
      action: actionFilter,
      entityType: entityTypeFilter,
      dateFrom,
      dateTo,
    };
    setAppliedFilters(nextFilters);
    void fetchAuditLogs(nextFilters, 1);
  }

  function handleResetFilters() {
    const emptyFilters: AppliedAuditFilters = {
      action: ALL_FILTER_VALUE,
      entityType: ALL_FILTER_VALUE,
      dateFrom: "",
      dateTo: "",
    };
    setActionFilter(ALL_FILTER_VALUE);
    setEntityTypeFilter(ALL_FILTER_VALUE);
    setDateFrom("");
    setDateTo("");
    setAppliedFilters(emptyFilters);
    void fetchAuditLogs(emptyFilters, 1);
  }

  function handlePageChange(nextPage: number) {
    void fetchAuditLogs(appliedFilters, nextPage);
  }

  const { page, total, totalPages } = data.pagination;
  const canGoPrev = page > 1 && !isLoading;
  const canGoNext = totalPages > 0 && page < totalPages && !isLoading;

  return (
    <div className="min-w-0 space-y-6">
      <div className="min-w-0">
        <h1 className="text-2xl font-bold tracking-tight text-foreground">
          Log Audit
        </h1>
        <p className="mt-1 text-sm text-ink-secondary">
          Jejak aktivitas sensitif pada{" "}
          <span className="font-semibold text-foreground">{tenantName}</span>{" "}
          (zona {TIMEZONE_SHORT_LABELS[timezone]}).
        </p>
      </div>

      {/* Read-only notice */}
      <Alert variant="info">
        <Info className="size-4" strokeWidth={1.75} />
        <AlertTitle>Catatan Permanen (Hanya Baca)</AlertTitle>
        <AlertDescription>
          Log audit bersifat permanen, hanya dapat dibaca oleh Pemilik usaha,
          dan tidak dapat diubah atau dihapus.
        </AlertDescription>
      </Alert>

      {/* Filter Bar */}
      <Card className="border border-border shadow-sm">
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="audit-action">Aksi</Label>
              <Select value={actionFilter} onValueChange={setActionFilter}>
                <SelectTrigger
                  id="audit-action"
                  className="min-h-11 w-full border-control-border bg-card"
                >
                  <SelectValue placeholder="Semua aksi" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_FILTER_VALUE}>Semua aksi</SelectItem>
                  {availableActions.map((action) => (
                    <SelectItem key={action} value={action}>
                      {action}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="audit-entity">Entitas</Label>
              <Select
                value={entityTypeFilter}
                onValueChange={setEntityTypeFilter}
              >
                <SelectTrigger
                  id="audit-entity"
                  className="min-h-11 w-full border-control-border bg-card"
                >
                  <SelectValue placeholder="Semua entitas" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_FILTER_VALUE}>
                    Semua entitas
                  </SelectItem>
                  {availableEntityTypes.map((entityType) => (
                    <SelectItem key={entityType} value={entityType}>
                      {entityType}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="audit-date-from">Dari Tanggal</Label>
              <Input
                id="audit-date-from"
                type="date"
                value={dateFrom}
                onChange={(event) => setDateFrom(event.target.value)}
                className="min-h-11 border-control-border bg-card"
              />
            </div>

            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="audit-date-to">Sampai Tanggal</Label>
              <Input
                id="audit-date-to"
                type="date"
                value={dateTo}
                onChange={(event) => setDateTo(event.target.value)}
                className="min-h-11 border-control-border bg-card"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              onClick={handleApplyFilters}
              disabled={isLoading}
              className="min-h-11 bg-primary text-primary-foreground hover:bg-primary-hover"
            >
              {isLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Search className="h-4 w-4" />
              )}
              <span>Terapkan</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              onClick={handleResetFilters}
              disabled={isLoading}
              className="min-h-11 border-control-border text-foreground hover:bg-secondary"
            >
              <RotateCcw className="h-4 w-4" />
              <span>Reset</span>
            </Button>
          </div>

          {errorMessage ? (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertTitle>Gagal memuat log audit</AlertTitle>
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
      </Card>

      {/* Audit Table */}
      <Card className="border border-border shadow-sm">
        <CardContent className="space-y-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Waktu</TableHead>
                <TableHead>Pelaku</TableHead>
                <TableHead>Aksi</TableHead>
                <TableHead>Entitas</TableHead>
                <TableHead>ID Entitas</TableHead>
                <TableHead className="text-right">Detail</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={6} className="py-10 text-center">
                    <div className="flex flex-col items-center justify-center gap-2.5">
                      <div
                        aria-hidden="true"
                        className="inline-flex size-10 items-center justify-center rounded-[10px] bg-secondary text-ink-secondary"
                      >
                        <Search className="size-5" strokeWidth={1.75} />
                      </div>
                      <p className="text-sm text-ink-secondary">
                        Tidak ada catatan audit yang sesuai dengan filter saat
                        ini.
                      </p>
                    </div>
                  </TableCell>
                </TableRow>
              ) : (
                data.items.map((log) => (
                  <TableRow key={log.id}>
                    <TableCell className="text-xs text-ink-secondary tabular-nums">
                      {formatReceiptDateTime(log.createdAt, timezone)}
                    </TableCell>
                    <TableCell>
                      <div className="min-w-0">
                        <p className="font-medium text-foreground">
                          {log.actorNameSnapshot}
                        </p>
                        {log.actorId === null ? (
                          <p className="text-xs text-muted-foreground">Sistem</p>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant="outline"
                        className="border-border bg-secondary font-mono text-xs text-foreground"
                      >
                        {log.action}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-foreground">
                      {log.entityType}
                    </TableCell>
                    <TableCell>
                      <span
                        title={log.entityId}
                        className="font-mono text-xs text-ink-secondary"
                      >
                        {shortenEntityId(log.entityId)}
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setSelectedLog(log)}
                        className="min-h-11 border-control-border text-foreground hover:bg-secondary"
                      >
                        <Eye className="h-4 w-4" />
                        <span>Lihat Detail</span>
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>

          {/* Pagination Footer */}
          <div className="flex min-w-0 flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-ink-secondary tabular-nums">
              {totalPages === 0
                ? `Halaman 0 dari 0 (Total ${total})`
                : `Halaman ${page} dari ${totalPages} (Total ${total})`}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => handlePageChange(page - 1)}
                disabled={!canGoPrev}
                className="min-h-11 border-control-border text-foreground hover:bg-secondary"
              >
                <ChevronLeft className="h-4 w-4" />
                <span>Sebelumnya</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => handlePageChange(page + 1)}
                disabled={!canGoNext}
                className="min-h-11 border-control-border text-foreground hover:bg-secondary"
              >
                <span>Berikutnya</span>
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Detail Dialog */}
      <Dialog
        open={selectedLog !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedLog(null);
          }
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-foreground">
              Detail Log Audit
            </DialogTitle>
            <DialogDescription>
              Perbandingan nilai sebelum dan sesudah perubahan data.
            </DialogDescription>
          </DialogHeader>

          {selectedLog ? (
            <div className="min-w-0 space-y-4">
              <div className="grid grid-cols-1 gap-3 rounded-xl border border-border bg-secondary p-3 text-sm sm:grid-cols-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                    Waktu
                  </p>
                  <p className="mt-0.5 font-medium text-foreground tabular-nums">
                    {formatReceiptDateTime(selectedLog.createdAt, timezone)}
                  </p>
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                    Pelaku
                  </p>
                  <p className="mt-0.5 font-medium text-foreground">
                    {selectedLog.actorNameSnapshot}
                    {selectedLog.actorId === null ? " (Sistem)" : ""}
                  </p>
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                    Aksi &amp; Entitas
                  </p>
                  <p className="mt-0.5 break-all font-mono text-xs text-foreground">
                    {selectedLog.action} / {selectedLog.entityType}
                  </p>
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                    ID Entitas
                  </p>
                  <p className="mt-0.5 break-all font-mono text-xs text-foreground">
                    {selectedLog.entityId}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="min-w-0 space-y-1.5">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                    Nilai Sebelum
                  </p>
                  <pre className="max-h-80 overflow-auto rounded-xl border border-border bg-secondary p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
                    {formatJsonBlock(selectedLog.beforeValue)}
                  </pre>
                </div>
                <div className="min-w-0 space-y-1.5">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                    Nilai Sesudah
                  </p>
                  <pre className="max-h-80 overflow-auto rounded-xl border border-emerald-200 bg-emerald-50/40 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
                    {formatJsonBlock(selectedLog.afterValue)}
                  </pre>
                </div>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}