/**
 * @file pos-catalog-grid.tsx
 * Panel katalog produk pada layar kasir POS beserta tab kategori, kotak pencarian/barcode,
 * pengalih mode tampilan (`Padat` / `Foto`), dan modal pencarian cepat (`CommandDialog` `Ctrl+K`).
 *
 * Tanggung jawab utama:
 * - Menyaring daftar item di sisi klien berdasarkan tab kategori (`Semua`, `Favorit`, atau kategori)
 *   serta kata kunci nama, SKU, atau barcode.
 * - Menangani tombol `Enter` untuk pindai barcode/SKU dan `Escape` untuk membersihkan pencarian.
 * - Menampilkan status stok (Habis / Sisa menipis) saat modul stok aktif.
 * - Mengumumkan perubahan jumlah hasil filter kepada pembaca layar melalui `aria-live="polite"`.
 */
"use client";

import {
  AlertCircle,
  AlertTriangle,
  ImageIcon,
  LayoutGrid,
  Package,
  RefreshCw,
  Search,
  Star,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { StateCard } from "@/components/ui/state-card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { formatRupiah } from "@/lib/money";
import { isSafeItemImageUrl } from "@/lib/validators/catalog";
import {
  formatQuantityDisplay,
  LOW_STOCK_THRESHOLD_MILLIS,
  millisToQuantityDecimal,
  type PosCatalogItem,
  type PosCategoryOption,
  type PosViewMode,
} from "./pos-types";

/** Nilai tab khusus untuk menampilkan seluruh produk aktif tanpa filter kategori. */
export const ALL_CATEGORIES_TAB = "all";
/** Nilai tab khusus untuk menampilkan produk yang ditandai sebagai favorit. */
export const FAVORITES_TAB = "favorites";

/**
 * Properti komponen {@link PosCatalogGrid}.
 */
interface PosCatalogGridProps {
  /** Seluruh daftar item produk/jasa aktif pada outlet saat ini. */
  items: PosCatalogItem[];
  /** Daftar tab kategori produk yang tersedia. */
  categories: PosCategoryOption[];
  /** ID kategori yang sedang dipilih (`all`, `favorites`, atau ID kategori). */
  selectedCategoryId: string;
  /** Callback saat kasir berpindah tab kategori. */
  onSelectCategory: (categoryId: string) => void;
  /** Nilai kata kunci pencarian atau hasil scan barcode saat ini. */
  searchQuery: string;
  /** Callback saat isi kotak pencarian berubah. */
  onSearchChange: (value: string) => void;
  /** Referensi DOM ke input pencarian agar bisa difokuskan lewat shortcut `F2`/`/` atau setelah transaksi. */
  searchInputRef: RefObject<HTMLInputElement | null>;
  /** Callback saat kasir menekan `Enter` di kolom pencarian (untuk tambah cepat SKU/barcode). */
  onSearchEnter: () => void;
  /** Callback saat kasir memilih produk untuk ditambahkan ke keranjang. */
  onAddItem: (item: PosCatalogItem) => void;
  /** Mode tampilan grid saat ini (`compact` atau `photo`). */
  viewMode: PosViewMode;
  /** Callback saat kasir mengganti mode tampilan katalog. */
  onViewModeChange: (mode: PosViewMode) => void;
  /** Status aktif modul pelacakan stok pada toko. */
  moduleStock: boolean;
  /** Menampilkan kerangka loading (skeleton) saat memuat ulang data outlet. */
  isLoading: boolean;
  /** Pesan error jika pemuatan katalog gagal, atau `null` bila normal. */
  loadError: string | null;
  /** Callback tombol "Coba lagi" saat katalog gagal dimuat. */
  onRetryLoad: () => void;
  /** Status terbuka/tertutupnya dialog pencarian cepat (`Ctrl+K`). */
  commandOpen: boolean;
  /** Callback perubahan visibilitas dialog pencarian cepat. */
  onCommandOpenChange: (open: boolean) => void;
  /** Menandai apakah pengguna memiliki izin membuka halaman Katalog (untuk tautan empty state). */
  canViewCatalog: boolean;
}

/**
 * Mengecek apakah sebuah item sedang habis stok dan harus dinonaktifkan pada grid kasir.
 * Item jasa atau item tanpa pelacakan stok selalu dianggap tersedia.
 *
 * @param item Data item katalog.
 * @param moduleStock Status aktif modul stok toko.
 * @returns `true` jika stok dilacak dan bernilai `<= 0`.
 */
function isItemOutOfStock(item: PosCatalogItem, moduleStock: boolean): boolean {
  if (!moduleStock || !item.trackStock) {
    return false;
  }
  return (item.outletStockMillis ?? 0) <= 0;
}

/**
 * Merender lencana status stok (`Habis` atau `Sisa X`) hanya bila stok perlu diperhatikan kasir.
 *
 * @param item Data item katalog.
 * @param moduleStock Status aktif modul stok toko.
 * @returns Elemen `<Badge>` jika habis/menipis, atau `null` bila stok aman atau tidak dilacak.
 */
function renderStockBadge(item: PosCatalogItem, moduleStock: boolean) {
  if (!moduleStock || !item.trackStock) {
    return null;
  }

  const stockMillis = item.outletStockMillis ?? 0;
  if (stockMillis <= 0) {
    return (
      <Badge variant="danger" className="h-5 px-2 font-semibold">
        <XCircle aria-hidden="true" className="size-3" strokeWidth={1.75} />
        <span>Habis</span>
      </Badge>
    );
  }

  if (stockMillis <= LOW_STOCK_THRESHOLD_MILLIS) {
    const qtyLabel = formatQuantityDisplay(
      millisToQuantityDecimal(stockMillis),
      item.unitAllowDecimal,
    );
    return (
      <Badge variant="warning" className="h-5 px-2 font-semibold">
        <AlertTriangle
          aria-hidden="true"
          className="size-3"
          strokeWidth={1.75}
        />
        <span>Sisa {qtyLabel}</span>
      </Badge>
    );
  }

  return null;
}

/**
 * Komponen grid katalog produk POS lengkap dengan filter kategori, pencarian barcode,
 * toggle tampilan padat/foto, dan palet perintah `Ctrl+K`.
 *
 * @param props Data katalog, state filter, dan handler interaksi kasir.
 * @returns Area `<section>` katalog produk.
 */
export function PosCatalogGrid({
  items,
  categories,
  selectedCategoryId,
  onSelectCategory,
  searchQuery,
  onSearchChange,
  searchInputRef,
  onSearchEnter,
  onAddItem,
  viewMode,
  onViewModeChange,
  moduleStock,
  isLoading,
  loadError,
  onRetryLoad,
  commandOpen,
  onCommandOpenChange,
  canViewCatalog,
}: PosCatalogGridProps) {
  // Menyimpan URL foto yang gagal dimuat agar langsung beralih ke ikon placeholder tanpa request berulang.
  const [brokenImageUrls, setBrokenImageUrls] = useState<Set<string>>(
    () => new Set(),
  );

  /**
   * Menandai sebuah URL gambar sebagai rusak di state `Set` secara imutabel.
   *
   * @param url Alamat gambar yang memicu event `onError`.
   */
  function markImageBroken(url: string) {
    setBrokenImageUrls((prev) => {
      if (prev.has(url)) {
        return prev;
      }
      const next = new Set(prev);
      next.add(url);
      return next;
    });
  }
  const normalizedSearch = searchQuery.trim().toLowerCase();
  const trimmedSearch = searchQuery.trim();
  const favoriteCount = items.reduce(
    (count, item) => count + (item.isFavorite ? 1 : 0),
    0,
  );
  const selectedCategoryName =
    selectedCategoryId === FAVORITES_TAB
      ? "Favorit"
      : selectedCategoryId === ALL_CATEGORIES_TAB
        ? null
        : (categories.find((category) => category.id === selectedCategoryId)
            ?.name ?? null);

  const filteredItems = useMemo(
    () =>
      items.filter((item) => {
        if (selectedCategoryId === FAVORITES_TAB) {
          if (!item.isFavorite) {
            return false;
          }
        } else if (
          selectedCategoryId !== ALL_CATEGORIES_TAB &&
          item.categoryId !== selectedCategoryId
        ) {
          return false;
        }

        if (!normalizedSearch) {
          return true;
        }

        const matchesName = item.name.toLowerCase().includes(normalizedSearch);
        const matchesSku =
          item.sku?.toLowerCase().includes(normalizedSearch) ?? false;
        const matchesBarcode =
          item.barcode?.toLowerCase().includes(normalizedSearch) ?? false;
        return matchesName || matchesSku || matchesBarcode;
      }),
    [items, selectedCategoryId, normalizedSearch],
  );

  // Susun teks pengumuman untuk screen reader setiap kali hasil filter kategori/pencarian berubah.
  const isFiltered =
    trimmedSearch.length > 0 || selectedCategoryId !== ALL_CATEGORIES_TAB;
  let filterStatusAnnouncement = "";
  if (!isLoading && !loadError && items.length > 0 && isFiltered) {
    if (filteredItems.length === 0) {
      filterStatusAnnouncement =
        trimmedSearch.length > 0
          ? `Tidak ada produk yang cocok untuk pencarian ${trimmedSearch}`
          : "Tidak ada produk yang cocok";
    } else {
      const parts = [`Menampilkan ${filteredItems.length} produk`];
      if (selectedCategoryName) {
        parts.push(`di kategori ${selectedCategoryName}`);
      }
      if (trimmedSearch.length > 0) {
        parts.push(`untuk pencarian ${trimmedSearch}`);
      }
      filterStatusAnnouncement = parts.join(" ");
    }
  }

  /**
   * Menangani tombol keyboard di kotak pencarian:
   * - `Enter`: memicu pencocokan cepat barcode/SKU dan menambahkan produk ke keranjang.
   * - `Escape`: mengosongkan kata kunci jika kolom sedang terisi.
   *
   * @param event Event keyboard dari input pencarian.
   */
  function handleSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      onSearchEnter();
    } else if (event.key === "Escape" && searchQuery.length > 0) {
      event.preventDefault();
      onSearchChange("");
    }
  }

  return (
    <section
      aria-label="Katalog produk"
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background p-4 sm:p-5 lg:p-6"
    >
      {/* Area tersembunyi visual untuk mengumumkan jumlah hasil filter kepada pembaca layar. */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      >
        {filterStatusAnnouncement}
      </div>
      <div className="shrink-0 space-y-3">
        <Tabs value={selectedCategoryId} onValueChange={onSelectCategory}>
          <div className="overflow-x-auto pb-1">
            <TabsList className="inline-flex h-auto min-h-11 w-max min-w-full justify-start gap-2 rounded-xl bg-muted p-1">
              <TabsTrigger
                value={ALL_CATEGORIES_TAB}
                className="min-h-11 flex-none rounded-lg px-4 text-sm font-medium data-active:bg-primary data-active:text-primary-foreground data-active:hover:text-primary-foreground data-active:shadow-none"
              >
                Semua
              </TabsTrigger>
              <TabsTrigger
                value={FAVORITES_TAB}
                className="min-h-11 flex-none gap-1.5 rounded-lg px-4 text-sm font-medium data-active:bg-primary data-active:text-primary-foreground data-active:hover:text-primary-foreground data-active:shadow-none"
              >
                <Star
                  aria-hidden="true"
                  strokeWidth={1.75}
                  className={
                    selectedCategoryId === FAVORITES_TAB
                      ? "size-4 fill-current"
                      : "size-4 text-amber-600"
                  }
                />
                <span>Favorit</span>
                {favoriteCount > 0 ? (
                  <Badge
                    variant="outline"
                    className={
                      selectedCategoryId === FAVORITES_TAB
                        ? "ml-0.5 h-5 min-w-5 justify-center border-transparent bg-primary-foreground px-1.5 text-xs font-semibold tabular-nums text-primary"
                        : "ml-0.5 h-5 min-w-5 justify-center border-border bg-background px-1.5 text-xs font-semibold tabular-nums text-foreground"
                    }
                  >
                    {favoriteCount}
                  </Badge>
                ) : null}
              </TabsTrigger>
              {categories.map((category) => (
                <TabsTrigger
                  key={category.id}
                  value={category.id}
                  className="min-h-11 flex-none rounded-lg px-4 text-sm font-medium data-active:bg-primary data-active:text-primary-foreground data-active:hover:text-primary-foreground data-active:shadow-none"
                >
                  {category.name}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
        </Tabs>

        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search
              aria-hidden="true"
              strokeWidth={1.75}
              className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(event) => onSearchChange(event.target.value)}
              onKeyDown={handleSearchKeyDown}
              placeholder="Cari nama, SKU, atau scan barcode (F2)"
              aria-label="Cari produk atau scan barcode"
              className="h-11 min-h-11 pr-12 pl-10 text-sm"
            />
            {searchQuery.length > 0 ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => {
                      onSearchChange("");
                      searchInputRef.current?.focus();
                    }}
                    aria-label="Hapus pencarian"
                    className="absolute top-1/2 right-0 -translate-y-1/2"
                  >
                    <X className="size-4" strokeWidth={1.75} />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Hapus pencarian</TooltipContent>
              </Tooltip>
            ) : null}
          </div>

          <div
            role="group"
            aria-label="Mode tampilan menu"
            className="inline-flex min-h-11 shrink-0 items-stretch gap-1 rounded-lg border border-border bg-muted"
          >
            <button
              type="button"
              aria-pressed={viewMode === "compact"}
              onClick={() => onViewModeChange("compact")}
              className={`inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-[7px] border px-2.5 text-xs transition-colors duration-150 outline-none focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring sm:gap-1.5 sm:px-3 sm:text-sm ${
                viewMode === "compact"
                  ? "border-primary bg-card font-semibold text-primary"
                  : "border-transparent font-medium text-ink-secondary hover:text-foreground"
              }`}
            >
              <LayoutGrid
                aria-hidden="true"
                className="size-4 shrink-0"
                strokeWidth={1.75}
              />
              <span>Padat</span>
            </button>
            <button
              type="button"
              aria-pressed={viewMode === "photo"}
              onClick={() => onViewModeChange("photo")}
              className={`inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-[7px] border px-2.5 text-xs transition-colors duration-150 outline-none focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring sm:gap-1.5 sm:px-3 sm:text-sm ${
                viewMode === "photo"
                  ? "border-primary bg-card font-semibold text-primary"
                  : "border-transparent font-medium text-ink-secondary hover:text-foreground"
              }`}
            >
              <ImageIcon
                aria-hidden="true"
                className="size-4 shrink-0"
                strokeWidth={1.75}
              />
              <span>Foto</span>
            </button>
          </div>
        </div>
      </div>

      <ScrollArea className="mt-3 min-h-0 flex-1">
        {isLoading ? (
          <div className="grid grid-cols-2 gap-3 pb-4 md:grid-cols-3 xl:grid-cols-4 xl:gap-4">
            {Array.from({ length: 6 }).map((_, index) =>
              viewMode === "photo" ? (
                <div
                  key={index}
                  className="flex flex-col rounded-xl border border-border/60 bg-card p-2.5"
                >
                  <Skeleton className="aspect-[4/3] w-full rounded-lg" />
                  <Skeleton className="mt-2.5 h-4 w-3/4" />
                  <Skeleton className="mt-2.5 h-6 w-1/2" />
                </div>
              ) : (
                <Skeleton
                  key={index}
                  className="min-h-28 rounded-xl border border-border/60"
                />
              ),
            )}
          </div>
        ) : loadError ? (
          <StateCard
            compact
            tone="danger"
            className="min-h-64"
            icon={<AlertCircle className="size-5" strokeWidth={1.75} />}
            title={loadError}
            description="Periksa koneksi jaringan lalu coba muat ulang katalog."
            actions={
              <Button
                type="button"
                variant="outline"
                onClick={onRetryLoad}
                className="min-h-11"
              >
                <RefreshCw className="size-4" strokeWidth={1.75} />
                <span>Coba lagi</span>
              </Button>
            }
          />
        ) : items.length === 0 ? (
          <StateCard
            compact
            tone="neutral"
            className="min-h-64 border-dashed"
            icon={<Package className="size-5" strokeWidth={1.75} />}
            title="Belum ada produk"
            description="Tambahkan produk aktif terlebih dahulu sebelum bertransaksi."
            actions={
              canViewCatalog ? (
                <Button asChild className="min-h-11">
                  <Link href="/dashboard/catalog">Buka Katalog</Link>
                </Button>
              ) : undefined
            }
          />
        ) : filteredItems.length === 0 ? (
          selectedCategoryId === FAVORITES_TAB && favoriteCount === 0 ? (
            <StateCard
              compact
              tone="neutral"
              className="min-h-64 border-dashed"
              icon={<Star className="size-5" strokeWidth={1.75} />}
              title="Belum ada item favorit"
              description="Tandai bintang pada menu Katalog untuk menampilkan produk andalan di sini."
              actions={
                <>
                  {canViewCatalog ? (
                    <Button asChild className="min-h-11">
                      <Link href="/dashboard/catalog">Buka Katalog</Link>
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      onSearchChange("");
                      onSelectCategory(ALL_CATEGORIES_TAB);
                      searchInputRef.current?.focus();
                    }}
                    className="min-h-11"
                  >
                    Lihat semua produk
                  </Button>
                </>
              }
            />
          ) : (
            <StateCard
              compact
              tone="neutral"
              className="min-h-64"
              icon={<Search className="size-5" strokeWidth={1.75} />}
              title={
                normalizedSearch
                  ? `Tidak ada produk untuk '${searchQuery.trim()}'`
                  : "Tidak ada produk di kategori ini"
              }
              description={
                normalizedSearch
                  ? "Coba kata kunci lain atau bersihkan pencarian untuk melihat semua produk."
                  : "Pilih kategori lain atau tampilkan semua produk."
              }
              actions={
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    onSearchChange("");
                    onSelectCategory(ALL_CATEGORIES_TAB);
                    searchInputRef.current?.focus();
                  }}
                  className="min-h-11"
                >
                  Hapus pencarian
                </Button>
              }
            />
          )
        ) : (
          <div className="grid grid-cols-2 gap-3 pb-4 md:grid-cols-3 xl:grid-cols-4 xl:gap-4">
            {filteredItems.map((item) => {
              const outOfStock = isItemOutOfStock(item, moduleStock);
              const stockBadge = renderStockBadge(item, moduleStock);

              // Pada mode Foto, validasi URL gambar dan fallback ke ikon bila URL tidak aman/rusak.
              if (viewMode === "photo") {
                const safeImageUrl =
                  isSafeItemImageUrl(item.imageUrl) &&
                  !brokenImageUrls.has(item.imageUrl)
                    ? item.imageUrl
                    : null;

                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={outOfStock}
                    onClick={() => onAddItem(item)}
                    className={`flex h-full flex-col overflow-hidden rounded-xl border p-2.5 text-left transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      outOfStock
                        ? "cursor-not-allowed border-border bg-muted/60"
                        : "cursor-pointer border-border bg-card hover:border-primary-border hover:bg-primary-soft/60 active:bg-primary-soft"
                    }`}
                  >
                    <div className="aspect-[4/3] w-full shrink-0 overflow-hidden rounded-lg bg-muted">
                      {safeImageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element -- Menu item photos support dynamic local and external HTTPS URLs
                        <img
                          src={safeImageUrl}
                          alt={item.name}
                          width={480}
                          height={360}
                          loading="lazy"
                          decoding="async"
                          onError={() => markImageBroken(safeImageUrl)}
                          className={`h-full w-full object-cover ${
                            outOfStock ? "opacity-45" : ""
                          }`}
                        />
                      ) : (
                        <div
                          className={`flex h-full w-full items-center justify-center text-muted-foreground ${
                            outOfStock ? "opacity-45" : ""
                          }`}
                        >
                          {item.type === "jasa" ? (
                            <Wrench
                              aria-hidden="true"
                              className="size-8"
                              strokeWidth={1.75}
                            />
                          ) : (
                            <Package
                              aria-hidden="true"
                              className="size-8"
                              strokeWidth={1.75}
                            />
                          )}
                        </div>
                      )}
                    </div>

                    <div className="mt-2.5 flex min-w-0 flex-1 flex-col justify-between">
                      <div className="min-w-0 space-y-1">
                        <p className="line-clamp-2 text-sm leading-[18px] font-medium text-foreground">
                          {item.name}
                        </p>
                        {item.unitAllowDecimal ? (
                          <p className="text-xs text-muted-foreground">
                            Satuan {item.unitSymbol}
                          </p>
                        ) : null}
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-end justify-between gap-1.5">
                        <span className="text-base font-semibold tabular-nums text-foreground sm:text-lg">
                          {formatRupiah(item.price)}
                        </span>
                        {stockBadge}
                      </div>
                    </div>
                  </button>
                );
              }

              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={outOfStock}
                  onClick={() => onAddItem(item)}
                  className={`flex min-h-28 flex-col justify-between rounded-xl border p-3 text-left transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    outOfStock
                      ? "cursor-not-allowed border-border bg-secondary/50"
                      : "cursor-pointer border-border bg-card hover:border-primary-border hover:bg-primary-soft/60 active:bg-primary-soft"
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <p
                      className={`line-clamp-2 text-sm leading-[18px] font-medium ${
                        outOfStock ? "text-muted-foreground" : "text-foreground"
                      }`}
                    >
                      {item.name}
                    </p>
                    {item.unitAllowDecimal ? (
                      <p className="text-xs text-muted-foreground">
                        Satuan {item.unitSymbol}
                      </p>
                    ) : null}
                  </div>

                  <div className="mt-3 flex flex-wrap items-end justify-between gap-2">
                    <span
                      className={`text-lg font-semibold tabular-nums ${
                        outOfStock ? "text-muted-foreground" : "text-foreground"
                      }`}
                    >
                      {formatRupiah(item.price)}
                    </span>
                    {stockBadge}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </ScrollArea>

      <CommandDialog
        open={commandOpen}
        onOpenChange={onCommandOpenChange}
        title="Cari cepat produk"
        description="Ketik nama, SKU, atau barcode lalu tekan Enter untuk menambah ke keranjang."
      >
        <CommandInput placeholder="Cari nama, SKU, atau barcode..." />
        {commandOpen ? (
          <CommandList>
            <CommandEmpty>Produk tidak ditemukan.</CommandEmpty>
            <CommandGroup heading="Produk aktif">
              {items.map((item) => {
                const outOfStock = isItemOutOfStock(item, moduleStock);
                const stockQtyText =
                  moduleStock && item.trackStock
                    ? `Stok ${formatQuantityDisplay(
                        millisToQuantityDecimal(item.outletStockMillis ?? 0),
                        item.unitAllowDecimal,
                      )} ${item.unitSymbol}`
                    : item.unitSymbol;
                // Sertakan `item.id` pada `value` agar cmdk tetap membedakan produk dengan nama/SKU mirip.
                const filterValue = `${[item.name, item.sku, item.barcode]
                  .filter(Boolean)
                  .join(" ")} ${item.id}`;

                return (
                  <CommandItem
                    key={item.id}
                    value={filterValue}
                    disabled={outOfStock}
                    onSelect={() => {
                      if (outOfStock) return;
                      onAddItem(item);
                      onCommandOpenChange(false);
                    }}
                    className="justify-between gap-3"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-foreground">
                        {item.name}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {[item.sku || item.barcode, stockQtyText]
                          .filter(Boolean)
                          .join(" • ")}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {outOfStock ? (
                        <Badge variant="danger" className="h-5 px-2 font-semibold">
                          <XCircle
                            aria-hidden="true"
                            className="size-3"
                            strokeWidth={1.75}
                          />
                          <span>Habis</span>
                        </Badge>
                      ) : null}
                      <span className="font-semibold tabular-nums text-foreground">
                        {formatRupiah(item.price)}
                      </span>
                    </div>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </CommandList>
        ) : null}
      </CommandDialog>
    </section>
  );
}