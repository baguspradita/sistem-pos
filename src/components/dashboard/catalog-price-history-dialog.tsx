"use client";

import {
  AlertCircle,
  ArrowDownRight,
  ArrowUpRight,
  History,
  Loader2,
  Minus,
  RefreshCw,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import {
  formatDateTimeInTimezone,
  formatRupiah,
  type ApiErrorPayload,
  type SerializedItemDetail,
  type SerializedItemSummary,
} from "./catalog-types";

interface CatalogPriceHistoryDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  item: SerializedItemSummary | null;
  timezone: TenantTimezone;
}

type HistoryLoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; detail: SerializedItemDetail };

function PriceHistoryBody({
  item,
  timezone,
  onRetry,
}: {
  item: SerializedItemSummary;
  timezone: TenantTimezone;
  onRetry: () => void;
}) {
  const [state, setState] = useState<HistoryLoadState>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();

    async function loadDetail() {
      try {
        const response = await fetch(`/api/items/${item.id}`, {
          signal: controller.signal,
        });
        const payload = (await response.json().catch(() => ({}))) as {
          item?: SerializedItemDetail;
        } & ApiErrorPayload;

        if (!response.ok || !payload.item) {
          setState({
            status: "error",
            message: payload.error ?? "Gagal memuat riwayat harga item.",
          });
          return;
        }

        setState({ status: "ready", detail: payload.item });
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setState({
          status: "error",
          message: "Tidak dapat terhubung ke server.",
        });
      }
    }

    void loadDetail();
    return () => controller.abort();
  }, [item.id]);

  if (state.status === "loading") {
    return (
      <div className="flex min-h-40 flex-col items-center justify-center gap-2 text-muted-foreground">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
        <p className="text-sm">Memuat riwayat perubahan harga...</p>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="space-y-3">
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Gagal memuat riwayat</AlertTitle>
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
        <div className="flex justify-end">
          <Button type="button" variant="outline" onClick={onRetry}>
            <RefreshCw className="h-4 w-4" />
            <span>Coba Lagi</span>
          </Button>
        </div>
      </div>
    );
  }

  const history = state.detail.priceHistory;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-sm">
        <div className="min-w-0">
          <p className="truncate font-semibold text-foreground">
            {state.detail.name}
          </p>
          <p className="text-xs text-muted-foreground">
            Satuan: {state.detail.unit.name} ({state.detail.unit.symbol})
            {state.detail.sku ? ` • SKU: ${state.detail.sku}` : ""}
          </p>
        </div>
        <Badge variant="outline" className="font-semibold tabular-nums">
          Harga saat ini: {formatRupiah(state.detail.price)}
        </Badge>
      </div>

      {history.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
          Belum ada catatan perubahan harga untuk item ini.
        </div>
      ) : (
        <div className="rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  Tanggal ({TIMEZONE_SHORT_LABELS[timezone]})
                </TableHead>
                <TableHead className="text-right">Harga Lama</TableHead>
                <TableHead className="text-right">Harga Baru</TableHead>
                <TableHead>Pelaku</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {history.map((entry) => {
                const isInitial = entry.oldPrice === entry.newPrice;
                const priceIncreased = entry.newPrice > entry.oldPrice;

                return (
                  <TableRow key={entry.id}>
                    <TableCell className="text-xs sm:text-sm">
                      {formatDateTimeInTimezone(entry.createdAt, timezone)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">
                      {formatRupiah(entry.oldPrice)}
                    </TableCell>
                    <TableCell className="text-right tabular-nums font-semibold">
                      <div className="flex flex-col items-end gap-1">
                        <span>{formatRupiah(entry.newPrice)}</span>
                        {isInitial ? (
                          <Badge variant="neutral">
                            <Minus className="size-3" strokeWidth={1.75} />
                            <span>Harga awal</span>
                          </Badge>
                        ) : priceIncreased ? (
                          <Badge variant="warning">
                            <ArrowUpRight
                              className="size-3"
                              strokeWidth={1.75}
                            />
                            <span>
                              Naik{" "}
                              {formatRupiah(
                                Math.abs(entry.newPrice - entry.oldPrice),
                              )}
                            </span>
                          </Badge>
                        ) : (
                          <Badge variant="success">
                            <ArrowDownRight
                              className="size-3"
                              strokeWidth={1.75}
                            />
                            <span>
                              Turun{" "}
                              {formatRupiah(
                                Math.abs(entry.newPrice - entry.oldPrice),
                              )}
                            </span>
                          </Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>{entry.changedByName ?? "Sistem"}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

export function CatalogPriceHistoryDialog({
  open,
  onOpenChange,
  item,
  timezone,
}: CatalogPriceHistoryDialogProps) {
  const [reloadVersion, setReloadVersion] = useState(0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History className="h-4 w-4 text-primary" />
            <span>Riwayat Harga Item</span>
          </DialogTitle>
          <DialogDescription>
            Catatan kronologis perubahan harga jual dalam zona waktu usaha (
            {TIMEZONE_SHORT_LABELS[timezone]}).
          </DialogDescription>
        </DialogHeader>

        {open && item ? (
          <PriceHistoryBody
            key={`${item.id}-${reloadVersion}`}
            item={item}
            timezone={timezone}
            onRetry={() => setReloadVersion((prev) => prev + 1)}
          />
        ) : null}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Tutup
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
