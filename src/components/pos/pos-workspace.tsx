"use client";

import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { toast } from "sonner";
import { v7 as uuidv7 } from "uuid";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { UserRole } from "@/db/schema.mysql";
import { canAccess } from "@/lib/auth/permissions";
import {
  calculateSaleTotals,
  QUANTITY_SCALE,
  quantityToMillis,
} from "@/lib/money";
import { MAX_SALE_LINES } from "@/lib/validators/sale";
import { PosCartPanel } from "./pos-cart-panel";
import { ALL_CATEGORIES_TAB, PosCatalogGrid } from "./pos-catalog-grid";
import { PosPaymentDialog } from "./pos-payment-dialog";
import { PosReceiptDialog } from "./pos-receipt-dialog";
import { PosShiftDialog } from "./pos-shift-dialog";
import { PosTopBar } from "./pos-top-bar";
import {
  clearPosCartStorage,
  formatQuantityDisplay,
  getPosCartStorageKey,
  millisToQuantityDecimal,
  parsePersistedPosCart,
  readPosCartFromStorage,
  reconcilePosCartWithCatalog,
  serializeCartLinesForStorage,
  writePosCartToStorage,
  type PosCartLine,
  type PosCatalogItem,
  type PosCategoryOption,
  type PosOutletOption,
  type PosPaymentMethod,
  type PosTenantInfo,
  type SerializedCheckoutSale,
  type SerializedShift,
} from "./pos-types";

interface ApiCatalogItemPayload {
  id: string;
  categoryId: string | null;
  categoryName: string | null;
  unitName: string;
  unitSymbol: string;
  unitAllowDecimal: boolean;
  type: PosCatalogItem["type"];
  name: string;
  sku: string | null;
  barcode: string | null;
  price: number;
  trackStock: boolean;
  isFavorite: boolean;
}

interface ApiStockOverviewPayload {
  items?: Array<{
    itemId: string;
    quantity: string;
  }>;
}

interface PosWorkspaceProps {
  userName: string;
  userRole: UserRole;
  tenant: PosTenantInfo;
  outlets: PosOutletOption[];
  initialOutletId: string;
  initialItems: PosCatalogItem[];
  initialCategories: PosCategoryOption[];
  paymentMethods: PosPaymentMethod[];
  initialShift: SerializedShift | null;
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tagName = target.tagName.toUpperCase();
  return (
    tagName === "INPUT" ||
    tagName === "TEXTAREA" ||
    tagName === "SELECT" ||
    target.isContentEditable
  );
}

function parseOutletStockMillis(
  trackStock: boolean,
  rawQuantity: string | undefined,
): number | null {
  if (!trackStock) {
    return null;
  }
  if (!rawQuantity) {
    return 0;
  }
  try {
    return quantityToMillis(rawQuantity);
  } catch {
    return 0;
  }
}

