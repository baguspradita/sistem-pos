"use client";

import { AlertCircle, Package, RefreshCw, Search, Star, X } from "lucide-react";
import Link from "next/link";
import type { KeyboardEvent, RefObject } from "react";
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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { formatRupiah } from "@/lib/money";
import {
  formatQuantityDisplay,
  LOW_STOCK_THRESHOLD_MILLIS,
  millisToQuantityDecimal,
  type PosCatalogItem,
  type PosCategoryOption,
} from "./pos-types";

export const ALL_CATEGORIES_TAB = "all";
export const FAVORITES_TAB = "favorites";

interface PosCatalogGridProps {
  items: PosCatalogItem[];
  categories: PosCategoryOption[];
  selectedCategoryId: string;
  onSelectCategory: (categoryId: string) => void;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onSearchEnter: () => void;
  onAddItem: (item: PosCatalogItem) => void;
  moduleStock: boolean;
  isLoading: boolean;
  loadError: string | null;
  onRetryLoad: () => void;
  commandOpen: boolean;
  onCommandOpenChange: (open: boolean) => void;
  canViewCatalog: boolean;
}

function isItemOutOfStock(item: PosCatalogItem, moduleStock: boolean): boolean {
  if (!moduleStock || !item.trackStock) {
    return false;
  }
  return (item.outletStockMillis ?? 0) <= 0;
}

function renderStockBadge(item: PosCatalogItem, moduleStock: boolean) {
  if (!moduleStock || !item.trackStock) {
    return null;
  }

  const stockMillis = item.outletStockMillis ?? 0;
  if (stockMillis <= 0) {
    return (
      <Badge
        variant="outline"
        className="h-5 border-rose-200 bg-rose-50 px-2 text-xs font-semibold text-rose-800"
      >
        Habis
      </Badge>
    );
  }

  if (stockMillis <= LOW_STOCK_THRESHOLD_MILLIS) {
    const qtyLabel = formatQuantityDisplay(
      millisToQuantityDecimal(stockMillis),
      item.unitAllowDecimal,
    );
    return (
      <Badge
        variant="outline"
        className="h-5 border-amber-300 bg-amber-50 px-2 text-xs font-semibold text-amber-900"
      >
        Sisa {qtyLabel}
      </Badge>
    );
  }

  return null;
}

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
  moduleStock,
  isLoading,
  loadError,
  onRetryLoad,
  commandOpen,
  onCommandOpenChange,
  canViewCatalog,
}: PosCatalogGridProps) {
  const normalizedSearch = searchQuery.trim().toLowerCase();
  const favoriteCount = items.reduce(
    (count, item) => count + (item.isFavorite ? 1 : 0),
    0,
  );

  const filteredItems = items.filter((item) => {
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
    const matchesSku = item.sku?.toLowerCase().includes(normalizedSearch) ?? false;
    const matchesBarcode =
      item.barcode?.toLowerCase().includes(normalizedSearch) ?? false;
    return matchesName || matchesSku || matchesBarcode;
  });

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
                    <X className="size-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Hapus pencarian</TooltipContent>
              </Tooltip>
            ) : null}
          </div>
        </div>
      </div>

      <ScrollArea className="mt-3 min-h-0 flex-1">
        {isLoading ? (
          <div className="grid grid-cols-2 gap-3 pb-4 lg:grid-cols-3 xl:grid-cols-4 xl:gap-4">
            {Array.from({ length: 6 }).map((_, index) => (
              <Skeleton
                key={index}
                className="min-h-28 rounded-xl border border-border/60"
              />
            ))}
          </div>
        ) : loadError ? (
          <div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-border bg-card p-6 text-center">
            <AlertCircle className="size-10 text-destructive" />
            <p className="mt-3 text-base font-semibold text-foreground">
              {loadError}
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={onRetryLoad}
              className="mt-4 min-h-11"
            >
              <RefreshCw className="size-4" />
              <span>Coba lagi</span>
            </Button>
          </div>
        ) : items.length === 0 ? (
          <div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card p-6 text-center">
            <Package className="size-10 text-muted-foreground" />
            <p className="mt-3 text-base font-semibold text-foreground">
              Belum ada produk
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              Tambahkan produk aktif terlebih dahulu sebelum bertransaksi.
            </p>
            {canViewCatalog ? (
              <Button asChild className="mt-4 min-h-11">
                <Link href="/dashboard/catalog">Buka Katalog</Link>
              </Button>
            ) : null}
          </div>
        ) : filteredItems.length === 0 ? (
          selectedCategoryId === FAVORITES_TAB && favoriteCount === 0 ? (
            <div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card p-6 text-center">
              <Star className="size-9 text-muted-foreground" />
              <p className="mt-3 text-base font-semibold text-foreground">
                Belum ada item favorit. Tandai bintang pada menu Katalog.
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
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
              </div>
            </div>
          ) : (
            <div className="flex min-h-64 flex-col items-center justify-center rounded-xl border border-border bg-card p-6 text-center">
              <Search className="size-9 text-muted-foreground" />
              <p className="mt-3 text-base font-semibold text-foreground">
                {normalizedSearch
                  ? `Tidak ada produk untuk '${searchQuery.trim()}'`
                  : "Tidak ada produk di kategori ini"}
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  onSearchChange("");
                  onSelectCategory(ALL_CATEGORIES_TAB);
                  searchInputRef.current?.focus();
                }}
                className="mt-4 min-h-11"
              >
                Hapus pencarian
              </Button>
            </div>
          )
        ) : (
          <div className="grid grid-cols-2 gap-3 pb-4 lg:grid-cols-3 xl:grid-cols-4 xl:gap-4">
            {filteredItems.map((item) => {
              const outOfStock = isItemOutOfStock(item, moduleStock);
              const stockBadge = renderStockBadge(item, moduleStock);

              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={outOfStock}
                  onClick={() => onAddItem(item)}
                  className={`flex min-h-28 flex-col justify-between rounded-xl border p-3 text-left transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    outOfStock
                      ? "cursor-not-allowed border-border bg-muted/60 opacity-60"
                      : "cursor-pointer border-border bg-card hover:border-primary/50 hover:bg-emerald-50/40 active:bg-emerald-50"
                  }`}
                >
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

                  <div className="mt-3 flex items-end justify-between gap-2">
                    <span className="text-lg font-semibold tabular-nums text-foreground">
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
                      <Badge
                        variant="outline"
                        className="border-rose-200 bg-rose-50 text-rose-800"
                      >
                        Habis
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
      </CommandDialog>
    </section>
  );
}