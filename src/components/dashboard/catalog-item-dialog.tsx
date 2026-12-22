"use client";

import { AlertCircle, Loader2, Save } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { ItemType } from "@/db/schema.mysql";
import {
  createItemSchema,
  MAX_ITEM_PRICE,
  updateItemSchema,
} from "@/lib/validators/catalog";
import {
  formatRupiah,
  parseNonNegativeInteger,
  type ApiErrorPayload,
  type SerializedCategory,
  type SerializedItemSummary,
  type SerializedUnit,
} from "./catalog-types";

interface CatalogItemDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingItem: SerializedItemSummary | null;
  categories: SerializedCategory[];
  units: SerializedUnit[];
  moduleStock: boolean;
  onSaved: (item: SerializedItemSummary, isEdit: boolean) => void;
}

const NO_CATEGORY_VALUE = "none";

function resolveDefaultUnitId(
  editingItem: SerializedItemSummary | null,
  units: readonly SerializedUnit[],
): string {
  if (editingItem) {
    return editingItem.unitId;
  }
  const pcsUnit = units.find((unit) => unit.symbol.toLowerCase() === "pcs");
  return pcsUnit?.id ?? units[0]?.id ?? "";
}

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

interface CatalogItemFormBodyProps {
  editingItem: SerializedItemSummary | null;
  categories: SerializedCategory[];
  units: SerializedUnit[];
  moduleStock: boolean;
  onClose: () => void;
  onSaved: (item: SerializedItemSummary, isEdit: boolean) => void;
}

