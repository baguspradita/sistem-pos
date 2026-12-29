/**
 * @file pos-workspace.tsx
 * Orkestrator utama (Client Component) layar kasir `/pos`.
 *
 * Tanggung jawab utama:
 * - Menyatukan seluruh sub-komponen POS (`PosTopBar`, `PosCatalogGrid`, `PosCartPanel`,
 *   `PosPaymentDialog`, `PosReceiptDialog`, dan `PosShiftDialog`).
 * - Menyimpan keranjang dan mode tampilan katalog secara persisten di `localStorage` via
 *   `useSyncExternalStore`, serta menyinkronkannya (rekonsiliasi) terhadap harga dan stok server terbaru.
 * - Mengelola pergantian cabang/outlet (dengan konfirmasi pengosongan keranjang dan pembatalan
 *   request lama melalui `AbortController`).
 * - Menangani pintasan keyboard global (`Ctrl+K`, `F2`, `/`, `F4`), pencocokan barcode/SKU (`Enter`),
 *   manipulasi kuantitas desimal/bulat, fitur "Urungkan" saat hapus cepat, dan kunci idempotensi
 *   checkout (UUIDv7) agar transaksi aman dari klik ganda maupun retry.
 */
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
import { APP_NAME } from "@/lib/constants/brand";
import {
  calculateSaleTotals,
  formatRupiah,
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
  readPosViewModeFromStorage,
  reconcilePosCartWithCatalog,
  serializeCartLinesForStorage,
  writePosCartToStorage,
  writePosViewModeToStorage,
  type PosCartLine,
  type PosCatalogItem,
  type PosCategoryOption,
  type PosOutletOption,
  type PosPaymentMethod,
  type PosTenantInfo,
  type PosViewMode,
  type SerializedCheckoutSale,
  type SerializedShift,
} from "./pos-types";

/** Bentuk item katalog yang diterima dari respons `GET /api/items`. */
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
  imageUrl?: string | null;
  price: number;
  trackStock: boolean;
  isFavorite: boolean;
}

/** Bentuk payload ringkasan stok outlet dari respons `GET /api/stock?outletId=...&includeLedger=false`. */
interface ApiStockOverviewPayload {
  /** Daftar saldo stok per item dalam format string desimal. */
  items?: Array<{
    itemId: string;
    quantity: string;
  }>;
}

/**
 * Properti komponen {@link PosWorkspace} yang dipasok dari Server Component `src/app/pos/page.tsx`.
 */
interface PosWorkspaceProps {
  /** Nama pengguna/kasir yang sedang masuk. */
  userName: string;
  /** Email pengguna/kasir. */
  userEmail: string;
  /** Peran RBAC pengguna untuk mengontrol akses menu dan tautan Katalog. */
  userRole: UserRole;
  /** Informasi toko dan konfigurasi modul aktif (`moduleStock`, `moduleShift`). */
  tenant: PosTenantInfo;
  /** Daftar outlet yang boleh dioperasikan pengguna. */
  outlets: PosOutletOption[];
  /** ID outlet awal yang dipilih di server. */
  initialOutletId: string;
  /** Daftar produk aktif awal beserta saldo stok outlet awal. */
  initialItems: PosCatalogItem[];
  /** Daftar kategori produk awal. */
  initialCategories: PosCategoryOption[];
  /** Daftar metode pembayaran aktif. */
  paymentMethods: PosPaymentMethod[];
  /** Data shift aktif awal di outlet tersebut, atau `null` jika belum dibuka. */
  initialShift: SerializedShift | null;
}

/**
 * Mengecek apakah target event keyboard adalah elemen input teks sehingga shortcut
 * satu karakter seperti `/` tidak membajak ketikan kasir.
 *
 * @param target Elemen DOM sumber event.
 * @returns `true` jika fokus sedang berada di input, textarea, select, atau elemen `contentEditable`.
 */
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

/**
 * Mengonversi saldo stok mentah string dari API menjadi bilangan bulat skala millis.
 *
 * @param trackStock Apakah stok item ini dilacak.
 * @param rawQuantity String stok dari API `/api/stock`.
 * @returns Stok dalam millis (`null` bila tidak dilacak, `0` bila belum ada catatan/gagal diparse).
 */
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

