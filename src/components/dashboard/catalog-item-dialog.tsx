"use client";

import {
  AlertCircle,
  Image as ImageIcon,
  ImageOff,
  Loader2,
  Save,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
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
  MAX_ITEM_IMAGE_BYTES,
  MAX_ITEM_IMAGE_MB,
} from "@/lib/constants/limits";
import { deriveCategorySkuPrefix } from "@/lib/sku-generator";
import {
  createItemSchema,
  isSafeItemImageUrl,
  MAX_ITEM_IMAGE_URL_LENGTH,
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
const DEFAULT_ITEM_TYPE: ItemType = "barang";
const ALLOWED_ITEM_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);
const ALLOWED_ITEM_IMAGE_EXTENSION_PATTERN = /\.(png|jpe?g|webp)$/i;
const IMAGE_URL_TOO_LONG_MESSAGE = `URL foto item maksimal ${MAX_ITEM_IMAGE_URL_LENGTH} karakter`;
const IMAGE_URL_INVALID_MESSAGE =
  "URL foto harus berupa /images/menu/..., tautan https://..., atau foto hasil unggahan yang valid";

type UploadItemImageResult =
  | { ok: true; imageUrl: string }
  | { ok: false; error: string };

function validateItemImageFile(file: File): string | null {
  const normalizedType = file.type.trim().toLowerCase();
  if (normalizedType.length > 0) {
    if (!ALLOWED_ITEM_IMAGE_MIME_TYPES.has(normalizedType)) {
      return "Format foto menu harus berupa PNG, JPEG, atau WebP.";
    }
  } else if (!ALLOWED_ITEM_IMAGE_EXTENSION_PATTERN.test(file.name)) {
    return "Format foto menu harus berupa PNG, JPEG, atau WebP.";
  }

  if (file.size === 0) {
    return "File foto menu tidak boleh kosong.";
  }

  if (file.size > MAX_ITEM_IMAGE_BYTES) {
    return `Ukuran file foto menu maksimal ${MAX_ITEM_IMAGE_MB} MB.`;
  }

  return null;
}

async function uploadItemImageFile(
  itemId: string,
  file: File,
): Promise<UploadItemImageResult> {
  try {
    const formData = new FormData();
    formData.append("file", file);

    const response = await fetch(`/api/items/${itemId}/image`, {
      method: "POST",
      body: formData,
    });

    const payload = (await response.json().catch(() => ({}))) as {
      imageUrl?: string | null;
      error?: string;
    };

    if (!response.ok || !payload.imageUrl) {
      return {
        ok: false,
        error: payload.error ?? "Gagal mengunggah foto menu.",
      };
    }

    return { ok: true, imageUrl: payload.imageUrl };
  } catch {
    return {
      ok: false,
      error: "Tidak dapat terhubung ke server.",
    };
  }
}