function CatalogItemFormBody({
  editingItem,
  categories,
  units,
  moduleStock,
  onClose,
  onSaved,
}: CatalogItemFormBodyProps) {
  const isEdit = editingItem !== null;

  const [type, setType] = useState<ItemType>(editingItem?.type ?? "barang");
  const [name, setName] = useState(editingItem?.name ?? "");
  const [sku, setSku] = useState(editingItem?.sku ?? "");
  const [barcode, setBarcode] = useState(editingItem?.barcode ?? "");
  const [categoryId, setCategoryId] = useState<string>(
    editingItem?.categoryId ?? NO_CATEGORY_VALUE,
  );
  const [unitId, setUnitId] = useState<string>(() =>
    resolveDefaultUnitId(editingItem, units),
  );
  const [priceInput, setPriceInput] = useState(
    editingItem ? String(editingItem.price) : "",
  );
  const [trackStock, setTrackStock] = useState<boolean>(
    editingItem
      ? editingItem.type === "jasa"
        ? false
        : editingItem.trackStock
      : true,
  );
  const [isFavorite, setIsFavorite] = useState<boolean>(
    editingItem?.isFavorite ?? false,
  );

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});

  const parsedPricePreview = parseNonNegativeInteger(priceInput);

  function handleTypeChange(nextType: ItemType) {
    setType(nextType);
    if (nextType === "jasa") {
      setTrackStock(false);
      return;
    }
    setTrackStock(
      editingItem && editingItem.type === "barang"
        ? editingItem.trackStock
        : true,
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setFieldErrors({});

    if (units.length === 0 || !unitId) {
      setFieldErrors({
        unitId: ["Tambahkan minimal satu satuan terlebih dahulu."],
      });
      return;
    }

    const parsedPrice = parseNonNegativeInteger(priceInput);
    const candidatePayload = {
      type,
      name: name.trim(),
      sku: sku.trim() === "" ? null : sku.trim(),
      barcode: barcode.trim() === "" ? null : barcode.trim(),
      categoryId: categoryId === NO_CATEGORY_VALUE ? null : categoryId,
      unitId,
      price: parsedPrice === null ? Number.NaN : parsedPrice,
      trackStock: type === "jasa" ? false : trackStock,
      isFavorite,
    };

    const validation = isEdit
      ? updateItemSchema.safeParse(candidatePayload)
      : createItemSchema.safeParse(candidatePayload);

    if (!validation.success) {
      const mappedErrors = mapZodIssuesToFieldErrors(validation.error.issues);
      if (priceInput.trim() === "") {
        mappedErrors.price = ["Harga jual wajib diisi."];
      } else if (parsedPrice === null) {
        mappedErrors.price = ["Harga jual harus berupa bilangan bulat Rupiah."];
      }
      setFieldErrors(mappedErrors);
      setFormError(
        validation.error.issues[0]?.message ?? "Periksa kembali data item Anda.",
      );
      return;
    }

    setIsSubmitting(true);
    try {
      const endpoint = isEdit ? `/api/items/${editingItem.id}` : "/api/items";
      const method = isEdit ? "PATCH" : "POST";

      const response = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validation.data),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        item?: SerializedItemSummary;
      } & ApiErrorPayload;

      if (!response.ok || !payload.item) {
        const message =
          payload.error ??
          (isEdit
            ? "Gagal memperbarui data item."
            : "Gagal menambahkan item baru.");
        setFormError(message);
        if (payload.details) {
          setFieldErrors(payload.details);
        }
        return;
      }

      toast.success(
        isEdit
          ? `Item "${payload.item.name}" berhasil diperbarui.`
          : `Item "${payload.item.name}" berhasil ditambahkan.`,
      );
      onSaved(payload.item, isEdit);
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
          <AlertTitle>Gagal menyimpan item</AlertTitle>
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      ) : null}

      {units.length === 0 ? (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Satuan belum tersedia</AlertTitle>
          <AlertDescription>
            Buat satuan terlebih dahulu melalui tombol Kategori &amp; Satuan
            sebelum menambah item.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="item-type">Tipe Item</Label>
          <Select
            value={type}
            onValueChange={(value) => handleTypeChange(value as ItemType)}
          >
            <SelectTrigger id="item-type" className="w-full">
              <SelectValue placeholder="Pilih tipe item" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="barang">Barang (Produk Fisik)</SelectItem>
              <SelectItem value="jasa">Jasa / Layanan</SelectItem>
            </SelectContent>
          </Select>
          {fieldErrors.type?.[0] ? (
            <p className="text-xs text-destructive">{fieldErrors.type[0]}</p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="item-unit">Satuan</Label>
          <Select
            value={unitId}
            onValueChange={setUnitId}
            disabled={units.length === 0}
          >
            <SelectTrigger id="item-unit" className="w-full">
              <SelectValue placeholder="Pilih satuan" />
            </SelectTrigger>
            <SelectContent>
              {units.map((unit) => (
                <SelectItem key={unit.id} value={unit.id}>
                  {unit.name} ({unit.symbol})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {fieldErrors.unitId?.[0] ? (
            <p className="text-xs text-destructive">{fieldErrors.unitId[0]}</p>
          ) : null}
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="item-name">Nama Item</Label>
        <Input
          id="item-name"
          type="text"
          required
          maxLength={160}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Contoh: Kopi Susu Gula Aren"
          aria-invalid={Boolean(fieldErrors.name?.[0])}
        />
        {fieldErrors.name?.[0] ? (
          <p className="text-xs text-destructive">{fieldErrors.name[0]}</p>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="item-category">Kategori (Opsional)</Label>
          <Select value={categoryId} onValueChange={setCategoryId}>
            <SelectTrigger id="item-category" className="w-full">
              <SelectValue placeholder="Pilih kategori" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_CATEGORY_VALUE}>Tanpa kategori</SelectItem>
              {categories.map((category) => (
                <SelectItem key={category.id} value={category.id}>
                  {category.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {fieldErrors.categoryId?.[0] ? (
            <p className="text-xs text-destructive">
              {fieldErrors.categoryId[0]}
            </p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="item-price">Harga Jual (Rp)</Label>
          <Input
            id="item-price"
            type="number"
            inputMode="numeric"
            min={0}
            max={MAX_ITEM_PRICE}
            step={1}
            required
            value={priceInput}
            onChange={(event) => setPriceInput(event.target.value)}
            placeholder="Contoh: 18000"
            aria-invalid={Boolean(fieldErrors.price?.[0])}
          />
          {parsedPricePreview !== null ? (
            <p className="text-xs text-muted-foreground">
              Tampilan harga: {formatRupiah(parsedPricePreview)}
            </p>
          ) : null}
          {fieldErrors.price?.[0] ? (
            <p className="text-xs text-destructive">{fieldErrors.price[0]}</p>
          ) : null}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="item-sku">SKU (Opsional)</Label>
          <Input
            id="item-sku"
            type="text"
            maxLength={64}
            value={sku}
            onChange={(event) => setSku(event.target.value)}
            placeholder="Contoh: KOP-001"
            aria-invalid={Boolean(fieldErrors.sku?.[0])}
          />
          {fieldErrors.sku?.[0] ? (
            <p className="text-xs text-destructive">{fieldErrors.sku[0]}</p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="item-barcode">Barcode (Opsional)</Label>
          <Input
            id="item-barcode"
            type="text"
            maxLength={64}
            value={barcode}
            onChange={(event) => setBarcode(event.target.value)}
            placeholder="Contoh: 8991001000011"
            aria-invalid={Boolean(fieldErrors.barcode?.[0])}
          />
          {fieldErrors.barcode?.[0] ? (
            <p className="text-xs text-destructive">{fieldErrors.barcode[0]}</p>
          ) : null}
        </div>
      </div>

      <div className="space-y-3 pt-1">
        <div className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5">
          <div className="space-y-0.5">
            <Label htmlFor="item-track-stock" className="cursor-pointer">
              Lacak Stok Barang
            </Label>
            <p className="text-xs text-muted-foreground">
              {type === "jasa"
                ? "Item bertipe Jasa otomatis tidak melacak stok."
                : moduleStock
                  ? "Catat saldo dan mutasi stok saat item dijual."
                  : "Modul stok usaha sedang nonaktif; setelan tersimpan untuk nanti."}
            </p>
          </div>
          <Switch
            id="item-track-stock"
            checked={type === "jasa" ? false : trackStock}
            disabled={type === "jasa"}
            onCheckedChange={setTrackStock}
          />
        </div>

        <div className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-border bg-muted/30 px-3.5 py-2.5">
          <div className="space-y-0.5">
            <Label htmlFor="item-is-favorite" className="cursor-pointer">
              Tandai sebagai Item Favorit
            </Label>
            <p className="text-xs text-muted-foreground">
              Tampil di urutan teratas katalog untuk akses cepat kasir.
            </p>
          </div>
          <Switch
            id="item-is-favorite"
            checked={isFavorite}
            onCheckedChange={setIsFavorite}
          />
        </div>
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
        <Button
          type="submit"
          disabled={isSubmitting || units.length === 0}
        >
          {isSubmitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Menyimpan...</span>
            </>
          ) : (
            <>
              <Save className="h-4 w-4" />
              <span>{isEdit ? "Simpan Perubahan" : "Simpan Item"}</span>
            </>
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function CatalogItemDialog({
  open,
  onOpenChange,
  editingItem,
  categories,
  units,
  moduleStock,
  onSaved,
}: CatalogItemDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {editingItem ? "Edit Item Katalog" : "Tambah Item Baru"}
          </DialogTitle>
          <DialogDescription>
            {editingItem
              ? "Perbarui detail item, harga jual, atau pengaturan stok."
              : "Masukkan informasi produk barang atau jasa untuk katalog kasir."}
          </DialogDescription>
        </DialogHeader>

        {open ? (
          <CatalogItemFormBody
            key={editingItem?.id ?? "new-item"}
            editingItem={editingItem}
            categories={categories}
            units={units}
            moduleStock={moduleStock}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
