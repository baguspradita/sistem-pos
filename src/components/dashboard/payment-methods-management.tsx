/**
 * @file Komponen manajemen Metode Pembayaran (tunai dan non-tunai) pada dashboard.
 *
 * File ini adalah **Client Component** (`"use client"`) karena menangani modal
 * tambah/edit metode pembayaran, toggle switch langsung di tabel (wajib nomor referensi
 * dan status aktif), serta pemuatan ulang daftar dari API.
 *
 * Endpoint API yang digunakan:
 * - `GET /api/payment-methods?includeInactive=true`: memuat seluruh metode (termasuk nonaktif).
 * - `POST /api/payment-methods`: menambahkan metode pembayaran baru.
 * - `PATCH /api/payment-methods/[id]`: memperbarui detail atau toggle inline metode.
 *
 * Konvensi umpan balik pengguna:
 * - Error di dalam modal form atau error saat memuat tabel memakai `<Alert variant="destructive">`
 *   agar tetap terlihat sampai pengguna memperbaikinya atau menekan "Coba lagi".
 * - Toggle switch inline dan notifikasi sukses memakai `toast` agar tidak menggeser layout tabel.
 */
"use client";

import {
  AlertCircle,
  Ban,
  Banknote,
  CheckCircle2,
  CreditCard,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { PaymentMethodType } from "@/db/schema.mysql";
import {
  createPaymentMethodSchema,
  MAX_PAYMENT_METHOD_SORT_ORDER,
  updatePaymentMethodSchema,
} from "@/lib/validators/payment-method";
import { parseNonNegativeInteger, type ApiErrorPayload } from "./catalog-types";

/**
 * Bentuk data metode pembayaran yang telah diserialisasi dari database.
 */
export interface SerializedPaymentMethod {
  /** ID unik metode pembayaran. */
  id: string;
  /** ID usaha (tenant) pemilik metode ini. */
  tenantId: string;
  /** Nama tampilan metode di layar kasir (mis. Tunai, QRIS, Transfer BCA). */
  name: string;
  /** Tipe pembayaran (`cash` atau `non_cash`). Tidak dapat diubah setelah dibuat. */
  type: PaymentMethodType;
  /** Status aktif metode di layar kasir. Minimal satu metode harus tetap aktif. */
  isActive: boolean;
  /** Jika `true`, kasir wajib mengisi nomor referensi saat checkout non-tunai. */
  requiresReference: boolean;
  /** Angka urutan tampil di kasir (semakin kecil tampil semakin awal). */
  sortOrder: number;
  /** Waktu pembuatan record dalam format string ISO. */
  createdAt: string;
}

/**
 * Props opsional untuk `PaymentMethodsManagement`.
 * Jika `initialPaymentMethods` dikirim dari Server Component, daftar langsung dirender
 * tanpa loading awal. Jika tidak diisi, komponen otomatis mengambil data lewat `useEffect`.
 */
export interface PaymentMethodsManagementProps {
  /** Daftar awal metode pembayaran dari server (opsional). */
  initialPaymentMethods?: SerializedPaymentMethod[];
}

// Placeholder tetap untuk baris skeleton saat daftar sedang dimuat.
const SKELETON_ROWS = [0, 1, 2] as const;

/**
 * Mengurutkan metode pembayaran berdasarkan `sortOrder` menaik, lalu nama secara alfabet
 * Indonesia jika dua metode memiliki urutan yang sama.
 *
 * @param list Daftar metode pembayaran yang akan diurutkan (tidak dimutasi).
 * @returns Salinan array baru yang sudah terurut.
 */
export function sortPaymentMethods(
  list: ReadonlyArray<SerializedPaymentMethod>,
): SerializedPaymentMethod[] {
  return [...list].sort(
    (left, right) =>
      left.sortOrder - right.sortOrder ||
      left.name.localeCompare(right.name, "id"),
  );
}

/**
 * Mengubah daftar error validasi Zod menjadi objek error per nama field (`Record<string, string[]>`).
 *
 * @param issues Daftar isu validasi dari `safeParse`.
 * @returns Dictionary berisi array pesan error untuk setiap field (atau `_form` jika tanpa path).
 */
function mapZodIssues(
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

/**
 * Mengambil pesan error yang paling informatif dari payload error API.
 * Jika `error` umum dan `details` memiliki rincian field yang berbeda, keduanya digabungkan.
 *
 * @param payload Respons error JSON dari server.
 * @param fallback Pesan cadangan jika payload tidak membawa teks error.
 * @returns Pesan error siap tampil dalam bahasa Indonesia.
 */
function extractErrorMessage(payload: ApiErrorPayload, fallback: string): string {
  const firstDetail = payload.details
    ? Object.values(payload.details).flat()[0]
    : undefined;
  if (payload.error && firstDetail && !payload.error.includes(firstDetail)) {
    return `${payload.error} (${firstDetail})`;
  }
  return payload.error ?? firstDetail ?? fallback;
}

/**
 * Props untuk wrapper modal `PaymentMethodFormDialog`.
 */
interface PaymentMethodFormDialogProps {
  /** Status buka/tutup modal dialog. */
  open: boolean;
  /** Data metode yang diedit, atau `null` untuk mode tambah baru. */
  editingMethod: SerializedPaymentMethod | null;
  /** Callback perubahan status buka/tutup modal. */
  onOpenChange: (open: boolean) => void;
  /** Callback setelah metode berhasil disimpan di server. */
  onSaved: (method: SerializedPaymentMethod, isNew: boolean) => void;
}

/**
 * Isi form tambah dan edit metode pembayaran.
 * Dipisah dari wrapper `Dialog` agar seluruh state di-reset otomatis melalui prop `key`
 * setiap kali pengguna berpindah antara mode tambah dan edit metode lain.
 *
 * @param props Data metode (bila edit), callback tutup dialog, dan callback setelah simpan.
 * @returns Elemen `<form>` metode pembayaran.
 */
function PaymentMethodFormBody({
  editingMethod,
  onClose,
  onSaved,
}: {
  editingMethod: SerializedPaymentMethod | null;
  onClose: () => void;
  onSaved: (method: SerializedPaymentMethod, isNew: boolean) => void;
}) {
  const isEditing = editingMethod !== null;

  const [name, setName] = useState(editingMethod?.name ?? "");
  const [type, setType] = useState<PaymentMethodType>(
    editingMethod?.type ?? "non_cash",
  );
  const [requiresReference, setRequiresReference] = useState(
    editingMethod?.requiresReference ?? false,
  );
  const [isActive, setIsActive] = useState(editingMethod?.isActive ?? true);
  const [sortOrderInput, setSortOrderInput] = useState(
    String(editingMethod?.sortOrder ?? 0),
  );

  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});

  /**
   * Memvalidasi form memakai Zod lalu mengirim `POST` (tambah) atau `PATCH` (edit) ke API.
   *
   * @param event Event submit form HTML.
   */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSaving) {
      return;
    }

    setFormError(null);
    setFieldErrors({});

    // Nilai kosong atau non-numerik diubah menjadi `NaN` agar Zod memunculkan pesan validasi yang tepat.
    const parsedSortOrder = parseNonNegativeInteger(sortOrderInput);
    const candidateSortOrder =
      parsedSortOrder === null ? Number.NaN : parsedSortOrder;

    // Saat edit, field `type` sengaja tidak dikirim karena tipe pembayaran bersifat tetap,
    // sedangkan `isActive` hanya tersedia pada mode edit.
    const validation = isEditing
      ? updatePaymentMethodSchema.safeParse({
          name,
          requiresReference,
          isActive,
          sortOrder: candidateSortOrder,
        })
      : createPaymentMethodSchema.safeParse({
          name,
          type,
          requiresReference,
          sortOrder: candidateSortOrder,
        });

    if (!validation.success) {
      setFieldErrors(mapZodIssues(validation.error.issues));
      setFormError(
        validation.error.issues[0]?.message ??
          "Periksa kembali isian metode pembayaran.",
      );
      return;
    }

    setIsSaving(true);
    try {
      const endpoint = isEditing
        ? `/api/payment-methods/${editingMethod.id}`
        : "/api/payment-methods";
      const method = isEditing ? "PATCH" : "POST";

      const response = await fetch(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validation.data),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        paymentMethod?: SerializedPaymentMethod;
      } & ApiErrorPayload;

      if (!response.ok || !payload.paymentMethod) {
        setFormError(
          extractErrorMessage(payload, "Gagal menyimpan metode pembayaran."),
        );
        if (payload.details) {
          setFieldErrors(payload.details);
        }
        return;
      }

      onSaved(payload.paymentMethod, !isEditing);
      toast.success(
        isEditing
          ? `Metode "${payload.paymentMethod.name}" diperbarui.`
          : `Metode "${payload.paymentMethod.name}" ditambahkan.`,
      );
      onClose();
    } catch {
      setFormError("Tidak dapat terhubung ke server.");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {/* Error validasi form ditampilkan inline di dalam modal agar langsung terbaca */}
      {formError ? (
        <Alert variant="destructive">
          <AlertCircle className="size-4" />
          <AlertTitle>Validasi metode pembayaran</AlertTitle>
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-1.5">
        <Label htmlFor="pm-name">Nama metode</Label>
        <Input
          id="pm-name"
          type="text"
          maxLength={60}
          required
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Contoh: QRIS Dinamis, Transfer BCA, GoPay"
          aria-invalid={Boolean(fieldErrors.name?.[0])}
          className="min-h-11"
        />
        {fieldErrors.name?.[0] ? (
          <p className="text-xs text-destructive">{fieldErrors.name[0]}</p>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="pm-type">Tipe pembayaran</Label>
          {/* Tipe dikunci saat edit karena mengubah tunai/non-tunai memengaruhi histori dan aturan kas */}
          {isEditing ? (
            <div className="flex min-h-11 items-center rounded-lg border border-input bg-muted/50 px-3 text-sm font-medium text-foreground">
              {type === "cash" ? "Tunai" : "Non-Tunai"}
            </div>
          ) : (
            <Select
              value={type}
              onValueChange={(value) => setType(value as PaymentMethodType)}
            >
              <SelectTrigger id="pm-type" className="w-full">
                <SelectValue placeholder="Pilih tipe" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="non_cash">Non-Tunai</SelectItem>
                <SelectItem value="cash">Tunai</SelectItem>
              </SelectContent>
            </Select>
          )}
          {fieldErrors.type?.[0] ? (
            <p className="text-xs text-destructive">{fieldErrors.type[0]}</p>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="pm-sort-order">Urutan tampil</Label>
          <Input
            id="pm-sort-order"
            type="text"
            inputMode="numeric"
            value={sortOrderInput}
            // Buang semua karakter selain digit agar input urutan tetap berupa bilangan bulat non-negatif.
            onChange={(event) =>
              setSortOrderInput(event.target.value.replace(/[^\d]/g, ""))
            }
            placeholder="0"
            aria-invalid={Boolean(fieldErrors.sortOrder?.[0])}
            className="min-h-11 tabular-nums"
          />
          <p className="text-xs text-muted-foreground">
            Angka 0 sampai {MAX_PAYMENT_METHOD_SORT_ORDER.toLocaleString("id-ID")}.
          </p>
          {fieldErrors.sortOrder?.[0] ? (
            <p className="text-xs text-destructive">
              {fieldErrors.sortOrder[0]}
            </p>
          ) : null}
        </div>
      </div>

      <div className="flex min-h-14 items-center justify-between gap-4 rounded-xl border border-border bg-muted/30 px-4 py-3">
        <div className="min-w-0">
          <Label
            htmlFor="pm-requires-reference"
            className="cursor-pointer font-semibold"
          >
            Wajib nomor referensi
          </Label>
          <p className="text-xs text-muted-foreground">
            Minta kasir mengisi minimal 4 karakter nomor referensi pada pembayaran
            non-tunai.
          </p>
        </div>
        <Switch
          id="pm-requires-reference"
          checked={requiresReference}
          onCheckedChange={setRequiresReference}
          disabled={isSaving}
        />
      </div>

      {isEditing ? (
        <div className="space-y-1.5">
          <div className="flex min-h-14 items-center justify-between gap-4 rounded-xl border border-border bg-muted/30 px-4 py-3">
            <div className="min-w-0">
              <Label
                htmlFor="pm-is-active"
                className="cursor-pointer font-semibold"
              >
                Status aktif di kasir
              </Label>
              <p className="text-xs text-muted-foreground">
                Minimal satu metode pembayaran aktif harus tetap tersedia.
              </p>
            </div>
            <Switch
              id="pm-is-active"
              checked={isActive}
              onCheckedChange={setIsActive}
              disabled={isSaving}
            />
          </div>
          {fieldErrors.isActive?.[0] ? (
            <p className="text-xs text-destructive">{fieldErrors.isActive[0]}</p>
          ) : null}
        </div>
      ) : null}

      <DialogFooter className="pt-2">
        <Button
          type="button"
          variant="outline"
          onClick={onClose}
          disabled={isSaving}
          className="min-h-11"
        >
          Batal
        </Button>
        <Button type="submit" disabled={isSaving} className="min-h-11">
          {isSaving ? (
            <>
              <Loader2 className="size-4 animate-spin" />
              <span>Menyimpan...</span>
            </>
          ) : isEditing ? (
            "Simpan perubahan"
          ) : (
            "Simpan metode"
          )}
        </Button>
      </DialogFooter>
    </form>
  );
}

/**
 * Wrapper modal dialog tambah dan edit metode pembayaran.
 *
 * @param props Status buka dialog, metode yang diedit, dan callback simpan/tutup.
 * @returns Elemen `Dialog` yang me-mount form baru lewat `key` setiap dibuka.
 */
function PaymentMethodFormDialog({
  open,
  editingMethod,
  onOpenChange,
  onSaved,
}: PaymentMethodFormDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {editingMethod
              ? `Ubah Metode: ${editingMethod.name}`
              : "Tambah Metode Pembayaran"}
          </DialogTitle>
          <DialogDescription>
            {editingMethod
              ? "Perbarui nama, urutan tampil, aturan nomor referensi, atau status aktif metode pembayaran."
              : "Tambahkan opsi pembayaran tunai atau non-tunai untuk layar kasir."}
          </DialogDescription>
        </DialogHeader>

        {/* `key` memaksa React membuat ulang state form saat berpindah antara mode tambah dan edit */}
        {open ? (
          <PaymentMethodFormBody
            key={editingMethod?.id ?? "create"}
            editingMethod={editingMethod}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Menampilkan tabel daftar metode pembayaran usaha beserta aksi toggle inline
 * (wajib referensi dan status aktif) serta tombol tambah/ubah melalui dialog.
 *
 * @param props Daftar awal metode pembayaran dari Server Component (opsional).
 * @returns Seksi halaman manajemen metode pembayaran.
 */
export function PaymentMethodsManagement({
  initialPaymentMethods,
}: PaymentMethodsManagementProps) {
  const router = useRouter();
  const [methods, setMethods] = useState<SerializedPaymentMethod[]>(() =>
    initialPaymentMethods ? sortPaymentMethods(initialPaymentMethods) : [],
  );
  // Loading awal hanya aktif jika server belum mengirim `initialPaymentMethods`.
  const [isLoading, setIsLoading] = useState(
    initialPaymentMethods === undefined,
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  // Menyimpan ID baris yang sedang diproses toggle inline untuk mengunci switch sementara.
  const [updatingId, setUpdatingId] = useState<string | null>(null);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingMethod, setEditingMethod] =
    useState<SerializedPaymentMethod | null>(null);

  /**
   * Memuat ulang seluruh metode pembayaran (termasuk yang nonaktif) dari API.
   *
   * @param signal Opsional `AbortSignal` untuk membatalkan request saat komponen di-unmount.
   */
  const fetchPaymentMethods = useCallback(async (signal?: AbortSignal) => {
    setIsLoading(true);
    setLoadError(null);

    try {
      const response = await fetch(
        "/api/payment-methods?includeInactive=true",
        { signal },
      );
      const payload = (await response.json().catch(() => ({}))) as {
        paymentMethods?: SerializedPaymentMethod[];
      } & ApiErrorPayload;

      if (!response.ok || !payload.paymentMethods) {
        setLoadError(payload.error ?? "Gagal memuat daftar metode pembayaran.");
        return;
      }

      setMethods(sortPaymentMethods(payload.paymentMethods));
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      setLoadError("Tidak dapat terhubung ke server.");
    } finally {
      if (!signal?.aborted) {
        setIsLoading(false);
      }
    }
  }, []);

  // Ambil data awal di browser hanya ketika `initialPaymentMethods` tidak dikirim oleh server.
  // `AbortController` mencegah pembaruan state setelah komponen ditutup.
  useEffect(() => {
    if (initialPaymentMethods !== undefined) {
      return;
    }

    const controller = new AbortController();
    async function loadInitial() {
      try {
        const response = await fetch(
          "/api/payment-methods?includeInactive=true",
          { signal: controller.signal },
        );
        const payload = (await response.json().catch(() => ({}))) as {
          paymentMethods?: SerializedPaymentMethod[];
        } & ApiErrorPayload;

        if (!response.ok || !payload.paymentMethods) {
          setLoadError(payload.error ?? "Gagal memuat daftar metode pembayaran.");
          return;
        }

        setMethods(sortPaymentMethods(payload.paymentMethods));
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setLoadError("Tidak dapat terhubung ke server.");
      } finally {
        if (!controller.signal.aborted) {
          setIsLoading(false);
        }
      }
    }

    void loadInitial();
    return () => controller.abort();
  }, [initialPaymentMethods]);

  /**
   * Memperbarui flag `requiresReference` atau `isActive` langsung dari switch tabel.
   * Mengunci seluruh switch sementara (`updatingId`) agar tidak terjadi dua PATCH bertabrakan
   * (misalnya dua metode terakhir sama-sama dinonaktifkan secara bersamaan).
   *
   * @param target Baris metode pembayaran yang diubah.
   * @param patch Nilai boolean yang diperbarui.
   * @param successMessage Teks toast ketika server mengonfirmasi perubahan.
   */
  async function handleInlinePatch(
    target: SerializedPaymentMethod,
    patch: { requiresReference?: boolean; isActive?: boolean },
    successMessage: string,
  ) {
    if (updatingId) {
      return;
    }

    setUpdatingId(target.id);

    try {
      const response = await fetch(`/api/payment-methods/${target.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        paymentMethod?: SerializedPaymentMethod;
      } & ApiErrorPayload;

      if (!response.ok || !payload.paymentMethod) {
        // Kegagalan toggle memakai toast agar pesan langsung terlihat tanpa menggeser tabel.
        const message = extractErrorMessage(
          payload,
          "Gagal memperbarui metode pembayaran.",
        );
        toast.error(message);
        return;
      }

      const updated = payload.paymentMethod;
      setMethods((prev) =>
        sortPaymentMethods(
          prev.map((item) => (item.id === updated.id ? updated : item)),
        ),
      );
      toast.success(successMessage);
      router.refresh();
    } catch {
      const message = "Tidak dapat terhubung ke server.";
      toast.error(message);
    } finally {
      setUpdatingId(null);
    }
  }

  /**
   * Menyisipkan metode baru atau mengganti metode lama di state lokal lalu mengurutkannya ulang.
   *
   * @param saved Data metode terbaru dari respons server.
   * @param isNew `true` jika hasil operasi tambah baru (`POST`), `false` jika hasil edit (`PATCH`).
   */
  function handleDialogSaved(saved: SerializedPaymentMethod, isNew: boolean) {
    setMethods((prev) =>
      sortPaymentMethods(
        isNew
          ? [...prev, saved]
          : prev.map((item) => (item.id === saved.id ? saved : item)),
      ),
    );
    router.refresh();
  }

  const activeCount = methods.filter((method) => method.isActive).length;

  return (
    <section
      aria-labelledby="payment-methods-heading"
      className="min-w-0 space-y-6"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h2
            id="payment-methods-heading"
            className="text-xl font-bold tracking-tight text-foreground"
          >
            Metode Pembayaran
          </h2>
          <p className="mt-1 text-sm text-ink-secondary">
            Atur metode tunai dan non-tunai yang tampil saat kasir memproses
            pembayaran ({activeCount} aktif dari {methods.length} metode).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => void fetchPaymentMethods()}
            disabled={isLoading}
            className="min-h-11 gap-1.5"
          >
            <RefreshCw
              className={`size-4 ${isLoading ? "animate-spin" : ""}`}
            />
            <span>Muat ulang</span>
          </Button>
          <Button
            type="button"
            onClick={() => {
              setEditingMethod(null);
              setDialogOpen(true);
            }}
            className="min-h-11 gap-1.5"
          >
            <Plus className="size-4" />
            <span>Tambah metode</span>
          </Button>
        </div>
      </div>

      {/* Error saat memuat daftar ditampilkan inline beserta tombol "Coba lagi" */}
      {loadError ? (
        <Alert variant="destructive">
          <AlertCircle className="size-4" />
          <AlertTitle>Gagal memuat metode pembayaran</AlertTitle>
          <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <span>{loadError}</span>
            <Button
              type="button"
              variant="outline"
              onClick={() => void fetchPaymentMethods()}
              className="min-h-11 self-start sm:self-auto"
            >
              Coba lagi
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardContent className="p-0">
          {isLoading ? (
            <div
              className="space-y-3 p-4"
              aria-label="Memuat daftar metode pembayaran"
            >
              {SKELETON_ROWS.map((rowIndex) => (
                <Skeleton key={rowIndex} className="h-12 w-full rounded-lg" />
              ))}
            </div>
          ) : methods.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
              <div className="inline-flex size-10 items-center justify-center rounded-[10px] bg-secondary text-ink-secondary">
                <CreditCard className="size-5" strokeWidth={1.75} />
              </div>
              <div className="space-y-1">
                <p className="text-base font-semibold text-foreground">
                  Belum ada metode pembayaran
                </p>
                <p className="text-sm text-muted-foreground">
                  Tambahkan metode pembayaran pertama agar kasir dapat menerima
                  transaksi.
                </p>
              </div>
              <Button
                type="button"
                onClick={() => {
                  setEditingMethod(null);
                  setDialogOpen(true);
                }}
                className="min-h-11"
              >
                <Plus className="size-4" />
                <span>Tambah metode</span>
              </Button>
            </div>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Nama Metode</TableHead>
                  <TableHead>Tipe</TableHead>
                  <TableHead>Wajib Referensi</TableHead>
                  <TableHead>Urutan</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {methods.map((method) => {
                  const rowBusy = updatingId === method.id;
                  return (
                    <TableRow key={method.id}>
                      <TableCell className="font-semibold text-foreground">
                        {method.name}
                      </TableCell>
                      <TableCell>
                        {method.type === "cash" ? (
                          <Badge
                            variant="outline"
                            className="border-emerald-200 bg-emerald-50 text-emerald-800"
                          >
                            <Banknote className="size-3.5" />
                            <span>Tunai</span>
                          </Badge>
                        ) : (
                          <Badge variant="info">
                            <CreditCard className="size-3" strokeWidth={1.75} />
                            <span>Non-Tunai</span>
                          </Badge>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex min-h-11 items-center gap-2.5">
                          {/* Nonaktifkan semua switch selama ada PATCH berlangsung agar urutan perubahan tetap konsisten */}
                          <Switch
                            id={`pm-ref-${method.id}`}
                            checked={method.requiresReference}
                            disabled={Boolean(updatingId)}
                            aria-label={`Wajib referensi untuk ${method.name}`}
                            onCheckedChange={(checked) =>
                              void handleInlinePatch(
                                method,
                                { requiresReference: checked },
                                checked
                                  ? `Nomor referensi diwajibkan untuk ${method.name}.`
                                  : `Nomor referensi opsional untuk ${method.name}.`,
                              )
                            }
                          />
                          <Label
                            htmlFor={`pm-ref-${method.id}`}
                            className="cursor-pointer text-xs font-medium text-muted-foreground"
                          >
                            {method.requiresReference ? "Wajib" : "Opsional"}
                          </Label>
                        </div>
                      </TableCell>
                      <TableCell className="tabular-nums text-muted-foreground">
                        {method.sortOrder}
                      </TableCell>
                      <TableCell>
                        <div className="flex min-h-11 items-center gap-2.5">
                          <Switch
                            id={`pm-active-${method.id}`}
                            checked={method.isActive}
                            disabled={Boolean(updatingId)}
                            aria-label={`Status aktif ${method.name}`}
                            onCheckedChange={(checked) =>
                              void handleInlinePatch(
                                method,
                                { isActive: checked },
                                checked
                                  ? `Metode "${method.name}" diaktifkan.`
                                  : `Metode "${method.name}" dinonaktifkan.`,
                              )
                            }
                          />
                          {rowBusy ? (
                            <Loader2 className="size-4 animate-spin text-muted-foreground" />
                          ) : method.isActive ? (
                            <Badge
                              variant="outline"
                              className="border-emerald-200 bg-emerald-50 text-emerald-800"
                            >
                              <CheckCircle2 className="size-3.5" />
                              <span>Aktif</span>
                            </Badge>
                          ) : (
                            <Badge variant="secondary">
                              <Ban className="size-3.5" />
                              <span>Nonaktif</span>
                            </Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="text-right">
                        <Button
                          type="button"
                          variant="outline"
                          disabled={Boolean(updatingId)}
                          onClick={() => {
                            setEditingMethod(method);
                            setDialogOpen(true);
                          }}
                          aria-label={`Ubah metode ${method.name}`}
                          className="min-h-11 min-w-11 gap-1.5 px-3"
                        >
                          <Pencil className="size-4" />
                          <span>Ubah</span>
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <PaymentMethodFormDialog
        open={dialogOpen}
        editingMethod={editingMethod}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) {
            setEditingMethod(null);
          }
        }}
        onSaved={handleDialogSaved}
      />
    </section>
  );
}