function getImageUrlValidationError(trimmedValue: string): string | null {
  if (trimmedValue.length === 0) {
    return null;
  }
  if (trimmedValue.length > MAX_ITEM_IMAGE_URL_LENGTH) {
    return IMAGE_URL_TOO_LONG_MESSAGE;
  }
  return isSafeItemImageUrl(trimmedValue) ? null : IMAGE_URL_INVALID_MESSAGE;
}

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
  const itemType: ItemType = editingItem?.type ?? DEFAULT_ITEM_TYPE;
  const isServiceItem = itemType === "jasa";

  const [initialSnapshot] = useState(() => ({
    name: editingItem?.name ?? "",
    sku: editingItem?.sku ?? "",
    barcode: editingItem?.barcode ?? "",
    imageUrl: editingItem?.imageUrl ?? "",
    categoryId: editingItem?.categoryId ?? NO_CATEGORY_VALUE,
    unitId: resolveDefaultUnitId(editingItem, units),
    priceInput: editingItem ? String(editingItem.price) : "",
    trackStock: editingItem
      ? isServiceItem
        ? false
        : editingItem.trackStock
      : true,
    isFavorite: editingItem?.isFavorite ?? false,
  }));

  const initialSku = initialSnapshot.sku;
  const initialCategoryId = initialSnapshot.categoryId;

  const [name, setName] = useState(initialSnapshot.name);
  const [suggestedAutoSku, setSuggestedAutoSku] = useState<string | null>(null);
  const [loadingAutoSku, setLoadingAutoSku] = useState<boolean>(false);
  const [barcode, setBarcode] = useState(initialSnapshot.barcode);
  const [imageUrl, setImageUrl] = useState(initialSnapshot.imageUrl);
  const [savedImageUrl, setSavedImageUrl] = useState(initialSnapshot.imageUrl);
  const [pendingImageFile, setPendingImageFile] = useState<File | null>(null);
  const [pendingPreviewUrl, setPendingPreviewUrl] = useState<string | null>(
    null,
  );
  const [brokenImageUrl, setBrokenImageUrl] = useState<string | null>(null);
  const [isUploadingImage, setIsUploadingImage] = useState(false);
  const [isDeletingImage, setIsDeletingImage] = useState(false);
  const [imageUploadError, setImageUploadError] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string>(
    initialSnapshot.categoryId,
  );
  const [unitId, setUnitId] = useState<string>(initialSnapshot.unitId);
  const [priceInput, setPriceInput] = useState(initialSnapshot.priceInput);
  const [trackStock, setTrackStock] = useState<boolean>(
    initialSnapshot.trackStock,
  );
  const [isFavorite, setIsFavorite] = useState<boolean>(
    initialSnapshot.isFavorite,
  );

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const imageFileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingPreviewUrlRef = useRef<string | null>(null);

  const shouldKeepExistingSku =
    isEdit && initialSku !== "" && categoryId === initialCategoryId;
  const willAutoGenerateSku = !shouldKeepExistingSku;

  const isDirty =
    name !== initialSnapshot.name ||
    (isEdit && willAutoGenerateSku) ||
    barcode !== initialSnapshot.barcode ||
    imageUrl !== savedImageUrl ||
    pendingImageFile !== null ||
    categoryId !== initialSnapshot.categoryId ||
    unitId !== initialSnapshot.unitId ||
    priceInput !== initialSnapshot.priceInput ||
    trackStock !== initialSnapshot.trackStock ||
    isFavorite !== initialSnapshot.isFavorite;

  useEffect(() => {
    return () => {
      if (pendingPreviewUrlRef.current) {
        URL.revokeObjectURL(pendingPreviewUrlRef.current);
        pendingPreviewUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isDirty) {
      return;
    }

    function handleBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }

    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [isDirty]);

  useEffect(() => {
    if (!willAutoGenerateSku) {
      return;
    }

    const controller = new AbortController();
    const query =
      categoryId !== NO_CATEGORY_VALUE
        ? `?categoryId=${encodeURIComponent(categoryId)}`
        : "";

    async function fetchNextAutoSku() {
      setLoadingAutoSku(true);
      try {
        const response = await fetch(`/api/items/next-sku${query}`, {
          cache: "no-store",
          signal: controller.signal,
        });

        if (!response.ok) {
          if (!controller.signal.aborted) {
            setSuggestedAutoSku(null);
          }
          return;
        }

        const data = (await response.json()) as { sku?: unknown };
        if (controller.signal.aborted) {
          return;
        }

        if (typeof data.sku === "string" && data.sku.trim().length > 0) {
          setSuggestedAutoSku(data.sku);
        } else {
          setSuggestedAutoSku(null);
        }
      } catch (error) {
        if (
          controller.signal.aborted ||
          (error instanceof Error && error.name === "AbortError")
        ) {
          return;
        }
        setSuggestedAutoSku(null);
      } finally {
        if (!controller.signal.aborted) {
          setLoadingAutoSku(false);
        }
      }
    }

    void fetchNextAutoSku();
    return () => {
      controller.abort();
    };
  }, [willAutoGenerateSku, categoryId]);

  const parsedPricePreview = parseNonNegativeInteger(priceInput);
  const selectedCategoryName =
    categoryId === NO_CATEGORY_VALUE
      ? null
      : (categories.find((category) => category.id === categoryId)?.name ??
        null);
  const autoSkuPrefix = deriveCategorySkuPrefix(selectedCategoryName);
  const trimmedImageUrl = imageUrl.trim();
  const isImageUrlSafe = isSafeItemImageUrl(trimmedImageUrl);
  const imageUrlClientError = getImageUrlValidationError(trimmedImageUrl);
  const imageUrlError = fieldErrors.imageUrl?.[0] ?? imageUrlClientError;
  const activePreviewUrl =
    pendingPreviewUrl ?? (isImageUrlSafe ? trimmedImageUrl : null);
  const isPendingPreview = pendingPreviewUrl !== null;
  const isPreviewBroken =
    activePreviewUrl !== null && brokenImageUrl === activePreviewUrl;
  const hasSavedImage = isEdit && savedImageUrl.length > 0;
  const hasAnyPhoto = isPendingPreview || imageUrl.length > 0 || hasSavedImage;
  const isImageBusy = isUploadingImage || isDeletingImage;
  const isFormBusy = isSubmitting || isImageBusy;

  function replacePendingImage(file: File | null) {
    if (pendingPreviewUrlRef.current) {
      URL.revokeObjectURL(pendingPreviewUrlRef.current);
      pendingPreviewUrlRef.current = null;
    }
    if (file) {
      const nextPreviewUrl = URL.createObjectURL(file);
      pendingPreviewUrlRef.current = nextPreviewUrl;
      setPendingImageFile(file);
      setPendingPreviewUrl(nextPreviewUrl);
      return;
    }
    setPendingImageFile(null);
    setPendingPreviewUrl(null);
  }

  function handleCategoryChange(nextCategoryId: string) {
    if (nextCategoryId === categoryId) {
      return;
    }
    setCategoryId(nextCategoryId);
    setSuggestedAutoSku(null);
  }

  function clearImageUrlFieldError() {
    setFieldErrors((previous) => {
      if (!previous.imageUrl) {
        return previous;
      }
      const next = { ...previous };
      delete next.imageUrl;
      return next;
    });
  }

  function handleImageUrlChange(nextValue: string) {
    if (pendingImageFile !== null || pendingPreviewUrl !== null) {
      replacePendingImage(null);
    }
    setImageUrl(nextValue);
    if (imageUploadError !== null) {
      setImageUploadError(null);
    }
    if (brokenImageUrl !== null) {
      setBrokenImageUrl(null);
    }
    clearImageUrlFieldError();
  }

  async function handleImageFileChange(event: ChangeEvent<HTMLInputElement>) {
    const selectedFile = event.target.files?.[0];
    if (!selectedFile) {
      return;
    }

    setImageUploadError(null);
    clearImageUrlFieldError();

    const fileError = validateItemImageFile(selectedFile);
    if (fileError) {
      setImageUploadError(fileError);
      event.target.value = "";
      return;
    }

    if (editingItem && editingItem.id) {
      setIsUploadingImage(true);
      try {
        const result = await uploadItemImageFile(editingItem.id, selectedFile);
        if (!result.ok) {
          setImageUploadError(result.error);
          return;
        }

        setImageUrl(result.imageUrl);
        setSavedImageUrl(result.imageUrl);
        setBrokenImageUrl(null);
        toast.success("Foto menu berhasil diunggah.");
        onSaved({ ...editingItem, imageUrl: result.imageUrl }, true);
      } finally {
        setIsUploadingImage(false);
        event.target.value = "";
      }
      return;
    }

    // Hold the selected file locally in create mode until the item receives an ID.
    replacePendingImage(selectedFile);
    setImageUrl("");
    setBrokenImageUrl(null);
    event.target.value = "";
  }

  async function handleRemoveImage() {
    if (isFormBusy) {
      return;
    }

    setImageUploadError(null);
    clearImageUrlFieldError();

    if (editingItem && editingItem.id && savedImageUrl.length > 0) {
      setIsDeletingImage(true);
      try {
        const response = await fetch(`/api/items/${editingItem.id}/image`, {
          method: "DELETE",
        });

        const payload = (await response.json().catch(() => ({}))) as {
          error?: string;
        };

        if (!response.ok) {
          const message = payload.error ?? "Gagal menghapus foto menu.";
          setImageUploadError(message);
          return;
        }

        setImageUrl("");
        setSavedImageUrl("");
        setBrokenImageUrl(null);
        if (imageFileInputRef.current) {
          imageFileInputRef.current.value = "";
        }
        toast.success("Foto menu berhasil dihapus.");
        onSaved({ ...editingItem, imageUrl: null }, true);
      } catch {
        const message = "Tidak dapat terhubung ke server.";
        setImageUploadError(message);
      } finally {
        setIsDeletingImage(false);
      }
      return;
    }

    replacePendingImage(null);
    setImageUrl("");
    setBrokenImageUrl(null);
    if (imageFileInputRef.current) {
      imageFileInputRef.current.value = "";
    }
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
    const normalizedImageUrl =
      trimmedImageUrl.length > 0 ? trimmedImageUrl : null;
    const isImageUrlInvalid =
      normalizedImageUrl !== null && !isSafeItemImageUrl(normalizedImageUrl);
    const basePayload = {
      type: itemType,
      name: name.trim(),
      barcode: barcode.trim() === "" ? null : barcode.trim(),
      imageUrl: normalizedImageUrl,
      categoryId: categoryId === NO_CATEGORY_VALUE ? null : categoryId,
      unitId,
      price: parsedPrice === null ? Number.NaN : parsedPrice,
      trackStock: isServiceItem ? false : trackStock,
      isFavorite,
    };
    const candidatePayload = isEdit
      ? willAutoGenerateSku
        ? { ...basePayload, autoGenerateSku: true }
        : { ...basePayload, sku: initialSku }
      : { ...basePayload, sku: null };

    const validation = isEdit
      ? updateItemSchema.safeParse(candidatePayload)
      : createItemSchema.safeParse(candidatePayload);

    if (!validation.success || isImageUrlInvalid) {
      const mappedErrors = validation.success
        ? {}
        : mapZodIssuesToFieldErrors(validation.error.issues);
      if (isImageUrlInvalid) {
        mappedErrors.imageUrl = [
          imageUrlClientError ?? IMAGE_URL_INVALID_MESSAGE,
        ];
      }
      if (priceInput.trim() === "") {
        mappedErrors.price = ["Harga jual wajib diisi."];
      } else if (parsedPrice === null) {
        mappedErrors.price = ["Harga jual harus berupa bilangan bulat Rupiah."];
      }
      setFieldErrors(mappedErrors);
      setFormError(
        (validation.success ? null : validation.error.issues[0]?.message) ??
          mappedErrors.imageUrl?.[0] ??
          "Periksa kembali data item Anda.",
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

      if (!isEdit && pendingImageFile) {
        setIsUploadingImage(true);
        const uploadResult = await uploadItemImageFile(
          payload.item.id,
          pendingImageFile,
        );
        setIsUploadingImage(false);
        replacePendingImage(null);

        if (uploadResult.ok) {
          const itemWithImage: SerializedItemSummary = {
            ...payload.item,
            imageUrl: uploadResult.imageUrl,
          };
          toast.success(`Item "${itemWithImage.name}" berhasil ditambahkan.`);
          onSaved(itemWithImage, false);
          onClose();
          return;
        }

        toast.warning(
          `Item "${payload.item.name}" berhasil disimpan, tetapi foto gagal diunggah (${uploadResult.error}). Anda dapat mengunggah ulang lewat Edit item.`,
        );
        onSaved(payload.item, false);
        onClose();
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
      setIsUploadingImage(false);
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
          <Select value={categoryId} onValueChange={handleCategoryChange}>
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
        <div className="min-w-0 space-y-1.5">
          <div className="flex min-h-5 items-center justify-between gap-2">
            <Label htmlFor="item-sku">SKU</Label>
          </div>
          <Input
            id="item-sku"
            type="text"
            value={
              shouldKeepExistingSku
                ? initialSku
                : (suggestedAutoSku ??
                  (loadingAutoSku
                    ? `${autoSkuPrefix}-...`
                    : `${autoSkuPrefix}-001`))
            }
            disabled={true}
            aria-busy={willAutoGenerateSku && loadingAutoSku}
            aria-describedby="item-sku-help"
            className="bg-muted/60 font-mono text-sm font-medium text-foreground disabled:cursor-not-allowed disabled:bg-muted/60 disabled:opacity-80"
          />
          <p id="item-sku-help" className="text-xs text-muted-foreground">
            {shouldKeepExistingSku
              ? "SKU otomatis dipertahankan dan menyesuaikan jika kategori diubah."
              : "SKU diisi otomatis oleh sistem sesuai kategori agar tidak duplikat."}
          </p>
        </div>

        <div className="min-w-0 space-y-1.5">
          <div className="flex min-h-5 items-center justify-between gap-2">
            <Label htmlFor="item-barcode">Barcode (Opsional)</Label>
          </div>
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

      <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-3.5">
        <div className="space-y-0.5">
          <p className="text-sm font-medium text-foreground">
            Foto Menu (Opsional)
          </p>
          <p className="text-xs text-muted-foreground">
            Tampil di kartu produk layar kasir (PNG, JPEG, atau WebP, maks.{" "}
            {MAX_ITEM_IMAGE_MB} MB).
          </p>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-3">
          {activePreviewUrl ? (
            <div className="flex aspect-[4/3] w-28 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-card">
              {isPreviewBroken ? (
                <div className="flex flex-col items-center justify-center gap-1 px-2 text-center text-muted-foreground">
                  <ImageOff className="h-4 w-4" aria-hidden="true" />
                  <span className="text-[11px] leading-tight font-medium">
                    Gambar gagal dimuat
                  </span>
                </div>
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={activePreviewUrl}
                  alt={
                    name.trim()
                      ? `Pratinjau foto ${name.trim()}`
                      : "Pratinjau foto menu"
                  }
                  className="h-full w-full object-cover"
                  loading={isPendingPreview ? undefined : "lazy"}
                  onError={() => setBrokenImageUrl(activePreviewUrl)}
                />
              )}
            </div>
          ) : (
            <div className="flex aspect-[4/3] w-28 shrink-0 items-center justify-center rounded-lg border border-dashed border-border bg-card px-2 text-center text-muted-foreground">
              <div className="flex flex-col items-center justify-center gap-1">
                <ImageIcon className="h-4 w-4" aria-hidden="true" />
                <span className="text-[11px] leading-tight font-medium">
                  Belum ada foto
                </span>
              </div>
            </div>
          )}

          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={imageFileInputRef}
                id="catalog-item-image-file"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(event) => void handleImageFileChange(event)}
                disabled={isFormBusy}
                aria-label="Pilih file foto menu"
                className="sr-only"
              />
              <Button
                type="button"
                variant="outline"
                disabled={isFormBusy}
                onClick={() => imageFileInputRef.current?.click()}
                className="min-h-11 shrink-0"
              >
                {isUploadingImage ? (
                  <>
                    <Loader2
                      className="h-4 w-4 animate-spin"
                      aria-hidden="true"
                    />
                    <span>Mengunggah...</span>
                  </>
                ) : (
                  <>
                    <Upload className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {activePreviewUrl || hasSavedImage
                        ? "Ganti Foto"
                        : "Unggah Foto"}
                    </span>
                  </>
                )}
              </Button>

              {hasAnyPhoto ? (
                <Button
                  type="button"
                  variant={hasSavedImage ? "destructive" : "outline"}
                  onClick={() => void handleRemoveImage()}
                  disabled={isFormBusy}
                  className="min-h-11 shrink-0"
                >
                  {isDeletingImage ? (
                    <>
                      <Loader2
                        className="h-4 w-4 animate-spin"
                        aria-hidden="true"
                      />
                      <span>Menghapus...</span>
                    </>
                  ) : hasSavedImage ? (
                    <>
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                      <span>Hapus foto</span>
                    </>
                  ) : (
                    <>
                      <X className="h-4 w-4" aria-hidden="true" />
                      <span>Hapus foto</span>
                    </>
                  )}
                </Button>
              ) : null}
            </div>

            {activePreviewUrl ? (
              <p className="min-w-0 break-words text-xs text-muted-foreground">
                {isPreviewBroken
                  ? "Periksa kembali file, path, atau URL foto."
                  : isPendingPreview
                    ? `Pratinjau 4:3 siap diunggah saat disimpan${pendingImageFile ? `: ${pendingImageFile.name}` : "."}`
                    : "Pratinjau foto menu (4:3) untuk layar kasir."}
              </p>
            ) : null}
          </div>
        </div>

        {imageUploadError ? (
          <p
            id="catalog-item-image-upload-error"
            role="alert"
            className="text-xs font-medium text-destructive"
          >
            {imageUploadError}
          </p>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="catalog-item-image-url">
            URL Foto Menu (Opsional)
          </Label>
          <Input
            id="catalog-item-image-url"
            type="text"
            inputMode="url"
            maxLength={MAX_ITEM_IMAGE_URL_LENGTH}
            value={imageUrl}
            disabled={isFormBusy}
            onChange={(event) => handleImageUrlChange(event.target.value)}
            placeholder="/images/menu/nasi-goreng.jpg atau https://..."
            aria-invalid={Boolean(imageUrlError)}
            aria-describedby={
              imageUrlError
                ? "catalog-item-image-url-help catalog-item-image-url-error"
                : "catalog-item-image-url-help"
            }
          />
          <p
            id="catalog-item-image-url-help"
            className="text-xs text-muted-foreground"
          >
            Opsional. Terisi otomatis saat foto diunggah. Mendukung
            /images/menu/... atau URL https:// (maks.{" "}
            {MAX_ITEM_IMAGE_URL_LENGTH} karakter).
          </p>
          {imageUrlError ? (
            <p
              id="catalog-item-image-url-error"
              role="alert"
              className="text-xs font-medium text-destructive"
            >
              {imageUrlError}
            </p>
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
              {isServiceItem
                ? "Item bertipe Jasa otomatis tidak melacak stok."
                : moduleStock
                  ? "Catat saldo dan mutasi stok saat item dijual."
                  : "Modul stok usaha sedang nonaktif; setelan tersimpan untuk nanti."}
            </p>
          </div>
          <Switch
            id="item-track-stock"
            checked={isServiceItem ? false : trackStock}
            disabled={isServiceItem}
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
          disabled={isFormBusy}
          className="min-h-11"
        >
          Batal
        </Button>
        <Button
          type="submit"
          disabled={isFormBusy || units.length === 0}
          className="min-h-11"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{isUploadingImage ? "Mengunggah foto..." : "Menyimpan..."}</span>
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
