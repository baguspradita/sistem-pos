/**
 * @file Komponen utama manajemen katalog item, kategori, dan satuan (`/dashboard/catalog`).
 *
 * File ini adalah **Client Component** (`"use client"`) yang menerima data awal
 * dari Server Component halaman katalog, lalu mengelola interaksi pengguna:
 * - Pencarian dengan jeda ketik (**debounce**) dan filter kategori/favorit/status.
 * - Pengambilan ulang daftar item melalui `GET /api/items`.
 * - Aktivasi/penonaktifan item melalui `PATCH /api/items/[id]`.
 * - Membuka dialog tambah/edit (`CatalogItemDialog`), panel kategori & satuan
 *   (`CatalogMetaSheet`), serta dialog riwayat harga (`CatalogPriceHistoryDialog`).
 *
 * Prop `canEdit` dipakai sebagai **RBAC UI flag** untuk menyembunyikan tombol
 * ubah bagi peran hanya-baca. Validasi izin tetap dijalankan di server API.
 */
"use client";

import {
  AlertCircle,
  Ban,
  CheckCircle2,
  History,
  Loader2,
  Package,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Star,
  Tags,
  Wrench,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { TenantTimezone } from "@/db/schema.mysql";
import { SEARCH_DEBOUNCE_MS } from "@/lib/constants/limits";
import { CatalogItemDialog } from "./catalog-item-dialog";
import { CatalogMetaSheet } from "./catalog-meta-sheet";
import { CatalogPriceHistoryDialog } from "./catalog-price-history-dialog";
import {
  formatRupiah,
  formatStockQuantity,
  type ApiErrorPayload,
  type SerializedCategory,
  type SerializedItemSummary,
  type SerializedUnit,
} from "./catalog-types";

/**
 * Props awal dari Server Component halaman `/dashboard/catalog`.
 */
export interface CatalogManagementProps {
  /** Daftar item awal hasil query server agar halaman langsung tampil tanpa loading kosong. */
  initialItems: SerializedItemSummary[];
  /** Daftar kategori usaha untuk filter dan dropdown modal. */
  initialCategories: SerializedCategory[];
  /** Daftar satuan ukur usaha untuk dropdown modal. */
  initialUnits: SerializedUnit[];
  /** `true` jika modul pelacakan stok aktif untuk usaha ini. */
  moduleStock: boolean;
  /** Zona waktu usaha untuk memformat tanggal pada dialog riwayat harga. */
  timezone: TenantTimezone;
  /** Flag RBAC UI: `true` jika pengguna boleh menambah, mengedit, atau menonaktifkan item. */
  canEdit: boolean;
}

// Nilai sentinel untuk opsi dropdown "Semua Kategori" agar berbeda dari ID kategori asli.
const ALL_CATEGORIES_VALUE = "all";

/**
 * Kombinasi filter pencarian yang dikirim ke endpoint `GET /api/items`.
 */
interface FilterQuery {
  /** Kata kunci nama, SKU, atau barcode item. */
  search: string;
  /** ID kategori terpilih atau {@link ALL_CATEGORIES_VALUE}. */
  categoryFilter: string;
  /** `true` untuk hanya menampilkan item favorit. */
  favoriteOnly: boolean;
  /** `true` untuk ikut menampilkan item berstatus nonaktif. */
  includeInactive: boolean;
}

/**
 * Menyusun URL query string `GET /api/items` hanya dengan filter yang sedang aktif.
 *
 * @param filters - Nilai filter saat ini.
 * @returns URL relatif lengkap ke endpoint daftar item.
 */
function buildItemsQueryUrl(filters: FilterQuery): string {
  const params = new URLSearchParams();
  const trimmedSearch = filters.search.trim();
  if (trimmedSearch.length > 0) {
    params.set("search", trimmedSearch);
  }
  if (filters.categoryFilter !== ALL_CATEGORIES_VALUE) {
    params.set("categoryId", filters.categoryFilter);
  }
  if (filters.favoriteOnly) {
    params.set("favoriteOnly", "true");
  }
  if (filters.includeInactive) {
    params.set("includeInactive", "true");
  }

  const query = params.toString();
  return query ? `/api/items?${query}` : "/api/items";
}

/**
 * Menggabungkan label SKU dan barcode menjadi satu baris teks ringkas.
 *
 * @param item - Data ringkasan item katalog.
 * @returns String seperti `"SKU: ... • Barcode: ..."`, atau `null` jika keduanya kosong.
 */
function buildItemCodeLabel(item: SerializedItemSummary): string | null {
  const codeParts = [
    item.sku ? `SKU: ${item.sku}` : null,
    item.barcode ? `Barcode: ${item.barcode}` : null,
  ].filter((part): part is string => part !== null);
  return codeParts.length > 0 ? codeParts.join(" • ") : null;
}

/**
 * Mengembalikan kelas Tailwind badge status aktif atau nonaktif item.
 *
 * @param isActive - Status aktif item.
 * @returns Kelas warna border, latar, dan teks untuk komponen `Badge`.
 */
function getStatusBadgeClass(isActive: boolean): string {
  return isActive
    ? "border border-emerald-200 bg-emerald-50 text-emerald-800"
    : "border border-border bg-secondary text-ink-secondary";
}

/**
 * Menampilkan tabel/kartu katalog beserta toolbar filter dan dialog aksi CRUD.
 *
 * @param props - Data katalog awal, status modul stok, zona waktu, dan flag RBAC `canEdit`.
 * @param props.initialItems - Item awal dari server.
 * @param props.initialCategories - Kategori awal dari server.
 * @param props.initialUnits - Satuan awal dari server.
 * @param props.moduleStock - Penanda fitur pelacakan stok aktif.
 * @param props.timezone - Zona waktu usaha.
 * @param props.canEdit - Penanda izin ubah data katalog di antarmuka.
 * @returns Halaman manajemen katalog yang responsif untuk mobile dan desktop.
 */
export function CatalogManagement({
  initialItems,
  initialCategories,
  initialUnits,
  moduleStock,
  timezone,
  canEdit,
}: CatalogManagementProps) {
  const router = useRouter();

  const [items, setItems] = useState<SerializedItemSummary[]>(initialItems);
  const [categories, setCategories] =
    useState<SerializedCategory[]>(initialCategories);
  const [units, setUnits] = useState<SerializedUnit[]>(initialUnits);

  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] =
    useState<string>(ALL_CATEGORIES_VALUE);
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [includeInactive, setIncludeInactive] = useState(false);

  const [isFetchingItems, setIsFetchingItems] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [togglingItemId, setTogglingItemId] = useState<string | null>(null);

  const [itemDialogOpen, setItemDialogOpen] = useState(false);
  const [editingItem, setEditingItem] =
    useState<SerializedItemSummary | null>(null);
  const [priceHistoryItem, setPriceHistoryItem] =
    useState<SerializedItemSummary | null>(null);
  const [metaSheetOpen, setMetaSheetOpen] = useState(false);

  // Ref untuk melacak interaksi filter agar render pertama tidak memicu fetch ulang
  // karena `initialItems` sudah dikirim langsung dari Server Component.
  const hasInteractedFiltersRef = useRef(false);
  // Menyimpan kata kunci terakhir yang sudah dikirim guna membedakan perubahan teks vs filter lain.
  const appliedSearchRef = useRef("");
  // Menyimpan `AbortController` request aktif agar request lama bisa dibatalkan saat ada request baru.
  const activeFetchControllerRef = useRef<AbortController | null>(null);

  /**
   * Mengambil ulang daftar item dari server sesuai filter aktif.
   *
   * @param filters - Kombinasi pencarian dan filter.
   * @param signal - `AbortSignal` opsional untuk membatalkan request yang sudah usang.
   */
  const fetchFilteredItems = useCallback(
    async (filters: FilterQuery, signal?: AbortSignal) => {
      setIsFetchingItems(true);
      setFetchError(null);

      try {
        const response = await fetch(buildItemsQueryUrl(filters), { signal });
        const payload = (await response.json().catch(() => ({}))) as {
          items?: SerializedItemSummary[];
        } & ApiErrorPayload;

        if (!response.ok || !payload.items) {
          setFetchError(payload.error ?? "Gagal memuat daftar katalog.");
          return;
        }

        setItems(payload.items);
      } catch (error) {
        // Pembatalan request lama oleh `AbortController` bukan kegagalan jaringan.
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setFetchError("Tidak dapat terhubung ke server.");
      } finally {
        // Jangan matikan indikator loading jika request yang selesai sudah digantikan request baru.
        if (!signal?.aborted) {
          setIsFetchingItems(false);
        }
      }
    },
    [],
  );

  /**
   * Memuat ulang daftar item memakai nilai filter saat ini setelah aksi simpan atau edit metadata.
   */
  const reloadCurrentItems = useCallback(async () => {
    activeFetchControllerRef.current?.abort();
    const controller = new AbortController();
    activeFetchControllerRef.current = controller;

    await fetchFilteredItems(
      { search, categoryFilter, favoriteOnly, includeInactive },
      controller.signal,
    );
  }, [
    categoryFilter,
    favoriteOnly,
    fetchFilteredItems,
    includeInactive,
    search,
  ]);

  // Efek filter otomatis dengan debounce pencarian:
  // mengetik kata kunci menunggu `SEARCH_DEBOUNCE_MS` agar server tidak dibanjiri request,
  // sedangkan perubahan kategori, favorit, atau switch nonaktif langsung memuat ulang (jeda 0 ms).
  useEffect(() => {
    if (!hasInteractedFiltersRef.current) {
      return;
    }

    const controller = new AbortController();
    activeFetchControllerRef.current = controller;

    const isSearchChanged = search !== appliedSearchRef.current;
    const delay = isSearchChanged && search.length > 0 ? SEARCH_DEBOUNCE_MS : 0;

    const timer = window.setTimeout(() => {
      appliedSearchRef.current = search;
      void fetchFilteredItems(
        { search, categoryFilter, favoriteOnly, includeInactive },
        controller.signal,
      );
    }, delay);

    // Cleanup membatalkan timer debounce dan request HTTP sebelumnya bila filter berubah lagi.
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    categoryFilter,
    favoriteOnly,
    fetchFilteredItems,
    includeInactive,
    search,
  ]);

  /** Menandai bahwa pengguna sudah mengubah filter sehingga efek fetch otomatis boleh berjalan. */
  function markFiltersInteracted() {
    hasInteractedFiltersRef.current = true;
  }

  /** Mengembalikan seluruh filter pencarian ke kondisi bawaan. */
  function handleResetFilters() {
    markFiltersInteracted();
    setSearch("");
    setCategoryFilter(ALL_CATEGORIES_VALUE);
    setFavoriteOnly(false);
    setIncludeInactive(false);
  }

  /**
   * Mengaktifkan atau menonaktifkan satu item lewat `PATCH /api/items/[id]`.
   *
   * @param item - Item target yang status `isActive`-nya akan dibalik.
   */
  async function handleToggleActive(item: SerializedItemSummary) {
    setTogglingItemId(item.id);
    try {
      const response = await fetch(`/api/items/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !item.isActive }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        item?: SerializedItemSummary;
      } & ApiErrorPayload;

      if (!response.ok || !payload.item) {
        toast.error(payload.error ?? "Gagal mengubah status item.");
        return;
      }

      const updatedItem = payload.item;
      setItems((prev) => {
        // Jika item dinonaktifkan saat filter nonaktif sedang mati, keluarkan barisnya dari tabel.
        if (!updatedItem.isActive && !includeInactive) {
          return prev.filter((row) => row.id !== updatedItem.id);
        }
        return prev.map((row) =>
          row.id === updatedItem.id ? updatedItem : row,
        );
      });

      toast.success(
        updatedItem.isActive
          ? `Item "${updatedItem.name}" diaktifkan kembali.`
          : `Item "${updatedItem.name}" dinonaktifkan.`,
      );
      // Segarkan cache Server Component agar navigasi bolak-balik menampilkan status terbaru.
      router.refresh();
    } catch {
      toast.error("Tidak dapat terhubung ke server.");
    } finally {
      setTogglingItemId(null);
    }
  }

  /** Membuka dialog form dalam mode tambah item baru (`editingItem = null`). */
  function openCreateDialog() {
    setEditingItem(null);
    setItemDialogOpen(true);
  }

  /**
   * Membuka dialog form dalam mode edit untuk item yang dipilih.
   *
   * @param item - Data ringkasan item yang akan diedit.
   */
  function openEditDialog(item: SerializedItemSummary) {
    setEditingItem(item);
    setItemDialogOpen(true);
  }

  const hasActiveFilters =
    search.trim().length > 0 ||
    categoryFilter !== ALL_CATEGORIES_VALUE ||
    favoriteOnly ||
    includeInactive;

  return (
    <div className="space-y-6">
      {/* Header halaman dengan tombol kelola metadata dan tambah item (khusus peran yang punya izin `canEdit`). */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            Katalog Item &amp; Layanan
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Kelola daftar produk barang, jasa, harga jual, kategori, dan satuan
            usaha Anda.
          </p>
        </div>

        {/* Tombol aksi tambah item & kelola metadata hanya tampil bagi pengguna berizin edit (RBAC UI). */}
        {canEdit ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setMetaSheetOpen(true)}
            >
              <Tags className="h-4 w-4" />
              <span>Kategori &amp; Satuan</span>
            </Button>
            <Button type="button" onClick={openCreateDialog}>
              <Plus className="h-4 w-4" />
              <span>Tambah Item</span>
            </Button>
          </div>
        ) : null}
      </div>

      {/* Toolbar */}
      <Card>
        <CardContent className="space-y-3">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
            <div className="relative flex-1">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                aria-label="Cari item berdasarkan nama, SKU, atau barcode"
                placeholder="Cari nama, SKU, atau barcode..."
                value={search}
                onChange={(event) => {
                  markFiltersInteracted();
                  setSearch(event.target.value);
                }}
                className="pl-9 pr-11"
              />
              {search.length > 0 ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Hapus pencarian"
                  onClick={() => {
                    markFiltersInteracted();
                    setSearch("");
                  }}
                  className="absolute top-1/2 right-0 -translate-y-1/2"
                >
                  <X className="h-4 w-4" />
                </Button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="w-full sm:w-52">
                <Select
                  value={categoryFilter}
                  onValueChange={(value) => {
                    markFiltersInteracted();
                    setCategoryFilter(value);
                  }}
                >
                  <SelectTrigger
                    aria-label="Filter kategori"
                    className="w-full"
                  >
                    <SelectValue placeholder="Semua Kategori" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_CATEGORIES_VALUE}>
                      Semua Kategori
                    </SelectItem>
                    {categories.map((category) => (
                      <SelectItem key={category.id} value={category.id}>
                        {category.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Button
                type="button"
                variant={favoriteOnly ? "default" : "outline"}
                aria-pressed={favoriteOnly}
                onClick={() => {
                  markFiltersInteracted();
                  setFavoriteOnly((prev) => !prev);
                }}
              >
                <Star
                  className={`h-4 w-4 ${favoriteOnly ? "fill-current" : ""}`}
                />
                <span>Favorit</span>
              </Button>

              <div className="flex min-h-11 items-center gap-2.5 rounded-lg border border-input bg-card px-3">
                <Switch
                  id="toolbar-include-inactive"
                  checked={includeInactive}
                  onCheckedChange={(checked) => {
                    markFiltersInteracted();
                    setIncludeInactive(checked);
                  }}
                />
                <Label
                  htmlFor="toolbar-include-inactive"
                  className="cursor-pointer whitespace-nowrap text-sm"
                >
                  Tampilkan Nonaktif
                </Label>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <div className="flex items-center gap-2">
              <span>Menampilkan {items.length} item</span>
              {isFetchingItems ? (
                <span className="inline-flex items-center gap-1 text-primary">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Memperbarui...</span>
                </span>
              ) : null}
            </div>
            {hasActiveFilters ? (
              <Button
                type="button"
                variant="ghost"
                onClick={handleResetFilters}
                className="min-h-11 px-3 text-xs"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reset Filter</span>
              </Button>
            ) : null}
          </div>
        </CardContent>
      </Card>

      {fetchError ? (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertTitle>Gagal memuat katalog</AlertTitle>
          <AlertDescription>{fetchError}</AlertDescription>
        </Alert>
      ) : null}

      {/* Items List (Mobile Cards + Desktop Table) */}
      {items.length === 0 ? (
        <Card className="py-0">
          <CardContent className="flex flex-col items-center justify-center gap-3 py-12 text-center">
            <div className="inline-flex size-10 items-center justify-center rounded-[10px] bg-secondary text-ink-secondary">
              <Package className="size-5" strokeWidth={1.75} />
            </div>
            <div className="space-y-1">
              <p className="text-base font-semibold text-foreground">
                {hasActiveFilters
                  ? "Tidak ada item yang cocok dengan filter"
                  : "Katalog masih kosong"}
              </p>
              <p className="text-sm text-muted-foreground">
                {hasActiveFilters
                  ? "Ubah kata kunci pencarian atau atur ulang filter untuk melihat item lain."
                  : canEdit
                    ? "Tambahkan item secara manual untuk mulai mengisi katalog usaha Anda."
                    : "Belum ada item aktif yang terdaftar pada katalog usaha ini."}
              </p>
            </div>
            <div className="flex flex-wrap justify-center gap-2 pt-1">
              {hasActiveFilters ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleResetFilters}
                >
                  <RotateCcw className="h-4 w-4" />
                  <span>Reset Filter</span>
                </Button>
              ) : canEdit ? (
                <Button type="button" onClick={openCreateDialog}>
                  <Plus className="h-4 w-4" />
                  <span>Tambah Item Pertama</span>
                </Button>
              ) : null}
            </div>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="space-y-3 md:hidden">
            {items.map((item) => {
              const isRowBusy = togglingItemId === item.id;
              const codeLabel = buildItemCodeLabel(item);
              const tracksStock =
                moduleStock && item.type !== "jasa" && item.trackStock;

              return (
                <article
                  key={item.id}
                  className="min-w-0 space-y-3 rounded-xl border border-border bg-card p-4"
                >
                  <div className="flex min-w-0 items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="break-words font-semibold text-foreground">
                          {item.name}
                        </p>
                        {item.isFavorite ? (
                          <span
                            title="Favorit"
                            className="inline-flex shrink-0 items-center text-amber-600"
                          >
                            <Star
                              aria-hidden="true"
                              className="h-4 w-4 fill-amber-500 text-amber-500"
                            />
                            <span className="sr-only">Favorit</span>
                          </span>
                        ) : null}
                      </div>
                      {codeLabel ? (
                        <p className="mt-0.5 break-words font-mono text-xs text-muted-foreground">
                          {codeLabel}
                        </p>
                      ) : null}
                    </div>

                    <Badge
                      variant="secondary"
                      className={`shrink-0 ${getStatusBadgeClass(item.isActive)}`}
                    >
                      {item.isActive ? (
                        <CheckCircle2 className="h-3 w-3" />
                      ) : (
                        <Ban className="h-3 w-3" />
                      )}
                      <span>{item.isActive ? "Aktif" : "Nonaktif"}</span>
                    </Badge>
                  </div>

                  <div className="flex flex-wrap items-end justify-between gap-2 border-t border-border pt-3">
                    <div className="min-w-0">
                      <p className="font-mono text-base font-bold text-foreground tabular-nums">
                        {formatRupiah(item.price)}
                      </p>
                      <p className="text-xs text-ink-secondary">
                        {item.unitName} ({item.unitSymbol}) •{" "}
                        {item.categoryName ?? "Tanpa kategori"}
                      </p>
                    </div>

                    {tracksStock ? (
                      <span className="inline-flex shrink-0 items-center rounded-md border border-border bg-secondary px-2 py-1 font-mono text-xs font-medium text-foreground tabular-nums">
                        Stok:{" "}
                        {formatStockQuantity(
                          item.stockTotal,
                          item.unitAllowDecimal,
                        )}{" "}
                        {item.unitSymbol}
                      </span>
                    ) : null}
                  </div>

                  <div
                    className={
                      canEdit
                        ? "grid grid-cols-2 gap-2 border-t border-border pt-3"
                        : "border-t border-border pt-3"
                    }
                  >
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 w-full px-3"
                      aria-label={`Riwayat Harga ${item.name}`}
                      onClick={() => setPriceHistoryItem(item)}
                    >
                      <History className="h-4 w-4" />
                      <span>Riwayat</span>
                    </Button>

                    {/* Tombol edit & toggle aktif pada kartu mobile hanya muncul jika `canEdit` bernilai `true`. */}
                    {canEdit ? (
                      <>
                        <Button
                          type="button"
                          variant="outline"
                          className="min-h-11 w-full px-3"
                          aria-label={`Edit ${item.name}`}
                          onClick={() => openEditDialog(item)}
                        >
                          <Pencil className="h-4 w-4" />
                          <span>Edit</span>
                        </Button>

                        <Button
                          type="button"
                          variant={item.isActive ? "destructive" : "outline"}
                          className="col-span-2 min-h-11 w-full px-3"
                          aria-label={`${
                            item.isActive ? "Nonaktifkan" : "Aktifkan"
                          } ${item.name}`}
                          disabled={isRowBusy}
                          onClick={() => void handleToggleActive(item)}
                        >
                          {isRowBusy ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : item.isActive ? (
                            <Ban className="h-4 w-4" />
                          ) : (
                            <CheckCircle2 className="h-4 w-4" />
                          )}
                          <span>
                            {item.isActive ? "Nonaktifkan" : "Aktifkan"}
                          </span>
                        </Button>
                      </>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>

          <Card className="hidden py-0 md:block">
            <Table>
              <TableHeader className="bg-muted/40">
                <TableRow>
                  <TableHead>Nama</TableHead>
                  <TableHead>Tipe</TableHead>
                  <TableHead>Kategori</TableHead>
                  <TableHead>Satuan</TableHead>
                  <TableHead className="text-right">Harga</TableHead>
                  {moduleStock ? (
                    <TableHead className="text-right">Stok</TableHead>
                  ) : null}
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => {
                  const isRowBusy = togglingItemId === item.id;
                  const codeLabel = buildItemCodeLabel(item);

                  return (
                    <TableRow key={item.id}>
                      <TableCell className="min-w-48 whitespace-normal">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-foreground">
                            {item.name}
                          </span>
                          {item.isFavorite ? (
                            <Badge
                              variant="secondary"
                              className="border border-amber-200 bg-amber-50 text-amber-800"
                            >
                              <Star className="h-3 w-3 fill-amber-500 text-amber-500" />
                              <span>Favorit</span>
                            </Badge>
                          ) : null}
                        </div>
                        {codeLabel ? (
                          <p className="mt-0.5 text-xs text-muted-foreground">
                            {codeLabel}
                          </p>
                        ) : null}
                      </TableCell>

                      <TableCell>
                        <Badge
                          variant={
                            item.type === "barang" ? "secondary" : "outline"
                          }
                        >
                          {item.type === "barang" ? (
                            <Package className="h-3 w-3" />
                          ) : (
                            <Wrench className="h-3 w-3" />
                          )}
                          <span>
                            {item.type === "barang" ? "Barang" : "Jasa"}
                          </span>
                        </Badge>
                      </TableCell>

                      <TableCell>
                        {item.categoryName ?? (
                          <span className="text-muted-foreground">
                            Tanpa kategori
                          </span>
                        )}
                      </TableCell>

                      <TableCell>
                        {item.unitName} ({item.unitSymbol})
                      </TableCell>

                      <TableCell className="text-right font-semibold tabular-nums">
                        {formatRupiah(item.price)}
                      </TableCell>

                      {moduleStock ? (
                        <TableCell className="text-right">
                          {item.type === "jasa" || !item.trackStock ? (
                            <span className="text-muted-foreground">
                              Tidak dilacak
                            </span>
                          ) : (
                            <span className="font-medium tabular-nums">
                              {formatStockQuantity(
                                item.stockTotal,
                                item.unitAllowDecimal,
                              )}{" "}
                              {item.unitSymbol}
                            </span>
                          )}
                        </TableCell>
                      ) : null}

                      <TableCell>
                        <Badge
                          variant="secondary"
                          className={getStatusBadgeClass(item.isActive)}
                        >
                          {item.isActive ? (
                            <CheckCircle2 className="h-3 w-3" />
                          ) : (
                            <Ban className="h-3 w-3" />
                          )}
                          <span>{item.isActive ? "Aktif" : "Nonaktif"}</span>
                        </Badge>
                      </TableCell>

                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            className="min-h-11 min-w-11 px-3"
                            aria-label={`Riwayat Harga ${item.name}`}
                            onClick={() => setPriceHistoryItem(item)}
                          >
                            <History className="h-4 w-4" />
                            <span>Riwayat Harga</span>
                          </Button>

                          {/* Tombol edit & toggle aktif pada tabel desktop hanya muncul jika `canEdit` bernilai `true`. */}
                          {canEdit ? (
                            <>
                              <Button
                                type="button"
                                variant="outline"
                                className="min-h-11 min-w-11 px-3"
                                aria-label={`Edit ${item.name}`}
                                onClick={() => openEditDialog(item)}
                              >
                                <Pencil className="h-4 w-4" />
                                <span>Edit</span>
                              </Button>

                              <Button
                                type="button"
                                variant={
                                  item.isActive ? "destructive" : "outline"
                                }
                                className="min-h-11 min-w-11 px-3"
                                aria-label={`${
                                  item.isActive ? "Nonaktifkan" : "Aktifkan"
                                } ${item.name}`}
                                disabled={isRowBusy}
                                onClick={() => void handleToggleActive(item)}
                              >
                                {isRowBusy ? (
                                  <Loader2 className="h-4 w-4 animate-spin" />
                                ) : item.isActive ? (
                                  <Ban className="h-4 w-4" />
                                ) : (
                                  <CheckCircle2 className="h-4 w-4" />
                                )}
                                <span>
                                  {item.isActive ? "Nonaktifkan" : "Aktifkan"}
                                </span>
                              </Button>
                            </>
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>
        </>
      )}

      {/* Dialog tambah/edit item dan panel kategori/satuan hanya dirender untuk pengguna dengan izin edit. */}
      {canEdit ? (
        <>
          <CatalogItemDialog
            open={itemDialogOpen}
            onOpenChange={(nextOpen) => {
              setItemDialogOpen(nextOpen);
              if (!nextOpen) {
                setEditingItem(null);
              }
            }}
            editingItem={editingItem}
            categories={categories}
            units={units}
            moduleStock={moduleStock}
            onSaved={() => {
              void reloadCurrentItems();
              router.refresh();
            }}
          />

          <CatalogMetaSheet
            open={metaSheetOpen}
            onOpenChange={setMetaSheetOpen}
            categories={categories}
            units={units}
            onCategoriesChange={setCategories}
            onUnitsChange={setUnits}
            onMetaUpdated={() => {
              void reloadCurrentItems();
              router.refresh();
            }}
          />
        </>
      ) : null}

      <CatalogPriceHistoryDialog
        open={priceHistoryItem !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setPriceHistoryItem(null);
          }
        }}
        item={priceHistoryItem}
        timezone={timezone}
      />
    </div>
  );
}