/**
 * Mendaftarkan listener event `storage` agar perubahan `localStorage` dari tab browser lain
 * ikut memicu pembaruan snapshot di `useSyncExternalStore`.
 *
 * @param callback Fungsi pemicu re-render dari React.
 * @returns Fungsi cleanup untuk melepas listener `storage`.
 */
function subscribeStorageEvents(callback: () => void): () => void {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

/**
 * Membaca nilai satu kunci dari `localStorage` secara aman (tahan error mode privat).
 *
 * @param key Kunci `localStorage` yang dibaca.
 * @returns Isi string tersimpan, atau `null` bila kosong/tidak dapat diakses.
 */
function getStorageItemSnapshot(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Snapshot SSR kosong untuk data keranjang `localStorage` agar bebas hydration mismatch. */
function getStorageServerSnapshot(): null {
  return null;
}

/** Snapshot SSR default mode tampilan katalog (`"compact"`). */
function getViewModeServerSnapshot(): PosViewMode {
  return "compact";
}

/**
 * Menghitung total tagihan keranjang sementara di sisi klien dengan helper uang presisi.
 * Server tetap menghitung ulang total resmi saat checkout disimpan.
 *
 * @param lines Daftar baris keranjang saat ini.
 * @returns Total nominal dalam Rupiah bulat.
 */
function getCartTotalAmount(lines: PosCartLine[]): number {
  if (lines.length === 0) {
    return 0;
  }
  return calculateSaleTotals(
    lines.map((line) => ({
      unitPrice: line.unitPrice,
      quantity: line.quantity,
    })),
  ).total;
}

/**
 * Komponen utama ruang kerja kasir POS yang mengelola seluruh state transaksi di sisi klien.
 *
 * @param props Data awal outlet, katalog, kategori, metode bayar, dan shift dari server.
 * @returns Seluruh antarmuka layar kasir `/pos`.
 */
export function PosWorkspace({
  userName,
  userEmail,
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
  // `cartOverride` menyimpan state keranjang hasil interaksi sesi ini per outlet;
  // bila belum ada override, UI membaca snapshot `localStorage` yang sudah direkonsiliasi.
  const [cartOverride, setCartOverride] = useState<{
    outletId: string;
    lines: PosCartLine[];
  } | null>(null);
  const [viewModeOverride, setViewModeOverride] = useState<{
    tenantId: string;
    mode: PosViewMode;
  } | null>(null);
  // Kunci idempotensi UUIDv7 dibuat satu kali per sesi keranjang/checkout dan di-reset
  // setiap kali keranjang berubah atau transaksi berhasil agar retry tetap aman.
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
  const [cartAnnouncement, setCartAnnouncement] = useState("");

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const outletReloadControllerRef = useRef<AbortController | null>(null);
  const hasNotifiedSessionExpiredRef = useRef(false);

  const cartStorageKey = getPosCartStorageKey(tenant.id, selectedOutletId);
  const rawStoredCart = useSyncExternalStore(
    subscribeStorageEvents,
    () => getStorageItemSnapshot(cartStorageKey),
    getStorageServerSnapshot,
  );
  const storedViewMode = useSyncExternalStore(
    subscribeStorageEvents,
    () => readPosViewModeFromStorage(tenant.id),
    getViewModeServerSnapshot,
  );
  const viewMode: PosViewMode =
    viewModeOverride && viewModeOverride.tenantId === tenant.id
      ? viewModeOverride.mode
      : storedViewMode;

  const handleViewModeChange = useCallback(
    (nextMode: PosViewMode) => {
      setViewModeOverride({ tenantId: tenant.id, mode: nextMode });
      writePosViewModeToStorage(tenant.id, nextMode);
    },
    [tenant.id],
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

  // Ref digunakan di callback asinkron (mis. toast "Urungkan") agar selalu membaca nilai terbaru
  // tanpa terjebak closure basi (stale closure).
  const cartLinesRef = useRef<PosCartLine[]>(cartLines);
  const selectedOutletIdRef = useRef<string>(selectedOutletId);

  useEffect(() => {
    cartLinesRef.current = cartLines;
  }, [cartLines]);

  useEffect(() => {
    selectedOutletIdRef.current = selectedOutletId;
  }, [selectedOutletId]);

  const announceCartChange = useCallback(
    (actionMessage: string, nextLines: PosCartLine[]) => {
      if (nextLines.length === 0) {
        setCartAnnouncement(`${actionMessage}. Keranjang kosong`);
        return;
      }
      const nextTotal = getCartTotalAmount(nextLines);
      setCartAnnouncement(`${actionMessage}. Total ${formatRupiah(nextTotal)}`);
    },
    [],
  );

  const commitCartLines = useCallback(
    (nextLines: PosCartLine[]) => {
      cartLinesRef.current = nextLines;
      setCartOverride({ outletId: selectedOutletId, lines: nextLines });
      writePosCartToStorage(tenant.id, selectedOutletId, nextLines);
    },
    [selectedOutletId, tenant.id],
  );

  const clearCurrentOutletCart = useCallback(() => {
    cartLinesRef.current = [];
    setCartOverride({ outletId: selectedOutletId, lines: [] });
    clearPosCartStorage(tenant.id, selectedOutletId);
  }, [selectedOutletId, tenant.id]);

  const handleSessionExpired = useCallback(() => {
    if (hasNotifiedSessionExpiredRef.current) {
      return;
    }
    hasNotifiedSessionExpiredRef.current = true;
    toast.error(
      "Sesi berakhir. Keranjang tersimpan aman di perangkat ini, masuk kembali untuk melanjutkan.",
      {
        id: "pos-session-expired",
        duration: Infinity,
        onDismiss: () => {
          hasNotifiedSessionExpiredRef.current = false;
        },
        action: {
          label: "Masuk Kembali",
          onClick: () => {
            router.push("/login");
          },
        },
      },
    );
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

  // Sinkronkan kembali `localStorage` bila data tersimpan sebelumnya tidak rapi atau
  // berubah setelah direkonsiliasi terhadap katalog/stok terbaru.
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

  /**
   * Memuat ulang katalog produk, saldo stok outlet, dan status shift secara paralel.
   * Membatalkan request sebelumnya dengan `AbortController` agar respons outlet lama tidak
   * menimpa state outlet yang baru dipilih kasir (mencegah race condition).
   */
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
          fetch(`/api/stock?outletId=${encodedOutlet}&includeLedger=false`, {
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
          } else {
            toast.warning(
              "Stok terbaru gagal disinkronkan. Muat ulang halaman jika saldo stok tampak belum berubah.",
            );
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

        // Gunakan `Map` agar pencocokan stok ke setiap produk katalog berjalan O(1).
        const stockMap = new Map<string, string>();
        for (const stockItem of stockData.items ?? []) {
          stockMap.set(stockItem.itemId, stockItem.quantity);
        }

        const nextCatalogItems: PosCatalogItem[] = (itemsData.items ?? []).map(
          (item) => ({
            ...item,
            imageUrl: item.imageUrl ?? null,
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
          // Saat berpindah outlet, pulihkan keranjang tersimpan milik outlet tujuan lalu rekonsiliasi.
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
          // Saat sinkronisasi latar belakang (mis. setelah checkout), perbarui stok/harga keranjang aktif.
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
        } else {
          toast.warning(
            "Stok terbaru gagal disinkronkan. Muat ulang halaman jika saldo stok tampak belum berubah.",
          );
        }
      } finally {
        if (!controller.signal.aborted && showLoadingSkeleton) {
          setIsCatalogLoading(false);
        }
      }
    },
    [handleSessionExpired, tenant.id, tenant.moduleStock],
  );

  /**
   * Menjalankan perpindahan outlet secara penuh: membersihkan keranjang outlet asal,
   * menutup modal aktif, mereset kunci idempotensi, lalu memuat katalog/stok/shift outlet tujuan.
   */
  const commitOutletSwitch = useCallback(
    (nextOutletId: string) => {
      clearPosCartStorage(tenant.id, selectedOutletId);
      selectedOutletIdRef.current = nextOutletId;
      cartLinesRef.current = [];
      setSelectedOutletId(nextOutletId);
      setCartOverride({ outletId: nextOutletId, lines: [] });
      setCheckoutIdempotencyKey(null);
      setMobileCartOpen(false);
      setPaymentOpen(false);
      setCartAnnouncement("");
      void loadOutletState(nextOutletId, true);
      focusSearchInput();
    },
    [focusSearchInput, loadOutletState, selectedOutletId, tenant.id],
  );

  /**
   * Menangani permintaan ganti outlet; bila keranjang masih berisi item, tampilkan dialog
   * konfirmasi terlebih dahulu agar transaksi sementara tidak hilang tanpa sengaja.
   */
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

  /**
   * Menambahkan item ke keranjang (atau menaikkan jumlah +1 unit bila sudah ada).
   * Memeriksa status buka shift, batas maksimal baris (`MAX_SALE_LINES`), dan sisa stok outlet;
   * untuk barang desimal yang stoknya < 1 unit, otomatis memasukkan sisa stok yang tersedia.
   */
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
        toast.error(`Maksimal ${MAX_SALE_LINES} baris item dalam satu transaksi`);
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

        const nextLines = [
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
        ];
        commitCartLines(nextLines);
        setCheckoutIdempotencyKey(null);
        announceCartChange(`${item.name} ditambahkan ke keranjang`, nextLines);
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

      const nextLines = cartLines.map((line) =>
        line.itemId === item.id
          ? { ...line, quantity: millisToQuantityDecimal(nextMillis) }
          : line,
      );
      commitCartLines(nextLines);
      setCheckoutIdempotencyKey(null);
      announceCartChange(`${item.name} ditambahkan ke keranjang`, nextLines);
    },
    [
      announceCartChange,
      cartLines,
      commitCartLines,
      currentShift,
      tenant.moduleShift,
      tenant.moduleStock,
    ],
  );

  /**
   * Mengubah jumlah baris sebesar `deltaWhole` unit penuh (mis. `+1` atau `-1`) sambil menjaga batas stok.
   */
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

  /**
   * Menetapkan kuantitas baris secara langsung (termasuk pecahan/desimal) yang sudah divalidasi input.
   */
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
      const removed = cartLines.find((line) => line.itemId === itemId);
      const nextLines = cartLines.filter((line) => line.itemId !== itemId);
      commitCartLines(nextLines);
      setCheckoutIdempotencyKey(null);
      if (removed) {
        announceCartChange(`${removed.name} dihapus dari keranjang`, nextLines);
      }
    },
    [announceCartChange, cartLines, commitCartLines],
  );

  /**
   * Menghapus item secara langsung tanpa dialog konfirmasi dan menampilkan toast "Urungkan"
   * yang mampu memulihkan baris ke indeks semula selama kasir belum berpindah outlet.
   */
  const handleQuickRemoveLine = useCallback(
    (removedLine: PosCartLine) => {
      const originalIndex = cartLines.findIndex(
        (line) => line.itemId === removedLine.itemId,
      );
      const nextLines = cartLines.filter(
        (line) => line.itemId !== removedLine.itemId,
      );
      if (nextLines.length === cartLines.length) {
        return;
      }

      commitCartLines(nextLines);
      setCheckoutIdempotencyKey(null);
      announceCartChange(
        `${removedLine.name} dihapus dari keranjang`,
        nextLines,
      );

      const removalOutletId = selectedOutletId;
      const insertIndex = originalIndex >= 0 ? originalIndex : nextLines.length;
      toast(`${removedLine.name} dihapus`, {
        action: {
          label: "Urungkan",
          onClick: () => {
            if (selectedOutletIdRef.current !== removalOutletId) {
              toast.error("Outlet telah berubah, item tidak dapat dipulihkan");
              return;
            }
            const currentLines = cartLinesRef.current;
            if (
              currentLines.some((line) => line.itemId === removedLine.itemId)
            ) {
              toast.info(`${removedLine.name} sudah ada di keranjang`);
              return;
            }
            if (currentLines.length >= MAX_SALE_LINES) {
              toast.error(`Maksimal ${MAX_SALE_LINES} baris item dalam satu transaksi`);
              return;
            }
            const restored = [...currentLines];
            restored.splice(
              Math.min(insertIndex, restored.length),
              0,
              removedLine,
            );
            commitCartLines(restored);
            setCheckoutIdempotencyKey(null);
            announceCartChange(
              `${removedLine.name} dipulihkan ke keranjang`,
              restored,
            );
          },
        },
      });
    },
    [announceCartChange, cartLines, commitCartLines, selectedOutletId],
  );

  const handleClearCart = useCallback(() => {
    clearCurrentOutletCart();
    setCheckoutIdempotencyKey(null);
    setCartAnnouncement("Keranjang dikosongkan");
  }, [clearCurrentOutletCart]);

  /**
   * Menangani tombol `Enter` di kolom pencarian/barcode:
   * memprioritaskan kecocokan persis barcode lalu SKU untuk langsung menambah item ke keranjang,
   * atau menampilkan pesan error jika tidak ada produk yang cocok sama sekali.
   */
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

  /**
   * Membuka modal pembayaran setelah memastikan keranjang tidak kosong dan shift sudah dibuka.
   * Membuat `checkoutIdempotencyKey` (UUIDv7) bila belum tersedia agar pengiriman aman dari duplikasi.
   */
  const handleOpenPayment = useCallback(() => {
    if (cartLines.length === 0) {
      return;
    }
    if (tenant.moduleShift && !currentShift) {
      setMobileCartOpen(false);
      toast.info("Buka kasir dulu sebelum menyelesaikan pembayaran");
      setShiftDialogState({ open: true, mode: "open" });
      return;
    }
    if (!checkoutIdempotencyKey) {
      setCheckoutIdempotencyKey(uuidv7());
    }
    setMobileCartOpen(false);
    setPaymentOpen(true);
  }, [
    cartLines.length,
    checkoutIdempotencyKey,
    currentShift,
    tenant.moduleShift,
  ]);

  /**
   * Menindaklanjuti transaksi sukses: kosongkan keranjang, reset kunci idempotensi,
   * buka pratinjau struk, dan segarkan saldo stok serta shift di latar belakang.
   */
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

  /**
   * Pintasan keyboard global layar kasir:
   * - `Ctrl+K` / `Cmd+K`: buka/tutup dialog pencarian cepat (selama modal transaksi tidak terbuka).
   * - `F2` atau `/` (di luar kolom input): fokus ke kolom pencarian/scanner barcode.
   * - `F4`: buka modal pembayaran (checkout).
   */
  useEffect(() => {
    function onGlobalKeyDown(event: globalThis.KeyboardEvent) {
      const modalActive =
        mobileCartOpen ||
        paymentOpen ||
        receiptOpen ||
        shiftDialogState.open ||
        commandOpen ||
        pendingOutletId !== null;

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        if (
          !mobileCartOpen &&
          !paymentOpen &&
          !receiptOpen &&
          !shiftDialogState.open
        ) {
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
    mobileCartOpen,
    paymentOpen,
    pendingOutletId,
    receiptOpen,
    shiftDialogState.open,
  ]);

  const cartTotalAmount = getCartTotalAmount(cartLines);

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-dvh flex-col overflow-hidden bg-background">
        <h1 className="sr-only">Layar Kasir {APP_NAME}</h1>
        <div
          role="status"
          aria-live="polite"
          aria-atomic="true"
          className="sr-only"
        >
          {cartAnnouncement}
        </div>
        <PosTopBar
          timezone={tenant.timezone}
          userName={userName}
          userEmail={userEmail}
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
            viewMode={viewMode}
            onViewModeChange={handleViewModeChange}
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
            onQuickRemoveLine={handleQuickRemoveLine}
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
          totalAmount={cartTotalAmount}
          paymentMethods={paymentMethods}
          qrisImageUrl={tenant.qrisImageUrl}
          qrisPayload={tenant.qrisPayload ?? null}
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
          outletName={outlets.length > 1 ? activeOutlet?.name ?? null : null}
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