function subscribeStorageEvents(callback: () => void): () => void {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

function getStorageItemSnapshot(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function getStorageServerSnapshot(): null {
  return null;
}

export function PosWorkspace({
  userName,
  userRole,
  tenant,
  outlets,
  initialOutletId,
  initialItems,
  initialCategories,
  paymentMethods,
  initialShift,
}: PosWorkspaceProps) {
  const router = useRouter();
  const [selectedOutletId, setSelectedOutletId] = useState(initialOutletId);
  const [catalogOutletId, setCatalogOutletId] = useState(initialOutletId);
  const [catalogItems, setCatalogItems] = useState<PosCatalogItem[]>(initialItems);
  const [currentShift, setCurrentShift] = useState<SerializedShift | null>(
    initialShift,
  );
  const [selectedCategoryId, setSelectedCategoryId] = useState(ALL_CATEGORIES_TAB);
  const [searchQuery, setSearchQuery] = useState("");
  const [cartOverride, setCartOverride] = useState<{
    outletId: string;
    lines: PosCartLine[];
  } | null>(null);
  const [checkoutIdempotencyKey, setCheckoutIdempotencyKey] = useState<
    string | null
  >(null);

  const [isCatalogLoading, setIsCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [lastSale, setLastSale] = useState<SerializedCheckoutSale | null>(null);
  const [shiftDialogState, setShiftDialogState] = useState<{
    open: boolean;
    mode: "open" | "close";
  }>({ open: false, mode: "open" });
  const [pendingOutletId, setPendingOutletId] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const outletReloadControllerRef = useRef<AbortController | null>(null);
  const hasRedirectedForAuthRef = useRef(false);

  const cartStorageKey = getPosCartStorageKey(tenant.id, selectedOutletId);
  const rawStoredCart = useSyncExternalStore(
    subscribeStorageEvents,
    () => getStorageItemSnapshot(cartStorageKey),
    getStorageServerSnapshot,
  );

  const persistedCartState = useMemo(() => {
    if (catalogOutletId !== selectedOutletId || !rawStoredCart) {
      return { lines: [] as PosCartLine[], needsSync: false };
    }
    const savedItems = parsePersistedPosCart(rawStoredCart);
    const reconciled = reconcilePosCartWithCatalog(
      savedItems,
      catalogItems,
      tenant.moduleStock,
    );
    const canonicalSaved = JSON.stringify(savedItems);
    const canonicalReconciled = JSON.stringify(
      serializeCartLinesForStorage(reconciled),
    );
    return {
      lines: reconciled,
      needsSync:
        rawStoredCart !== canonicalSaved ||
        canonicalSaved !== canonicalReconciled,
    };
  }, [
    catalogItems,
    catalogOutletId,
    rawStoredCart,
    selectedOutletId,
    tenant.moduleStock,
  ]);

  const cartLines =
    cartOverride && cartOverride.outletId === selectedOutletId
      ? cartOverride.lines
      : persistedCartState.lines;

  const commitCartLines = useCallback(
    (nextLines: PosCartLine[]) => {
      setCartOverride({ outletId: selectedOutletId, lines: nextLines });
      writePosCartToStorage(tenant.id, selectedOutletId, nextLines);
    },
    [selectedOutletId, tenant.id],
  );

  const clearCurrentOutletCart = useCallback(() => {
    setCartOverride({ outletId: selectedOutletId, lines: [] });
    clearPosCartStorage(tenant.id, selectedOutletId);
  }, [selectedOutletId, tenant.id]);

  const handleSessionExpired = useCallback(() => {
    if (hasRedirectedForAuthRef.current) {
      return;
    }
    hasRedirectedForAuthRef.current = true;
    toast.error("Sesi berakhir. Masuk kembali untuk melanjutkan.");
    router.push("/login");
  }, [router]);

  const activeOutlet =
    outlets.find((outlet) => outlet.id === selectedOutletId) ?? outlets[0];
  const pendingOutlet = pendingOutletId
    ? outlets.find((outlet) => outlet.id === pendingOutletId) ?? null
    : null;

  const focusSearchInput = useCallback(() => {
    window.requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
  }, []);

  useEffect(() => {
    searchInputRef.current?.focus();
    return () => {
      outletReloadControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (cartOverride && cartOverride.outletId === selectedOutletId) {
      return;
    }
    if (!persistedCartState.needsSync) {
      return;
    }
    writePosCartToStorage(
      tenant.id,
      selectedOutletId,
      persistedCartState.lines,
    );
  }, [cartOverride, persistedCartState, selectedOutletId, tenant.id]);

  const loadOutletState = useCallback(
    async (outletId: string, showLoadingSkeleton: boolean) => {
      outletReloadControllerRef.current?.abort();
      const controller = new AbortController();
      outletReloadControllerRef.current = controller;

      if (showLoadingSkeleton) {
        setIsCatalogLoading(true);
        setCatalogError(null);
      }

      try {
        const encodedOutlet = encodeURIComponent(outletId);
        const [itemsRes, stockRes, shiftRes] = await Promise.all([
          fetch("/api/items", { signal: controller.signal }),
          fetch(`/api/stock?outletId=${encodedOutlet}`, {
            signal: controller.signal,
          }),
          fetch(`/api/shifts/current?outletId=${encodedOutlet}`, {
            signal: controller.signal,
          }),
        ]);

        if (
          itemsRes.status === 401 ||
          stockRes.status === 401 ||
          shiftRes.status === 401
        ) {
          handleSessionExpired();
          return;
        }

        if (!itemsRes.ok || !stockRes.ok || !shiftRes.ok) {
          if (showLoadingSkeleton) {
            setCatalogError("Katalog gagal dimuat. Periksa koneksi.");
          }
          return;
        }

        const [itemsData, stockData, shiftData] = (await Promise.all([
          itemsRes.json(),
          stockRes.json(),
          shiftRes.json(),
        ])) as [
          { items?: ApiCatalogItemPayload[] },
          ApiStockOverviewPayload,
          { shift?: SerializedShift | null },
        ];

        const stockMap = new Map<string, string>();
        for (const stockItem of stockData.items ?? []) {
          stockMap.set(stockItem.itemId, stockItem.quantity);
        }

        const nextCatalogItems: PosCatalogItem[] = (itemsData.items ?? []).map(
          (item) => ({
            ...item,
            outletStockMillis: parseOutletStockMillis(
              item.trackStock,
              stockMap.get(item.id),
            ),
          }),
        );

        setCatalogItems(nextCatalogItems);
        setCatalogOutletId(outletId);
        setCurrentShift(shiftData.shift ?? null);
        setCatalogError(null);

        if (showLoadingSkeleton) {
          const savedForOutlet = readPosCartFromStorage(tenant.id, outletId);
          const restoredLines = reconcilePosCartWithCatalog(
            savedForOutlet,
            nextCatalogItems,
            tenant.moduleStock,
          );
          setCartOverride({ outletId, lines: restoredLines });
          if (savedForOutlet.length > 0) {
            writePosCartToStorage(tenant.id, outletId, restoredLines);
          }
        } else {
          setCartOverride((prev) => {
            if (!prev || prev.outletId !== outletId || prev.lines.length === 0) {
              return prev;
            }
            return {
              outletId,
              lines: reconcilePosCartWithCatalog(
                serializeCartLinesForStorage(prev.lines),
                nextCatalogItems,
                tenant.moduleStock,
              ),
            };
          });
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        if (showLoadingSkeleton) {
          setCatalogError("Katalog gagal dimuat. Periksa koneksi.");
        }
      } finally {
        if (!controller.signal.aborted && showLoadingSkeleton) {
          setIsCatalogLoading(false);
        }
      }
    },
    [handleSessionExpired, tenant.id, tenant.moduleStock],
  );

  const commitOutletSwitch = useCallback(
    (nextOutletId: string) => {
      clearPosCartStorage(tenant.id, selectedOutletId);
      setSelectedOutletId(nextOutletId);
      setCartOverride({ outletId: nextOutletId, lines: [] });
      setCheckoutIdempotencyKey(null);
      setMobileCartOpen(false);
      setPaymentOpen(false);
      void loadOutletState(nextOutletId, true);
      focusSearchInput();
    },
    [focusSearchInput, loadOutletState, selectedOutletId, tenant.id],
  );

  const handleOutletChange = useCallback(
    (nextOutletId: string) => {
      if (nextOutletId === selectedOutletId) {
        return;
      }
      if (cartLines.length > 0) {
        setPendingOutletId(nextOutletId);
        return;
      }
      commitOutletSwitch(nextOutletId);
    },
    [cartLines.length, commitOutletSwitch, selectedOutletId],
  );

  const handleAddItem = useCallback(
    (item: PosCatalogItem) => {
      if (tenant.moduleShift && !currentShift) {
        toast.info("Buka kasir dulu sebelum memulai transaksi");
        setShiftDialogState({ open: true, mode: "open" });
        return;
      }

      if (
        tenant.moduleStock &&
        item.trackStock &&
        (item.outletStockMillis ?? 0) <= 0
      ) {
        toast.error(`Stok ${item.name} habis`);
        return;
      }

      const existing = cartLines.find((line) => line.itemId === item.id);
      if (!existing && cartLines.length >= MAX_SALE_LINES) {
        toast.error("Maksimal 100 baris item dalam satu transaksi");
        return;
      }

      const stockMillis = item.outletStockMillis;

      if (!existing) {
        let initialQtyMillis = QUANTITY_SCALE;
        if (
          tenant.moduleStock &&
          item.trackStock &&
          stockMillis !== null &&
          stockMillis < QUANTITY_SCALE
        ) {
          if (!item.unitAllowDecimal) {
            toast.warning(
              `Stok ${item.name} tinggal ${formatQuantityDisplay(
                millisToQuantityDecimal(stockMillis),
                false,
              )}`,
            );
            return;
          }
          initialQtyMillis = stockMillis;
          toast.warning(
            `Stok ${item.name} tinggal ${formatQuantityDisplay(
              millisToQuantityDecimal(stockMillis),
              true,
            )}`,
          );
        }

        commitCartLines([
          ...cartLines,
          {
            itemId: item.id,
            name: item.name,
            unitSymbol: item.unitSymbol,
            unitAllowDecimal: item.unitAllowDecimal,
            unitPrice: item.price,
            quantity: millisToQuantityDecimal(initialQtyMillis),
            trackStock: item.trackStock,
            outletStockMillis: stockMillis,
          },
        ]);
        setCheckoutIdempotencyKey(null);
        return;
      }

      const currentMillis = quantityToMillis(existing.quantity);
      let nextMillis = currentMillis + QUANTITY_SCALE;

      if (tenant.moduleStock && item.trackStock && stockMillis !== null) {
        if (currentMillis >= stockMillis) {
          toast.warning(
            `Stok ${item.name} tinggal ${formatQuantityDisplay(
              millisToQuantityDecimal(stockMillis),
              item.unitAllowDecimal,
            )}`,
          );
          return;
        }
        if (nextMillis > stockMillis) {
          nextMillis = stockMillis;
          toast.warning(
            `Stok ${item.name} tinggal ${formatQuantityDisplay(
              millisToQuantityDecimal(stockMillis),
              item.unitAllowDecimal,
            )}`,
          );
        }
      }

      commitCartLines(
        cartLines.map((line) =>
          line.itemId === item.id
            ? { ...line, quantity: millisToQuantityDecimal(nextMillis) }
            : line,
        ),
      );
      setCheckoutIdempotencyKey(null);
    },
    [
      cartLines,
      commitCartLines,
      currentShift,
      tenant.moduleShift,
      tenant.moduleStock,
    ],
  );

  const handleStepLine = useCallback(
    (itemId: string, deltaWhole: number) => {
      const target = cartLines.find((line) => line.itemId === itemId);
      if (!target) {
        return;
      }

      const currentMillis = quantityToMillis(target.quantity);
      let nextMillis = currentMillis + deltaWhole * QUANTITY_SCALE;
      if (nextMillis <= 0) {
        return;
      }

      if (
        deltaWhole > 0 &&
        tenant.moduleStock &&
        target.trackStock &&
        target.outletStockMillis !== null
      ) {
        if (currentMillis >= target.outletStockMillis) {
          toast.warning(
            `Stok ${target.name} tinggal ${formatQuantityDisplay(
              millisToQuantityDecimal(target.outletStockMillis),
              target.unitAllowDecimal,
            )}`,
          );
          return;
        }
        if (nextMillis > target.outletStockMillis) {
          nextMillis = target.outletStockMillis;
          toast.warning(
            `Stok ${target.name} tinggal ${formatQuantityDisplay(
              millisToQuantityDecimal(target.outletStockMillis),
              target.unitAllowDecimal,
            )}`,
          );
        }
      }

      commitCartLines(
        cartLines.map((line) =>
          line.itemId === itemId
            ? { ...line, quantity: millisToQuantityDecimal(nextMillis) }
            : line,
        ),
      );
      setCheckoutIdempotencyKey(null);
    },
    [cartLines, commitCartLines, tenant.moduleStock],
  );

  const handleSetLineQuantity = useCallback(
    (itemId: string, nextQuantity: string) => {
      const target = cartLines.find((line) => line.itemId === itemId);
      if (!target) {
        return;
      }

      let nextMillis = quantityToMillis(nextQuantity);
      if (nextMillis <= 0) {
        return;
      }

      if (
        tenant.moduleStock &&
        target.trackStock &&
        target.outletStockMillis !== null
      ) {
        if (target.outletStockMillis <= 0) {
          toast.error(`Stok ${target.name} habis`);
          return;
        }
        if (nextMillis > target.outletStockMillis) {
          nextMillis = target.outletStockMillis;
          toast.warning(
            `Stok ${target.name} tinggal ${formatQuantityDisplay(
              millisToQuantityDecimal(target.outletStockMillis),
              target.unitAllowDecimal,
            )}`,
          );
        }
      }

      commitCartLines(
        cartLines.map((line) =>
          line.itemId === itemId
            ? { ...line, quantity: millisToQuantityDecimal(nextMillis) }
            : line,
        ),
      );
      setCheckoutIdempotencyKey(null);
    },
    [cartLines, commitCartLines, tenant.moduleStock],
  );

  const handleRemoveLine = useCallback(
    (itemId: string) => {
      commitCartLines(cartLines.filter((line) => line.itemId !== itemId));
      setCheckoutIdempotencyKey(null);
    },
    [cartLines, commitCartLines],
  );

  const handleClearCart = useCallback(() => {
    clearCurrentOutletCart();
    setCheckoutIdempotencyKey(null);
  }, [clearCurrentOutletCart]);

  const handleSearchEnter = useCallback(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      return;
    }

    const lowered = trimmed.toLowerCase();
    const barcodeMatch = catalogItems.find(
      (item) => item.barcode?.trim().toLowerCase() === lowered,
    );
    const skuMatch =
      barcodeMatch ??
      catalogItems.find((item) => item.sku?.trim().toLowerCase() === lowered);

    if (skuMatch) {
      handleAddItem(skuMatch);
      setSearchQuery("");
      focusSearchInput();
      return;
    }

    const anyPartialMatch = catalogItems.some((item) => {
      const matchesName = item.name.toLowerCase().includes(lowered);
      const matchesSku = item.sku?.toLowerCase().includes(lowered) ?? false;
      const matchesBarcode =
        item.barcode?.toLowerCase().includes(lowered) ?? false;
      return matchesName || matchesSku || matchesBarcode;
    });

    if (!anyPartialMatch) {
      toast.error(`Barcode atau SKU '${trimmed}' tidak ditemukan`);
    }
  }, [catalogItems, focusSearchInput, handleAddItem, searchQuery]);

  const handleOpenPayment = useCallback(() => {
    if (cartLines.length === 0) {
      return;
    }
    if (tenant.moduleShift && !currentShift) {
      toast.info("Buka kasir dulu sebelum menyelesaikan pembayaran");
      setShiftDialogState({ open: true, mode: "open" });
      return;
    }
    if (!checkoutIdempotencyKey) {
      setCheckoutIdempotencyKey(uuidv7());
    }
    setPaymentOpen(true);
  }, [
    cartLines.length,
    checkoutIdempotencyKey,
    currentShift,
    tenant.moduleShift,
  ]);

  const handleSaleCreated = useCallback(
    (sale: SerializedCheckoutSale) => {
      clearCurrentOutletCart();
      setCheckoutIdempotencyKey(null);
      setPaymentOpen(false);
      setLastSale(sale);
      setReceiptOpen(true);
      void loadOutletState(selectedOutletId, false);
    },
    [clearCurrentOutletCart, loadOutletState, selectedOutletId],
  );

  const handleNewTransaction = useCallback(() => {
    setReceiptOpen(false);
    focusSearchInput();
  }, [focusSearchInput]);

  useEffect(() => {
    function onGlobalKeyDown(event: globalThis.KeyboardEvent) {
      const modalActive =
        paymentOpen ||
        receiptOpen ||
        shiftDialogState.open ||
        commandOpen ||
        pendingOutletId !== null;

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        if (!paymentOpen && !receiptOpen && !shiftDialogState.open) {
          event.preventDefault();
          setCommandOpen((prev) => !prev);
        }
        return;
      }

      if (modalActive) {
        return;
      }

      if (event.key === "F2") {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (event.key === "/" && !isEditableElement(event.target)) {
        event.preventDefault();
        searchInputRef.current?.focus();
        return;
      }

      if (event.key === "F4") {
        event.preventDefault();
        handleOpenPayment();
      }
    }

    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, [
    commandOpen,
    handleOpenPayment,
    paymentOpen,
    pendingOutletId,
    receiptOpen,
    shiftDialogState.open,
  ]);

  const cartTotals =
    cartLines.length > 0
      ? calculateSaleTotals(
          cartLines.map((line) => ({
            unitPrice: line.unitPrice,
            quantity: line.quantity,
          })),
        )
      : { subtotal: 0, total: 0 };

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-dvh flex-col overflow-hidden bg-background">
        <PosTopBar
          tenantName={tenant.name}
          tenantLogoUrl={tenant.logoUrl}
          timezone={tenant.timezone}
          userName={userName}
          userRole={userRole}
          outlets={outlets}
          selectedOutletId={selectedOutletId}
          onOutletChange={handleOutletChange}
          moduleShift={tenant.moduleShift}
          currentShift={currentShift}
          onOpenShiftDialog={(mode) =>
            setShiftDialogState({ open: true, mode })
          }
          onOpenCommandSearch={() => setCommandOpen(true)}
        />

        <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <PosCatalogGrid
            items={catalogItems}
            categories={initialCategories}
            selectedCategoryId={selectedCategoryId}
            onSelectCategory={setSelectedCategoryId}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            searchInputRef={searchInputRef}
            onSearchEnter={handleSearchEnter}
            onAddItem={handleAddItem}
            moduleStock={tenant.moduleStock}
            isLoading={isCatalogLoading}
            loadError={catalogError}
            onRetryLoad={() => void loadOutletState(selectedOutletId, true)}
            commandOpen={commandOpen}
            onCommandOpenChange={(open) => {
              setCommandOpen(open);
              if (!open) {
                focusSearchInput();
              }
            }}
            canViewCatalog={canAccess(userRole, "items:view")}
          />

          <PosCartPanel
            lines={cartLines}
            moduleShift={tenant.moduleShift}
            hasOpenShift={currentShift !== null}
            moduleStock={tenant.moduleStock}
            onStepLine={handleStepLine}
            onSetLineQuantity={handleSetLineQuantity}
            onRemoveLine={handleRemoveLine}
            onClearCart={handleClearCart}
            onCheckout={handleOpenPayment}
            onOpenShift={() =>
              setShiftDialogState({ open: true, mode: "open" })
            }
            onFocusSearch={focusSearchInput}
            mobileSheetOpen={mobileCartOpen}
            onMobileSheetOpenChange={setMobileCartOpen}
          />
        </main>

        <PosPaymentDialog
          open={paymentOpen}
          onOpenChange={setPaymentOpen}
          outletId={selectedOutletId}
          idempotencyKey={checkoutIdempotencyKey ?? ""}
          cartLines={cartLines}
          totalAmount={cartTotals.total}
          paymentMethods={paymentMethods}
          onSaleCreated={handleSaleCreated}
        />

        <PosReceiptDialog
          open={receiptOpen}
          onOpenChange={(open) => {
            setReceiptOpen(open);
            if (!open) {
              focusSearchInput();
            }
          }}
          sale={lastSale}
          tenant={tenant}
          cashierName={userName}
          outletName={outlets.length > 1 ? activeOutlet?.name ?? null : null}
          onNewTransaction={handleNewTransaction}
        />

        <PosShiftDialog
          open={shiftDialogState.open}
          onOpenChange={(open) =>
            setShiftDialogState((prev) => ({ ...prev, open }))
          }
          mode={shiftDialogState.mode}
          outletId={selectedOutletId}
          outletName={activeOutlet?.name ?? "Outlet Utama"}
          currentShift={currentShift}
          onShiftOpened={(shift) => {
            setCurrentShift(shift);
            focusSearchInput();
          }}
          onShiftClosed={() => {
            setCurrentShift(null);
            clearCurrentOutletCart();
            setCheckoutIdempotencyKey(null);
          }}
        />

        <AlertDialog
          open={pendingOutletId !== null}
          onOpenChange={(open) => {
            if (!open) setPendingOutletId(null);
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Ganti outlet aktif?</AlertDialogTitle>
              <AlertDialogDescription>
                {pendingOutlet
                  ? `Keranjang saat ini akan dikosongkan sebelum pindah ke ${pendingOutlet.name}.`
                  : "Keranjang saat ini akan dikosongkan."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Batal</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => {
                  if (pendingOutletId) {
                    const targetId = pendingOutletId;
                    setPendingOutletId(null);
                    commitOutletSwitch(targetId);
                  }
                }}
              >
                Ganti outlet
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    </TooltipProvider>
  );
}