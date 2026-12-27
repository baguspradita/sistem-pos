"use client";

import {
  AlertCircle,
  Check,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  Upload,
  XCircle,
} from "lucide-react";
import { useState, type ChangeEvent } from "react";
import { toast } from "sonner";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { MAX_CSV_TEXT_LENGTH } from "@/lib/validators/catalog";
import type { CsvImportResult } from "@/services/catalog.service";
import { formatRupiah, type ApiErrorPayload } from "./catalog-types";

interface CatalogImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImported: () => void;
}

type ImportApiResponse = Partial<CsvImportResult> & ApiErrorPayload;

function ImportDialogBody({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: () => void;
}) {
  const [fileName, setFileName] = useState<string | null>(null);
  const [csvText, setCsvText] = useState("");
  const [activeAction, setActiveAction] = useState<"dryRun" | "commit" | null>(
    null,
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<CsvImportResult | null>(null);

  const isBusy = activeAction !== null;

  async function handleFileSelect(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    setErrorMessage(null);
    setImportResult(null);

    if (!file) {
      setFileName(null);
      return;
    }

    try {
      const content = await file.text();
      if (content.length > MAX_CSV_TEXT_LENGTH) {
        setErrorMessage(
          `Ukuran konten CSV melebihi batas maksimal ${MAX_CSV_TEXT_LENGTH.toLocaleString("id-ID")} karakter.`,
        );
        return;
      }
      setFileName(file.name);
      setCsvText(content);
    } catch {
      setErrorMessage("Gagal membaca file CSV yang dipilih.");
    }
  }

  function handleCsvTextChange(value: string) {
    setCsvText(value);
    setErrorMessage(null);
    setImportResult(null);
  }

  async function runImportRequest(dryRun: boolean) {
    setErrorMessage(null);

    if (csvText.trim().length === 0) {
      setErrorMessage("Pilih file CSV atau tempel konten CSV terlebih dahulu.");
      return;
    }

    if (csvText.length > MAX_CSV_TEXT_LENGTH) {
      setErrorMessage(
        `Ukuran konten CSV melebihi batas maksimal ${MAX_CSV_TEXT_LENGTH.toLocaleString("id-ID")} karakter.`,
      );
      return;
    }

    setActiveAction(dryRun ? "dryRun" : "commit");

    try {
      const response = await fetch("/api/items/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csvText, dryRun }),
      });

      const payload = (await response.json().catch(() => ({}))) as ImportApiResponse;

      const hasStructuredResult =
        typeof payload.totalRows === "number" &&
        Array.isArray(payload.errors) &&
        Array.isArray(payload.preview);

      const structuredResult: CsvImportResult | null = hasStructuredResult
        ? {
            dryRun: payload.dryRun ?? dryRun,
            totalRows: payload.totalRows ?? 0,
            validCount: payload.validCount ?? 0,
            errorCount: payload.errorCount ?? 0,
            importedCount: payload.importedCount ?? 0,
            createdCategoriesCount: payload.createdCategoriesCount ?? 0,
            errors: payload.errors ?? [],
            preview: payload.preview ?? [],
          }
        : null;

      if (!response.ok) {
        if (structuredResult) {
          setImportResult(structuredResult);
        }
        setErrorMessage(
          payload.error ?? "Validasi atau impor CSV gagal diproses.",
        );
        return;
      }

      if (!structuredResult) {
        setErrorMessage("Respons server tidak sesuai format impor CSV.");
        return;
      }

      setImportResult(structuredResult);

      if (!dryRun) {
        const successMessage =
          structuredResult.createdCategoriesCount > 0
            ? `${structuredResult.importedCount} item berhasil diimpor dan ${structuredResult.createdCategoriesCount} kategori baru ditambahkan.`
            : `${structuredResult.importedCount} item berhasil diimpor ke katalog.`;
        toast.success(successMessage);
        onImported();
        onClose();
      }
    } catch {
      setErrorMessage("Tidak dapat terhubung ke server.");
    } finally {
      setActiveAction(null);
    }
  }

  const canCommitImport =
    !isBusy &&
    csvText.trim().length > 0 &&
    !(importResult !== null && importResult.errorCount > 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-muted/40 p-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1 text-xs text-muted-foreground">
          <p className="font-semibold text-foreground">
            Format Kolom CSV Katalog
          </p>
          <p>
            Kolom wajib: <code>nama</code>, <code>tipe</code> (barang/jasa),{" "}
            <code>satuan</code>, <code>harga_jual</code>. Opsional:{" "}
            <code>kategori</code>, <code>sku</code>, <code>barcode</code>,{" "}
            <code>lacak_stok</code>, <code>favorit</code>.
          </p>
        </div>
        <Button asChild variant="outline" className="shrink-0">
          <a href="/api/items/import" download="template-impor-katalog.csv">
            <Download className="h-4 w-4" />
            <span>Unduh Template CSV</span>
          </a>
        </Button>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="import-csv-file">Unggah File CSV (.csv)</Label>
        <Input
          id="import-csv-file"
          type="file"
          accept=".csv,text/csv"
          onChange={handleFileSelect}
          disabled={isBusy}
          className="cursor-pointer py-2 file:mr-3 file:rounded-md file:bg-muted file:px-3 file:py-1 file:text-xs file:font-semibold"
        />
        {fileName ? (
          <p className="text-xs text-muted-foreground">
            File dipilih: <span className="font-medium">{fileName}</span>
          </p>
        ) : null}
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="import-csv-textarea">
          Isi CSV (Bisa Langsung Ditempel atau Diedit)
        </Label>
        <Textarea
          id="import-csv-textarea"
          rows={6}
          value={csvText}
          onChange={(event) => handleCsvTextChange(event.target.value)}
          disabled={isBusy}
          placeholder={`nama,tipe,satuan,kategori,sku,barcode,harga_jual,lacak_stok,favorit\nKopi Susu Gula Aren,barang,pcs,Minuman,KOP-001,8991001000011,18000,ya,ya`}
          className="font-mono text-xs"
        />
      </div>

      {errorMessage ? (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Impor CSV Memerlukan Perbaikan</AlertTitle>
          <AlertDescription>{errorMessage}</AlertDescription>
        </Alert>
      ) : null}

      {importResult ? (
        <div className="space-y-3 rounded-xl border border-border bg-card p-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">
              Total baris: {importResult.totalRows}
            </Badge>
            <Badge variant="success">
              <Check className="size-3" strokeWidth={1.75} />
              <span>Valid: {importResult.validCount}</span>
            </Badge>
            <Badge
              variant={importResult.errorCount > 0 ? "danger" : "neutral"}
            >
              {importResult.errorCount > 0 ? (
                <XCircle className="size-3" strokeWidth={1.75} />
              ) : null}
              <span>Error: {importResult.errorCount}</span>
            </Badge>
          </div>

          {importResult.errorCount === 0 && importResult.validCount > 0 ? (
            <Alert variant="success">
              <CheckCircle2 className="size-4" strokeWidth={1.75} />
              <AlertTitle>Validasi Berhasil</AlertTitle>
              <AlertDescription>
                Semua {importResult.validCount} baris valid dan siap diimpor ke
                katalog.
              </AlertDescription>
            </Alert>
          ) : null}

          {importResult.errors.length > 0 ? (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-destructive">
                Daftar Kesalahan Per Baris ({importResult.errors.length}):
              </p>
              <div className="max-h-48 overflow-y-auto rounded-lg border border-destructive/30 bg-destructive/5 p-2.5">
                <ul className="space-y-1.5 text-xs">
                  {importResult.errors.map((err, index) => (
                    <li
                      key={`${err.row}-${err.field ?? "row"}-${index}`}
                      className="flex flex-wrap items-start gap-2 text-destructive"
                    >
                      <Badge variant="destructive" className="shrink-0">
                        Baris {err.row}
                      </Badge>
                      {err.field ? (
                        <Badge variant="outline" className="shrink-0">
                          {err.field}
                        </Badge>
                      ) : null}
                      <span>{err.message}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : null}

          {importResult.preview.length > 0 ? (
            <div className="space-y-2">
              <p className="text-xs font-semibold text-muted-foreground">
                Pratinjau Item Valid (menampilkan {importResult.preview.length}{" "}
                dari {importResult.validCount} baris):
              </p>
              <div className="max-h-56 overflow-y-auto rounded-lg border border-border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Baris</TableHead>
                      <TableHead>Nama</TableHead>
                      <TableHead>Tipe</TableHead>
                      <TableHead>Kategori</TableHead>
                      <TableHead>Satuan</TableHead>
                      <TableHead className="text-right">Harga</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {importResult.preview.map((row) => (
                      <TableRow key={row.row}>
                        <TableCell className="tabular-nums">
                          {row.row}
                        </TableCell>
                        <TableCell className="font-medium">
                          {row.name}
                        </TableCell>
                        <TableCell>
                          {row.type === "barang" ? "Barang" : "Jasa"}
                        </TableCell>
                        <TableCell>
                          {row.categoryName ?? "Tanpa kategori"}
                        </TableCell>
                        <TableCell>{row.unitName}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatRupiah(row.price)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <DialogFooter className="pt-2">
        <Button
          type="button"
          variant="outline"
          onClick={onClose}
          disabled={isBusy}
        >
          Tutup
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={isBusy || csvText.trim().length === 0}
          onClick={() => void runImportRequest(true)}
        >
          {activeAction === "dryRun" ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Memvalidasi...</span>
            </>
          ) : (
            <>
              <FileSpreadsheet className="h-4 w-4" />
              <span>Validasi File</span>
            </>
          )}
        </Button>
        <Button
          type="button"
          disabled={!canCommitImport}
          onClick={() => void runImportRequest(false)}
        >
          {activeAction === "commit" ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Mengimpor...</span>
            </>
          ) : (
            <>
              <Upload className="h-4 w-4" />
              <span>Impor Item</span>
            </>
          )}
        </Button>
      </DialogFooter>
    </div>
  );
}

export function CatalogImportDialog({
  open,
  onOpenChange,
  onImported,
}: CatalogImportDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4 text-primary" />
            <span>Impor Katalog dari CSV</span>
          </DialogTitle>
          <DialogDescription>
            Unggah file CSV untuk menambahkan banyak item sekaligus. Jalankan
            validasi terlebih dahulu untuk memeriksa kesalahan per baris.
          </DialogDescription>
        </DialogHeader>

        {open ? (
          <ImportDialogBody
            onClose={() => onOpenChange(false)}
            onImported={onImported}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
