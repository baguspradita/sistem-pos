/**
 * @file Panel samping (Sheet) untuk mengelola data master Kategori dan Satuan katalog.
 *
 * File ini adalah **Client Component** (`"use client"`) karena berisi dua tab
 * formulir interaktif (tambah dan edit) yang langsung memanggil API:
 * - `POST /api/categories` dan `PATCH /api/categories/[id]`
 * - `POST /api/units` dan `PATCH /api/units/[id]`
 *
 * Setiap perubahan yang berhasil akan memperbarui state daftar di komponen induk
 * (`CatalogManagement`) agar dropdown form item langsung sinkron tanpa reload halaman.
 */
"use client";

import { AlertCircle, Loader2, Pencil, Plus, Save, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  createCategorySchema,
  createUnitSchema,
  MAX_CATEGORY_SORT_ORDER,
  updateCategorySchema,
  updateUnitSchema,
} from "@/lib/validators/catalog";
import {
  parseNonNegativeInteger,
  type ApiErrorPayload,
  type SerializedCategory,
  type SerializedUnit,
} from "./catalog-types";

/**
 * Props untuk panel samping {@link CatalogMetaSheet}.
 */
interface CatalogMetaSheetProps {
  /** Status buka/tutup panel samping. */
  open: boolean;
  /** Callback saat panel dibuka atau ditutup. */
  onOpenChange: (open: boolean) => void;
  /** Daftar kategori terbaru milik usaha. */
  categories: SerializedCategory[];
  /** Daftar satuan terbaru milik usaha. */
  units: SerializedUnit[];
  /** Callback untuk memperbarui daftar kategori di komponen induk. */
  onCategoriesChange: (categories: SerializedCategory[]) => void;
  /** Callback untuk memperbarui daftar satuan di komponen induk. */
  onUnitsChange: (units: SerializedUnit[]) => void;
  /**
   * Callback saat kategori/satuan yang sudah ada berhasil diedit.
   * Dipakai induk untuk memuat ulang tabel item agar label yang tampil ikut berubah.
   */
  onMetaUpdated: () => void;
}

/**
 * Mengurutkan daftar kategori berdasarkan `sortOrder` menaik, lalu nama (`id`).
 *
 * @param list - Daftar kategori asal (tidak dimutasi langsung).
 * @returns Array kategori baru yang sudah terurut rapi.
 */
function sortCategories(
  list: ReadonlyArray<SerializedCategory>,
): SerializedCategory[] {
  return [...list].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, "id"),
  );
}

/**
 * Mengurutkan daftar satuan berdasarkan abjad nama dalam locale Indonesia (`id`).
 *
 * @param list - Daftar satuan asal (tidak dimutasi langsung).
 * @returns Array satuan baru yang sudah terurut berdasarkan nama.
 */
function sortUnits(list: ReadonlyArray<SerializedUnit>): SerializedUnit[] {
  return [...list].sort((a, b) => a.name.localeCompare(b.name, "id"));
}

/**
 * Isi tab pengelolaan Kategori (formulir tambah/edit + daftar kategori).
 *
 * @param props - Daftar kategori dan callback sinkronisasi ke komponen induk.
 * @param props.categories - Kategori yang saat ini tersimpan.
 * @param props.onCategoriesChange - Setter daftar kategori terurut di induk.
 * @param props.onMetaUpdated - Callback refresh katalog saat kategori lama diubah.
 * @returns Antarmuka form dan daftar kategori.
 */
function CategoriesTabContent({
  categories,
  onCategoriesChange,
  onMetaUpdated,
}: {
  categories: SerializedCategory[];
  onCategoriesChange: (categories: SerializedCategory[]) => void;
  onMetaUpdated: () => void;
}) {
  const [editingCategory, setEditingCategory] =
    useState<SerializedCategory | null>(null);
  const [name, setName] = useState("");
  const [sortOrderInput, setSortOrderInput] = useState("0");
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  /** Mengembalikan form kategori ke mode tambah baru dan membersihkan pesan error. */
  function startCreate() {
    setEditingCategory(null);
    setName("");
    setSortOrderInput("0");
    setErrorMessage(null);
  }

  /**
   * Mengisi form dengan data kategori terpilih untuk masuk ke mode edit.
   *
   * @param category - Kategori yang ingin diperbarui.
   */
  function startEdit(category: SerializedCategory) {
    setEditingCategory(category);
    setName(category.name);
    setSortOrderInput(String(category.sortOrder));
    setErrorMessage(null);
  }

  /**
   * Memvalidasi form kategori dengan Zod lalu mengirim `POST` (baru) atau `PATCH` (edit).
   *
   * @param event - Event submit formulir HTML.
   */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);

    // Jika input urutan tidak valid (mis. kosong/desimal), kirim `Number.NaN`
    // agar validator Zod menolak dengan pesan yang jelas alih-alih diam-diam menjadi 0.
    const parsedSortOrder = parseNonNegativeInteger(sortOrderInput);
    const candidate = {
      name: name.trim(),
      sortOrder: parsedSortOrder === null ? Number.NaN : parsedSortOrder,
    };

    const validation = editingCategory
      ? updateCategorySchema.safeParse(candidate)
      : createCategorySchema.safeParse(candidate);

    if (!validation.success) {
      setErrorMessage(
        validation.error.issues[0]?.message ?? "Data kategori tidak valid.",
      );
      return;
    }

    setIsSaving(true);
    try {
      const endpoint = editingCategory
        ? `/api/categories/${editingCategory.id}`
        : "/api/categories";
      const method = editingCategory ? "PATCH" : "POST";

      const response = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validation.data),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        category?: SerializedCategory;
      } & ApiErrorPayload;

      if (!response.ok || !payload.category) {
        setErrorMessage(payload.error ?? "Gagal menyimpan kategori.");
        return;
      }

      const savedCategory = payload.category;
      const nextCategories = editingCategory
        ? categories.map((item) =>
            item.id === savedCategory.id ? savedCategory : item,
          )
        : [...categories, savedCategory];

      onCategoriesChange(sortCategories(nextCategories));
      // Hanya muat ulang tabel item saat mode edit, karena nama kategori pada item
      // lama bisa berubah (sedangkan kategori baru belum dipakai item mana pun).
      if (editingCategory) {
        onMetaUpdated();
      }

      toast.success(
        editingCategory
          ? `Kategori "${savedCategory.name}" berhasil diperbarui.`
          : `Kategori "${savedCategory.name}" berhasil ditambahkan.`,
      );
      startCreate();
    } catch {
      setErrorMessage("Tidak dapat terhubung ke server.");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <form
        onSubmit={handleSubmit}
        className="space-y-3 rounded-xl border border-border bg-muted/30 p-4"
        noValidate
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">
            {editingCategory
              ? `Edit Kategori: ${editingCategory.name}`
              : "Tambah Kategori Baru"}
          </h3>
          {editingCategory ? (
            <Button
              type="button"
              variant="ghost"
              size="default"
              onClick={startCreate}
            >
              <X className="h-4 w-4" />
              <span>Batal</span>
            </Button>
          ) : null}
        </div>

        {errorMessage ? (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>Validasi Kategori</AlertTitle>
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="meta-category-name">Nama Kategori</Label>
            <Input
              id="meta-category-name"
              type="text"
              maxLength={80}
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Contoh: Minuman"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="meta-category-sort">Urutan</Label>
            <Input
              id="meta-category-sort"
              type="number"
              inputMode="numeric"
              min={0}
              max={MAX_CATEGORY_SORT_ORDER}
              step={1}
              value={sortOrderInput}
              onChange={(event) => setSortOrderInput(event.target.value)}
            />
          </div>
        </div>

        <div className="flex justify-end">
          <Button type="submit" disabled={isSaving}>
            {isSaving ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Menyimpan...</span>
              </>
            ) : editingCategory ? (
              <>
                <Save className="h-4 w-4" />
                <span>Simpan Perubahan</span>
              </>
            ) : (
              <>
                <Plus className="h-4 w-4" />
                <span>Tambah Kategori</span>
              </>
            )}
          </Button>
        </div>
      </form>

      <div className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Daftar Kategori ({categories.length})
        </p>

        {categories.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-5 text-center text-sm text-muted-foreground">
            Belum ada kategori. Tambahkan kategori pertama di atas.
          </div>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {categories.map((category) => (
              <li
                key={category.id}
                className="flex items-center justify-between gap-3 px-3.5 py-2.5"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium text-foreground">
                    {category.name}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Urutan tampil: {category.sortOrder}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label={`Edit kategori ${category.name}`}
                  title="Edit Kategori"
                  onClick={() => startEdit(category)}
                >
                  <Pencil className="h-4 w-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * Isi tab pengelolaan Satuan (formulir tambah/edit + daftar satuan ukur).
 *
 * @param props - Daftar satuan dan callback sinkronisasi ke komponen induk.
 * @param props.units - Satuan yang saat ini tersimpan.
 * @param props.onUnitsChange - Setter daftar satuan terurut di induk.
 * @param props.onMetaUpdated - Callback refresh katalog saat satuan lama diubah.
 * @returns Antarmuka form dan daftar satuan.
 */
function UnitsTabContent({
  units,
  onUnitsChange,
  onMetaUpdated,
}: {
  units: SerializedUnit[];
  onUnitsChange: (units: SerializedUnit[]) => void;
  onMetaUpdated: () => void;
}) {
  const [editingUnit, setEditingUnit] = useState<SerializedUnit | null>(null);
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [allowDecimal, setAllowDecimal] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  /** Mengembalikan form satuan ke mode tambah baru dan membersihkan pesan error. */
  function startCreate() {
    setEditingUnit(null);
    setName("");
    setSymbol("");
    setAllowDecimal(false);
    setErrorMessage(null);
  }

  /**
   * Mengisi form dengan data satuan terpilih untuk masuk ke mode edit.
   *
   * @param unit - Satuan yang ingin diperbarui.
   */
  function startEdit(unit: SerializedUnit) {
    setEditingUnit(unit);
    setName(unit.name);
    setSymbol(unit.symbol);
    setAllowDecimal(unit.allowDecimal);
    setErrorMessage(null);
  }

  /**
   * Memvalidasi form satuan dengan Zod lalu mengirim `POST` (baru) atau `PATCH` (edit).
   *
   * @param event - Event submit formulir HTML.
   */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);

    const candidate = {
      name: name.trim(),
      symbol: symbol.trim(),
      allowDecimal,
    };

    const validation = editingUnit
      ? updateUnitSchema.safeParse(candidate)
      : createUnitSchema.safeParse(candidate);

    if (!validation.success) {
      setErrorMessage(
        validation.error.issues[0]?.message ?? "Data satuan tidak valid.",
      );
      return;
    }

    setIsSaving(true);
    try {
      const endpoint = editingUnit
        ? `/api/units/${editingUnit.id}`
        : "/api/units";
      const method = editingUnit ? "PATCH" : "POST";

      const response = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validation.data),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        unit?: SerializedUnit;
      } & ApiErrorPayload;

      if (!response.ok || !payload.unit) {
        setErrorMessage(payload.error ?? "Gagal menyimpan satuan.");
        return;
      }

      const savedUnit = payload.unit;
      const nextUnits = editingUnit
        ? units.map((item) => (item.id === savedUnit.id ? savedUnit : item))
        : [...units, savedUnit];

      onUnitsChange(sortUnits(nextUnits));
      // Muat ulang item hanya saat edit karena perubahan nama, simbol, atau opsi desimal
      // memengaruhi tampilan stok pada item yang sudah menggunakan satuan ini.
      if (editingUnit) {
        onMetaUpdated();
      }

      toast.success(
        editingUnit
          ? `Satuan "${savedUnit.name}" berhasil diperbarui.`
          : `Satuan "${savedUnit.name}" berhasil ditambahkan.`,
      );
      startCreate();
    } catch {
      setErrorMessage("Tidak dapat terhubung ke server.");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <form
        onSubmit={handleSubmit}
        className="space-y-3 rounded-xl border border-border bg-muted/30 p-4"
        noValidate
      >
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-foreground">
            {editingUnit
              ? `Edit Satuan: ${editingUnit.name}`
              : "Tambah Satuan Baru"}
          </h3>
          {editingUnit ? (
            <Button
              type="button"
              variant="ghost"
              size="default"
              onClick={startCreate}
            >
              <X className="h-4 w-4" />
              <span>Batal</span>
            </Button>
          ) : null}
        </div>

        {errorMessage ? (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertTitle>Validasi Satuan</AlertTitle>
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="meta-unit-name">Nama Satuan</Label>
            <Input
              id="meta-unit-name"
              type="text"
              maxLength={50}
              required
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Contoh: Kilogram"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="meta-unit-symbol">Simbol</Label>
            <Input
              id="meta-unit-symbol"
              type="text"
              maxLength={16}
              required
              value={symbol}
              onChange={(event) => setSymbol(event.target.value)}
              placeholder="Contoh: kg"
            />
          </div>
        </div>

        <div className="flex min-h-11 items-center justify-between gap-3 rounded-lg border border-border bg-card px-3.5 py-2.5">
          <div className="space-y-0.5">
            <Label htmlFor="meta-unit-allow-decimal" className="cursor-pointer">
              Izinkan Jumlah Desimal
            </Label>
            <p className="text-xs text-muted-foreground">
              Aktifkan untuk satuan timbangan seperti kg atau liter (mis. 0,5).
            </p>
          </div>
          <Switch
            id="meta-unit-allow-decimal"
            checked={allowDecimal}
            onCheckedChange={setAllowDecimal}
          />
        </div>

        <div className="flex justify-end">
          <Button type="submit" disabled={isSaving}>
            {isSaving ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Menyimpan...</span>
              </>
            ) : editingUnit ? (
              <>
                <Save className="h-4 w-4" />
                <span>Simpan Perubahan</span>
              </>
            ) : (
              <>
                <Plus className="h-4 w-4" />
                <span>Tambah Satuan</span>
              </>
            )}
          </Button>
        </div>
      </form>

      <div className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Daftar Satuan ({units.length})
        </p>

        {units.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-5 text-center text-sm text-muted-foreground">
            Belum ada satuan terdaftar.
          </div>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {units.map((unit) => (
              <li
                key={unit.id}
                className="flex items-center justify-between gap-3 px-3.5 py-2.5"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-foreground">
                      {unit.name}
                    </span>
                    <Badge variant="outline">{unit.symbol}</Badge>
                    <Badge variant={unit.allowDecimal ? "default" : "secondary"}>
                      {unit.allowDecimal ? "Desimal" : "Bilangan bulat"}
                    </Badge>
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label={`Edit satuan ${unit.name}`}
                  title="Edit Satuan"
                  onClick={() => startEdit(unit)}
                >
                  <Pencil className="h-4 w-4" />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/**
 * Panel samping (`Sheet`) berisi tab pengelolaan Kategori dan Satuan katalog.
 *
 * @param props - Kontrol buka/tutup sheet, data master saat ini, dan callback perubahan.
 * @param props.open - `true` jika panel samping sedang tampil.
 * @param props.onOpenChange - Callback buka/tutup panel.
 * @param props.categories - Daftar kategori saat ini.
 * @param props.units - Daftar satuan saat ini.
 * @param props.onCategoriesChange - Callback pembaruan daftar kategori.
 * @param props.onUnitsChange - Callback pembaruan daftar satuan.
 * @param props.onMetaUpdated - Callback refresh daftar item setelah edit kategori/satuan.
 * @returns Komponen `Sheet` dengan dua tab yang otomatis mereset state saat ditutup.
 */
export function CatalogMetaSheet({
  open,
  onOpenChange,
  categories,
  units,
  onCategoriesChange,
  onUnitsChange,
  onMetaUpdated,
}: CatalogMetaSheetProps) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full overflow-y-auto sm:max-w-lg data-[side=right]:sm:max-w-lg"
      >
        <SheetHeader>
          <SheetTitle>Kategori &amp; Satuan</SheetTitle>
          <SheetDescription>
            Kelola kategori produk dan satuan ukur untuk item katalog Anda.
          </SheetDescription>
        </SheetHeader>

        {/* Render isi tab hanya saat sheet terbuka agar draft form otomatis reset ketika ditutup. */}
        {open ? (
          <Tabs defaultValue="categories" className="px-4 pb-6">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="categories">
                Kategori ({categories.length})
              </TabsTrigger>
              <TabsTrigger value="units">Satuan ({units.length})</TabsTrigger>
            </TabsList>

            <TabsContent value="categories" className="pt-3">
              <CategoriesTabContent
                categories={categories}
                onCategoriesChange={onCategoriesChange}
                onMetaUpdated={onMetaUpdated}
              />
            </TabsContent>

            <TabsContent value="units" className="pt-3">
              <UnitsTabContent
                units={units}
                onUnitsChange={onUnitsChange}
                onMetaUpdated={onMetaUpdated}
              />
            </TabsContent>
          </Tabs>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}
