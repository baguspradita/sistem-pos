/**
 * @file Halaman tampilan Log Audit aktivitas sensitif (`/dashboard/audit`).
 *
 * File ini adalah **Client Component** (`"use client"`) yang menerima data log
 * awal dari Server Component, lalu menangani:
 * - Penyaringan berdasarkan aksi, entitas, pelaku, dan rentang tanggal.
 * - Paginasi sisi server melalui `GET /api/audit-logs`.
 * - Dialog detail untuk melihat perbandingan perubahan field (**sebelum/sesudah**)
 *   beserta data teknis JSON mentah.
 *
 * Seluruh tampilan bersifat **hanya baca** (read-only) untuk Pemilik usaha.
 */
"use client";

import {
  Activity,
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  Info,
  Loader2,
  RotateCcw,
  Search,
  XCircle,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  formatReceiptDateTime,
  type ApiErrorPayload,
} from "@/components/pos/pos-types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { TenantTimezone, UserRole } from "@/db/schema.mysql";
import { ROLE_LABELS } from "@/lib/auth/permissions";
import {
  computeAuditFieldChanges,
  formatAuditIpLabel,
  getAuditActionBadgeVariant,
  getAuditActionLabel,
  getAuditEntityLabel,
  UNVERIFIED_DIRECT_IP,
  type AuditActionBadgeVariant,
} from "@/lib/constants/audit-labels";
import { TIMEZONE_SHORT_LABELS } from "@/lib/constants/business";
import type { AuditLogsExportPayload } from "@/lib/pdf/export-pdf";

/**
 * Opsi dropdown pelaku aktivitas yang dikirim dari server.
 */
export interface SerializedAuditLogActorOption {
  /** ID unik pengguna pelaku. */
  id: string;
  /** Nama tampilan pengguna pelaku. */
  name: string;
  /** Peran pengguna saat ini, atau `null` bila tidak tersedia. */
  role: string | null;
}

/**
 * Satu entri log audit ter-serialisasi dari API/database.
 */
export interface SerializedAuditLogDto {
  /** ID unik entri log audit. */
  id: string;
  /** ID usaha (tenant) tempat aktivitas terjadi. */
  tenantId: string;
  /** ID pengguna pelaku, atau `null` jika aksi dijalankan otomatis oleh sistem. */
  actorId: string | null;
  /** Snapshot nama pelaku saat kejadian agar tetap akurat meski nama akun berubah. */
  actorNameSnapshot: string;
  /** Snapshot peran pelaku saat kejadian. */
  actorRole: string | null;
  /** Alamat IP sumber permintaan jika tercatat. */
  ipAddress: string | null;
  /** Header User-Agent browser/perangkat pelaku jika tercatat. */
  userAgent: string | null;
  /** Kode aksi audit (contoh: `"item.price_changed"`). */
  action: string;
  /** Jenis entitas yang terdampak (contoh: `"item"`, `"sale"`). */
  entityType: string;
  /** ID entitas yang terdampak. */
  entityId: string;
  /** Cuplikan nilai data sebelum perubahan, atau `null` jika aksi buat baru. */
  beforeValue: Record<string, unknown> | null;
  /** Cuplikan nilai data sesudah perubahan, atau `null` jika aksi hapus. */
  afterValue: Record<string, unknown> | null;
  /** Waktu kejadian dalam format string ISO 8601. */
  createdAt: string;
}

/**
 * Bentuk respons daftar log audit lengkap dengan info paginasi dan opsi filter.
 */
export interface SerializedAuditLogListResult {
  /** Baris log audit untuk halaman aktif. */
  items: SerializedAuditLogDto[];
  /** Metadata paginasi sisi server. */
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  /** Daftar opsi filter yang ditemukan oleh server untuk mengisi dropdown. */
  filters: {
    actions: string[];
    entityTypes: string[];
    actors: SerializedAuditLogActorOption[];
  };
}

/**
 * Props awal dari Server Component halaman `/dashboard/audit`.
 */
interface AuditLogsViewProps {
  /** Zona waktu usaha untuk memformat kolom waktu log. */
  timezone: TenantTimezone;
  /** Hasil query halaman pertama log audit dari server. */
  initialData: SerializedAuditLogListResult;
}

/**
 * Kumpulan nilai filter yang sudah diterapkan saat tombol "Terapkan" ditekan.
 */
interface AppliedAuditFilters {
  action: string;
  entityType: string;
  actorId: string;
  dateFrom: string;
  dateTo: string;
}

// Nilai sentinel untuk mewakili pilihan "Semua" pada dropdown filter.
const ALL_FILTER_VALUE = "__all__";
// Jumlah maksimal baris log audit yang diminta per halaman.
const DEFAULT_LIMIT = 25;
// Ketebalan garis standar untuk ikon Lucide agar tampilan konsisten.
const ICON_STROKE_WIDTH = 1.75;
// Tooltip penjelas untuk nilai IP saat server berjalan tanpa reverse proxy tepercaya.
const UNVERIFIED_DIRECT_IP_TITLE =
  "Koneksi langsung tanpa reverse proxy tepercaya (TRUSTED_PROXY_COUNT=0)";

/**
 * Menentukan kelas tipografi/warna serta tooltip alamat IP agar nilai koneksi
 * langsung tanpa proxy tepercaya mudah dibedakan dari IP valid maupun nilai kosong.
 *
 * @param ipAddress - Nilai mentah `ipAddress` dari entri log audit.
 * @param validColorClass - Kelas warna teks untuk alamat IP valid.
 * @returns Properti `className` dan `title` opsional untuk elemen tampilan IP.
 */
function getAuditIpPresentation(
  ipAddress: string | null,
  validColorClass: string,
): { className: string; title?: string } {
  const trimmed = ipAddress?.trim() ?? "";
  if (trimmed.length === 0) {
    return { className: "font-mono tabular-nums text-muted-foreground" };
  }
  if (trimmed === UNVERIFIED_DIRECT_IP) {
    return {
      className: "text-ink-secondary",
      title: UNVERIFIED_DIRECT_IP_TITLE,
    };
  }
  return {
    className: `font-mono tabular-nums ${validColorClass}`,
  };
}

/**
 * Memformat objek JSON sebelum/sesudah menjadi teks berindentasi agar mudah dibaca di modal detail.
 *
 * @param value - Objek JSON dari log audit atau `null`.
 * @returns String JSON rapi dengan indentasi 2 spasi, atau `"null"` jika kosong.
 */
function formatJsonBlock(value: Record<string, unknown> | null): string {
  if (value === null) {
    return "null";
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

/**
 * Mengubah kode peran (`role`) menjadi label Bahasa Indonesia jika terdaftar di `ROLE_LABELS`.
 *
 * @param role - Kode peran dari log audit.
 * @returns Label peran ramah pengguna, kode asli bila tidak dikenal, atau `null`.
 */
function formatRoleLabel(role: string | null): string | null {
  if (!role) {
    return null;
  }
  if (Object.hasOwn(ROLE_LABELS, role)) {
    return ROLE_LABELS[role as UserRole];
  }
  return role;
}

/**
 * Membentuk teks label opsi dropdown pelaku (contoh: `"Budi (Pemilik)"`).
 *
 * @param actor - Data opsi pelaku.
 * @returns Nama pelaku beserta peran dalam tanda kurung bila tersedia.
 */
function formatActorOptionLabel(actor: SerializedAuditLogActorOption): string {
  const roleLabel = formatRoleLabel(actor.role);
  return roleLabel ? `${actor.name} (${roleLabel})` : actor.name;
}

/**
 * Menentukan subjudul pelaku pada baris log; mengembalikan `"Sistem"` jika tanpa `actorId`.
 *
 * @param log - Satu entri log audit.
 * @returns Teks `"Sistem"`, label peran, atau `null`.
 */
function getActorSubtitle(log: SerializedAuditLogDto): string | null {
  if (log.actorId === null) {
    return "Sistem";
  }
  return formatRoleLabel(log.actorRole);
}

/**
 * Menggabungkan dua array string secara unik dan terurut tanpa menghilangkan opsi filter sebelumnya.
 *
 * @param existing - Opsi yang sudah terkumpul di state.
 * @param incoming - Opsi baru dari respons API terbaru.
 * @returns Array string unik yang sudah diurutkan.
 */
function mergeUniqueSorted(existing: string[], incoming: string[]): string[] {
  const merged = new Set<string>([...existing, ...incoming]);
  return Array.from(merged).sort((left, right) => left.localeCompare(right));
}

/**
 * Menggabungkan opsi pelaku berdasarkan `id` unik dan melengkapi informasi `role` bila awalnya kosong.
 *
 * @param existing - Daftar pelaku yang sudah ada di state.
 * @param incoming - Daftar pelaku dari respons API terbaru.
 * @returns Daftar pelaku unik terurut berdasarkan nama (`id`) lalu `id`.
 */
function mergeUniqueActors(
  existing: SerializedAuditLogActorOption[],
  incoming: SerializedAuditLogActorOption[],
): SerializedAuditLogActorOption[] {
  const byId = new Map<string, SerializedAuditLogActorOption>();
  for (const actor of [...existing, ...incoming]) {
    const prev = byId.get(actor.id);
    if (!prev) {
      byId.set(actor.id, actor);
      continue;
    }
    if (prev.role === null && actor.role !== null) {
      byId.set(actor.id, { ...prev, role: actor.role });
    }
  }
  return Array.from(byId.values()).sort(
    (left, right) =>
      left.name.localeCompare(right.name, "id") ||
      left.id.localeCompare(right.id),
  );
}

/**
 * Memilih ikon kecil yang sesuai dengan tingkat/jenis warna badge aksi audit.
 *
 * @param variant - Varian badge dari `getAuditActionBadgeVariant`.
 * @returns Elemen ikon Lucide dekoratif (`aria-hidden="true"`).
 */
function renderActionBadgeIcon(variant: AuditActionBadgeVariant) {
  switch (variant) {
    case "success":
      return (
        <CheckCircle2
          className="size-3 shrink-0"
          strokeWidth={ICON_STROKE_WIDTH}
          aria-hidden="true"
        />
      );
    case "warning":
      return (
        <AlertTriangle
          className="size-3 shrink-0"
          strokeWidth={ICON_STROKE_WIDTH}
          aria-hidden="true"
        />
      );
    case "danger":
      return (
        <XCircle
          className="size-3 shrink-0"
          strokeWidth={ICON_STROKE_WIDTH}
          aria-hidden="true"
        />
      );
    case "info":
      return (
        <Info
          className="size-3 shrink-0"
          strokeWidth={ICON_STROKE_WIDTH}
          aria-hidden="true"
        />
      );
    default:
      return (
        <Activity
          className="size-3 shrink-0"
          strokeWidth={ICON_STROKE_WIDTH}
          aria-hidden="true"
        />
      );
  }
}

/**
 * Menampilkan badge berwarna beserta ikon dan label Bahasa Indonesia untuk suatu aksi audit.
 *
 * @param props - Kode aksi audit mentah dari server.
 * @param props.action - Nilai string `log.action`.
 * @returns Komponen `Badge` yang mudah dipindai secara visual.
 */
function ActionBadge({ action }: { action: string }) {
  const variant = getAuditActionBadgeVariant(action);
  return (
    <Badge
      variant={variant}
      className="h-auto min-h-5 max-w-full whitespace-normal py-0.5 text-left leading-snug"
    >
      {renderActionBadgeIcon(variant)}
      <span>{getAuditActionLabel(action)}</span>
    </Badge>
  );
}

/**
 * Komponen utama halaman Log Audit berisi filter, daftar responsif, paginasi, dan modal detail.
 *
 * @param props - Zona waktu dan hasil query awal dari server.
 * @param props.timezone - Zona waktu tampilan tanggal dan jam.
 * @param props.initialData - Data awal halaman pertama beserta opsi filter.
 * @returns Tampilan lengkap log audit hanya baca.
 */
export function AuditLogsView({
  timezone,
  initialData,
}: AuditLogsViewProps) {
  const [data, setData] = useState<SerializedAuditLogListResult>(initialData);
  // Opsi dropdown disimpan terpisah dan digabung kumulatif agar pilihan tidak hilang saat hasil filter menyempit.
  const [availableActions, setAvailableActions] = useState<string[]>(
    initialData.filters.actions,
  );
  const [availableEntityTypes, setAvailableEntityTypes] = useState<string[]>(
    initialData.filters.entityTypes,
  );
  const [availableActors, setAvailableActors] = useState<
    SerializedAuditLogActorOption[]
  >(initialData.filters.actors);

  // State draft input filter di form; baru dipakai untuk fetch ketika tombol "Terapkan" ditekan.
  const [actionFilter, setActionFilter] = useState(ALL_FILTER_VALUE);
  const [entityTypeFilter, setEntityTypeFilter] = useState(ALL_FILTER_VALUE);
  const [actorIdFilter, setActorIdFilter] = useState(ALL_FILTER_VALUE);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  // Menyimpan snapshot filter yang sedang aktif agar perpindahan halaman tetap konsisten
  // meskipun pengguna sudah mengubah input form tanpa menekan "Terapkan".
  const [appliedFilters, setAppliedFilters] = useState<AppliedAuditFilters>({
    action: ALL_FILTER_VALUE,
    entityType: ALL_FILTER_VALUE,
    actorId: ALL_FILTER_VALUE,
    dateFrom: "",
    dateTo: "",
  });

  const [selectedLog, setSelectedLog] = useState<SerializedAuditLogDto | null>(
    null,
  );
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isExportingPdf, setIsExportingPdf] = useState(false);

  // `abortControllerRef` membatalkan request sebelumnya dan `requestSeqRef` memastikan
  // hanya respons dari permintaan terbaru yang boleh memperbarui state (mencegah race condition).
  const abortControllerRef = useRef<AbortController | null>(null);
  const requestSeqRef = useRef(0);

  // Batalkan request yang masih berjalan bila pengguna meninggalkan halaman audit.
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // `useMemo` menjaga proses mapping dan pengurutan opsi tidak diulang di setiap render kecil.
  const sortedActionOptions = useMemo(
    () =>
      [...availableActions]
        .map((value) => ({ value, label: getAuditActionLabel(value) }))
        .sort((left, right) => left.label.localeCompare(right.label, "id")),
    [availableActions],
  );

  const sortedEntityOptions = useMemo(
    () =>
      [...availableEntityTypes]
        .map((value) => ({ value, label: getAuditEntityLabel(value) }))
        .sort((left, right) => left.label.localeCompare(right.label, "id")),
    [availableEntityTypes],
  );

  // Menghitung daftar perbedaan field sebelum vs sesudah hanya saat entri log yang dibuka berubah.
  const selectedLogChanges = useMemo(
    () =>
      selectedLog
        ? computeAuditFieldChanges(
            selectedLog.beforeValue,
            selectedLog.afterValue,
          )
        : [],
    [selectedLog],
  );

  /**
   * Mengambil halaman log audit dari `GET /api/audit-logs` sesuai filter yang diterapkan.
   *
   * @param filters - Snapshot filter yang dikirim sebagai query parameter.
   * @param page - Nomor halaman berbasis 1 yang diminta.
   */
  async function fetchAuditLogs(filters: AppliedAuditFilters, page: number) {
    // Format `<input type="date">` selalu `YYYY-MM-DD`, sehingga perbandingan string akurat untuk urutan tanggal.
    if (
      filters.dateFrom &&
      filters.dateTo &&
      filters.dateFrom > filters.dateTo
    ) {
      setErrorMessage(
        "Tanggal awal tidak boleh lebih besar dari tanggal akhir.",
      );
      return;
    }

    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const requestSeq = ++requestSeqRef.current;

    setIsLoading(true);
    setErrorMessage(null);

    try {
      const query = new URLSearchParams({
        page: String(page),
        limit: String(DEFAULT_LIMIT),
      });

      if (filters.action !== ALL_FILTER_VALUE) {
        query.set("action", filters.action);
      }
      if (filters.entityType !== ALL_FILTER_VALUE) {
        query.set("entityType", filters.entityType);
      }
      if (filters.actorId !== ALL_FILTER_VALUE) {
        query.set("actorId", filters.actorId);
      }
      if (filters.dateFrom) {
        query.set("dateFrom", filters.dateFrom);
      }
      if (filters.dateTo) {
        query.set("dateTo", filters.dateTo);
      }

      const response = await fetch(`/api/audit-logs?${query.toString()}`, {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      });

      // Abaikan respons lama jika sudah ada panggilan `fetchAuditLogs` yang lebih baru.
      if (requestSeq !== requestSeqRef.current) {
        return;
      }

      if (!response.ok) {
        const payload = (await response
          .json()
          .catch(() => ({}))) as ApiErrorPayload;
        setErrorMessage(payload.error ?? "Gagal memuat log audit.");
        return;
      }

      const payload = (await response.json()) as {
        auditLogs: SerializedAuditLogListResult;
      };
      setData(payload.auditLogs);
      setAvailableActions((prev) =>
        mergeUniqueSorted(prev, payload.auditLogs.filters.actions),
      );
      setAvailableEntityTypes((prev) =>
        mergeUniqueSorted(prev, payload.auditLogs.filters.entityTypes),
      );
      setAvailableActors((prev) =>
        mergeUniqueActors(prev, payload.auditLogs.filters.actors),
      );
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
      if (requestSeq === requestSeqRef.current) {
        setErrorMessage("Tidak dapat terhubung ke server.");
      }
    } finally {
      if (requestSeq === requestSeqRef.current) {
        setIsLoading(false);
      }
    }
  }

  /**
   * Menerapkan nilai filter dari form dan memulai pencarian ulang dari halaman 1.
   *
   * @param event - Event submit formulir filter.
   */
  function handleApplyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextFilters: AppliedAuditFilters = {
      action: actionFilter,
      entityType: entityTypeFilter,
      actorId: actorIdFilter,
      dateFrom,
      dateTo,
    };
    setAppliedFilters(nextFilters);
    void fetchAuditLogs(nextFilters, 1);
  }

  /** Mengosongkan seluruh filter draft maupun aktif lalu memuat ulang halaman 1. */
  function handleResetFilters() {
    const emptyFilters: AppliedAuditFilters = {
      action: ALL_FILTER_VALUE,
      entityType: ALL_FILTER_VALUE,
      actorId: ALL_FILTER_VALUE,
      dateFrom: "",
      dateTo: "",
    };
    setActionFilter(ALL_FILTER_VALUE);
    setEntityTypeFilter(ALL_FILTER_VALUE);
    setActorIdFilter(ALL_FILTER_VALUE);
    setDateFrom("");
    setDateTo("");
    setAppliedFilters(emptyFilters);
    void fetchAuditLogs(emptyFilters, 1);
  }

  /**
   * Berpindah halaman menggunakan snapshot `appliedFilters` yang sedang aktif.
   *
   * @param nextPage - Nomor halaman tujuan.
   */
  function handlePageChange(nextPage: number) {
    void fetchAuditLogs(appliedFilters, nextPage);
  }

  /**
   * Mengambil data ekspor log audit sesuai `appliedFilters` lalu memuat generator
   * PDF secara dinamis agar tidak memperbesar bundle awal halaman.
   */
  async function handleExportPdf() {
    if (isExportingPdf) {
      return;
    }

    setIsExportingPdf(true);
    try {
      const query = new URLSearchParams();
      if (appliedFilters.action !== ALL_FILTER_VALUE) {
        query.set("action", appliedFilters.action);
      }
      if (appliedFilters.entityType !== ALL_FILTER_VALUE) {
        query.set("entityType", appliedFilters.entityType);
      }
      if (appliedFilters.actorId !== ALL_FILTER_VALUE) {
        query.set("actorId", appliedFilters.actorId);
      }
      if (appliedFilters.dateFrom) {
        query.set("dateFrom", appliedFilters.dateFrom);
      }
      if (appliedFilters.dateTo) {
        query.set("dateTo", appliedFilters.dateTo);
      }

      const selectedActor =
        appliedFilters.actorId !== ALL_FILTER_VALUE
          ? availableActors.find((actor) => actor.id === appliedFilters.actorId)
          : undefined;
      const actorLabel = selectedActor
        ? formatActorOptionLabel(selectedActor)
        : null;

      const queryString = query.toString();
      const url = queryString
        ? `/api/audit-logs/export?${queryString}`
        : "/api/audit-logs/export";

      const { exportAuditLogsPdf, fetchExportJson } = await import(
        "@/lib/pdf/export-pdf"
      );
      const data = await fetchExportJson<AuditLogsExportPayload>(url);
      const filename = await exportAuditLogsPdf({ ...data, actorLabel });
      toast.success(`Berhasil mengunduh ${filename}`);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Gagal mengekspor PDF log aktivitas.",
      );
    } finally {
      setIsExportingPdf(false);
    }
  }

  const { page, total, totalPages } = data.pagination;
  const canGoPrev = page > 1 && !isLoading;
  const canGoNext = totalPages > 0 && page < totalPages && !isLoading;
  const selectedActorSubtitle = selectedLog
    ? getActorSubtitle(selectedLog)
    : null;
  const selectedIpPresentation = selectedLog
    ? getAuditIpPresentation(selectedLog.ipAddress, "text-foreground")
    : null;

  return (
    <div className="min-w-0 space-y-6">
      <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            Log Sistem
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Jejak aktivitas sensitif usaha (zona{" "}
            {TIMEZONE_SHORT_LABELS[timezone]}).
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={isExportingPdf}
          onClick={() => void handleExportPdf()}
          className="min-h-11 gap-1.5 self-start border-control-border text-foreground hover:bg-secondary sm:self-auto"
        >
          {isExportingPdf ? (
            <Loader2
              className="size-4 animate-spin"
              strokeWidth={ICON_STROKE_WIDTH}
              aria-hidden="true"
            />
          ) : (
            <Download
              className="size-4"
              strokeWidth={ICON_STROKE_WIDTH}
              aria-hidden="true"
            />
          )}
          <span>{isExportingPdf ? "Menyiapkan PDF..." : "Ekspor PDF"}</span>
        </Button>
      </div>

      {/* Read-only notice */}
      <Alert variant="info">
        <Info
          className="size-4"
          strokeWidth={ICON_STROKE_WIDTH}
          aria-hidden="true"
        />
        <AlertTitle>Catatan Permanen (Hanya Baca)</AlertTitle>
        <AlertDescription>
          Log audit bersifat permanen, hanya dapat dibaca oleh Pemilik usaha,
          dan tidak dapat diubah atau dihapus.
        </AlertDescription>
      </Alert>

      {/* Filter Bar */}
      <Card className="border border-border shadow-sm">
        <CardContent className="space-y-4">
          <form
            onSubmit={handleApplyFilters}
            noValidate
            className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 xl:items-end"
          >
            <div className="flex min-w-0 flex-col gap-1.5">
              <Label
                htmlFor="audit-action"
                className="text-xs font-semibold leading-none text-ink-secondary"
              >
                Aksi
              </Label>
              <Select value={actionFilter} onValueChange={setActionFilter}>
                <SelectTrigger
                  id="audit-action"
                  className="h-11 w-full border-control-border bg-card text-sm"
                >
                  <SelectValue placeholder="Semua aksi" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_FILTER_VALUE}>Semua aksi</SelectItem>
                  {sortedActionOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <Label
                htmlFor="audit-entity"
                className="text-xs font-semibold leading-none text-ink-secondary"
              >
                Entitas
              </Label>
              <Select
                value={entityTypeFilter}
                onValueChange={setEntityTypeFilter}
              >
                <SelectTrigger
                  id="audit-entity"
                  className="h-11 w-full border-control-border bg-card text-sm"
                >
                  <SelectValue placeholder="Semua entitas" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_FILTER_VALUE}>
                    Semua entitas
                  </SelectItem>
                  {sortedEntityOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <Label
                htmlFor="audit-actor"
                className="text-xs font-semibold leading-none text-ink-secondary"
              >
                Pelaku
              </Label>
              <Select value={actorIdFilter} onValueChange={setActorIdFilter}>
                <SelectTrigger
                  id="audit-actor"
                  className="h-11 w-full border-control-border bg-card text-sm"
                >
                  <SelectValue placeholder="Semua pelaku" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL_FILTER_VALUE}>Semua pelaku</SelectItem>
                  {availableActors.map((actor) => (
                    <SelectItem key={actor.id} value={actor.id}>
                      {formatActorOptionLabel(actor)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <Label
                htmlFor="audit-date-from"
                className="text-xs font-semibold leading-none text-ink-secondary"
              >
                Dari Tanggal
              </Label>
              <Input
                id="audit-date-from"
                type="date"
                value={dateFrom}
                onChange={(event) => setDateFrom(event.target.value)}
                className="h-11 w-full border-control-border bg-card text-sm leading-normal"
              />
            </div>

            <div className="flex min-w-0 flex-col gap-1.5">
              <Label
                htmlFor="audit-date-to"
                className="text-xs font-semibold leading-none text-ink-secondary"
              >
                Sampai Tanggal
              </Label>
              <Input
                id="audit-date-to"
                type="date"
                value={dateTo}
                onChange={(event) => setDateTo(event.target.value)}
                className="h-11 w-full border-control-border bg-card text-sm leading-normal"
              />
            </div>

            <div className="grid min-w-0 grid-cols-2 gap-2 self-end">
              <Button
                type="submit"
                disabled={isLoading}
                className="h-11 w-full bg-primary px-3 text-sm text-primary-foreground hover:bg-primary-hover"
              >
                {isLoading ? (
                  <Loader2
                    className="size-4 animate-spin"
                    strokeWidth={ICON_STROKE_WIDTH}
                    aria-hidden="true"
                  />
                ) : (
                  <Search
                    className="size-4"
                    strokeWidth={ICON_STROKE_WIDTH}
                    aria-hidden="true"
                  />
                )}
                <span>Terapkan</span>
              </Button>

              <Button
                type="button"
                variant="outline"
                onClick={handleResetFilters}
                disabled={isLoading}
                className="h-11 w-full border-control-border px-3 text-sm text-foreground hover:bg-secondary"
              >
                <RotateCcw
                  className="size-4"
                  strokeWidth={ICON_STROKE_WIDTH}
                  aria-hidden="true"
                />
                <span>Reset</span>
              </Button>
            </div>
          </form>

          {errorMessage ? (
            <Alert variant="destructive">
              <AlertCircle
                className="size-4"
                strokeWidth={ICON_STROKE_WIDTH}
                aria-hidden="true"
              />
              <AlertTitle>Gagal memuat log audit</AlertTitle>
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          ) : null}
        </CardContent>
      </Card>

      {/* Audit List */}
      <Card className="border border-border shadow-sm">
        <CardContent className="min-w-0 space-y-4">
          {data.items.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2.5 py-10 text-center">
              <div
                aria-hidden="true"
                className="inline-flex size-10 items-center justify-center rounded-[10px] bg-secondary text-ink-secondary"
              >
                <Search
                  className="size-5"
                  strokeWidth={ICON_STROKE_WIDTH}
                  aria-hidden="true"
                />
              </div>
              <p className="text-sm text-ink-secondary">
                Tidak ada catatan audit yang sesuai dengan filter saat ini.
              </p>
            </div>
          ) : (
            <>
              {/* Desktop Table */}
              <div className="hidden min-w-0 md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Waktu</TableHead>
                      <TableHead>Pelaku</TableHead>
                      <TableHead>Aksi</TableHead>
                      <TableHead>Entitas</TableHead>
                      <TableHead>IP</TableHead>
                      <TableHead className="text-right">Detail</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.items.map((log) => {
                      const actorSubtitle = getActorSubtitle(log);
                      const ipPresentation = getAuditIpPresentation(
                        log.ipAddress,
                        "text-ink-secondary",
                      );
                      return (
                        <TableRow key={log.id}>
                          <TableCell className="text-xs text-ink-secondary tabular-nums whitespace-nowrap">
                            {formatReceiptDateTime(log.createdAt, timezone)}
                          </TableCell>
                          <TableCell>
                            <div className="min-w-0">
                              <p className="font-medium text-foreground">
                                {log.actorNameSnapshot}
                              </p>
                              {actorSubtitle ? (
                                <p className="text-xs text-muted-foreground">
                                  {actorSubtitle}
                                </p>
                              ) : null}
                            </div>
                          </TableCell>
                          <TableCell>
                            <ActionBadge action={log.action} />
                          </TableCell>
                          <TableCell className="text-sm text-foreground">
                            {getAuditEntityLabel(log.entityType)}
                          </TableCell>
                          <TableCell>
                            <span
                              title={ipPresentation.title}
                              className={`text-xs ${ipPresentation.className}`}
                            >
                              {formatAuditIpLabel(log.ipAddress)}
                            </span>
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() => setSelectedLog(log)}
                              aria-label={`Lihat detail log ${getAuditActionLabel(log.action)}`}
                              className="min-h-11 border-control-border text-foreground hover:bg-secondary"
                            >
                              <Eye
                                className="size-4"
                                strokeWidth={ICON_STROKE_WIDTH}
                                aria-hidden="true"
                              />
                              <span>Detail</span>
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>

              {/* Mobile Card List */}
              <div className="min-w-0 space-y-3 md:hidden">
                {data.items.map((log) => {
                  const actorSubtitle = getActorSubtitle(log);
                  const ipPresentation = getAuditIpPresentation(
                    log.ipAddress,
                    "text-ink-secondary",
                  );
                  return (
                    <article
                      key={log.id}
                      className="min-w-0 space-y-3 rounded-xl border border-border bg-card p-3.5"
                    >
                      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                        <ActionBadge action={log.action} />
                        <p className="text-xs text-ink-secondary tabular-nums">
                          {formatReceiptDateTime(log.createdAt, timezone)}
                        </p>
                      </div>

                      <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-2 text-xs">
                        <div className="min-w-0">
                          <dt className="font-semibold text-ink-secondary">
                            Pelaku
                          </dt>
                          <dd className="mt-0.5 break-words font-medium text-foreground">
                            {log.actorNameSnapshot}
                            {actorSubtitle ? (
                              <span className="block font-normal text-muted-foreground">
                                {actorSubtitle}
                              </span>
                            ) : null}
                          </dd>
                        </div>

                        <div className="min-w-0">
                          <dt className="font-semibold text-ink-secondary">
                            Entitas
                          </dt>
                          <dd className="mt-0.5 break-words text-foreground">
                            {getAuditEntityLabel(log.entityType)}
                          </dd>
                        </div>

                        <div className="col-span-2 min-w-0">
                          <dt className="font-semibold text-ink-secondary">
                            IP Address
                          </dt>
                          <dd
                            title={ipPresentation.title}
                            className={`mt-0.5 break-words text-xs ${ipPresentation.className}`}
                          >
                            {formatAuditIpLabel(log.ipAddress)}
                          </dd>
                        </div>
                      </dl>

                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setSelectedLog(log)}
                        aria-label={`Lihat detail log ${getAuditActionLabel(log.action)}`}
                        className="min-h-11 w-full border-control-border text-foreground hover:bg-secondary"
                      >
                        <Eye
                          className="size-4"
                          strokeWidth={ICON_STROKE_WIDTH}
                          aria-hidden="true"
                        />
                        <span>Lihat Detail</span>
                      </Button>
                    </article>
                  );
                })}
              </div>
            </>
          )}

          {/* Pagination Footer */}
          <div className="flex min-w-0 flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-ink-secondary tabular-nums">
              {totalPages === 0
                ? `Halaman 0 dari 0 (Total ${total})`
                : `Halaman ${page} dari ${totalPages} (Total ${total})`}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => handlePageChange(page - 1)}
                disabled={!canGoPrev}
                className="min-h-11 border-control-border text-foreground hover:bg-secondary"
              >
                <ChevronLeft
                  className="size-4"
                  strokeWidth={ICON_STROKE_WIDTH}
                  aria-hidden="true"
                />
                <span>Sebelumnya</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => handlePageChange(page + 1)}
                disabled={!canGoNext}
                className="min-h-11 border-control-border text-foreground hover:bg-secondary"
              >
                <span>Berikutnya</span>
                <ChevronRight
                  className="size-4"
                  strokeWidth={ICON_STROKE_WIDTH}
                  aria-hidden="true"
                />
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Dialog detail log audit: metadata pelaku/perangkat, diff sebelum-sesudah, dan JSON mentah. */}
      <Dialog
        open={selectedLog !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedLog(null);
          }
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold text-foreground">
              Detail Log Audit
            </DialogTitle>
            <DialogDescription>
              Ringkasan perubahan data dan metadata aktivitas pengguna.
            </DialogDescription>
          </DialogHeader>

          {selectedLog ? (
            <div className="min-w-0 space-y-4">
              <div className="grid min-w-0 grid-cols-1 gap-3 rounded-xl border border-border bg-secondary p-3.5 text-sm sm:grid-cols-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                    Waktu
                  </p>
                  <p className="mt-0.5 font-medium text-foreground tabular-nums">
                    {formatReceiptDateTime(selectedLog.createdAt, timezone)}
                  </p>
                </div>

                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                    Pelaku
                  </p>
                  <p className="mt-0.5 break-words font-medium text-foreground">
                    {selectedLog.actorNameSnapshot}
                    {selectedActorSubtitle
                      ? ` (${selectedActorSubtitle})`
                      : ""}
                  </p>
                </div>

                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                    Aksi
                  </p>
                  <div className="mt-1 flex min-w-0 flex-col items-start gap-1">
                    <ActionBadge action={selectedLog.action} />
                    <span className="break-all font-mono text-xs text-muted-foreground">
                      {selectedLog.action}
                    </span>
                  </div>
                </div>

                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                    Entitas
                  </p>
                  <p className="mt-0.5 font-medium text-foreground">
                    {getAuditEntityLabel(selectedLog.entityType)}
                  </p>
                  <p className="break-all font-mono text-xs text-muted-foreground">
                    {selectedLog.entityType}
                  </p>
                </div>

                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                    IP Address
                  </p>
                  <p
                    title={selectedIpPresentation?.title}
                    className={`mt-0.5 break-words text-xs ${selectedIpPresentation?.className ?? "text-muted-foreground"}`}
                  >
                    {formatAuditIpLabel(selectedLog.ipAddress)}
                  </p>
                </div>

                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                    ID Entitas
                  </p>
                  <p className="mt-0.5 break-all font-mono text-xs text-foreground">
                    {selectedLog.entityId}
                  </p>
                </div>

                {selectedLog.userAgent ? (
                  <div className="min-w-0 sm:col-span-2">
                    <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                      Perangkat (User-Agent)
                    </p>
                    <p className="mt-0.5 break-words text-xs text-foreground">
                      {selectedLog.userAgent}
                    </p>
                  </div>
                ) : null}
              </div>

              {/* Ringkasan perbedaan field hasil perhitungan `computeAuditFieldChanges` */}
              <div className="min-w-0 space-y-2">
                <h3 className="text-sm font-semibold text-foreground">
                  Ringkasan Perubahan
                </h3>
                {selectedLogChanges.length === 0 ? (
                  <div className="rounded-xl border border-border bg-secondary/50 px-3.5 py-3 text-xs text-ink-secondary">
                    Tidak ada perubahan field yang tercatat pada entri ini.
                  </div>
                ) : (
                  <div className="min-w-0 overflow-x-auto rounded-xl border border-border">
                    <Table>
                      <TableHeader>
                        <TableRow className="bg-secondary/70 hover:bg-secondary/70">
                          <TableHead className="text-xs font-semibold text-ink-secondary">
                            Field
                          </TableHead>
                          <TableHead className="text-xs font-semibold text-ink-secondary">
                            Sebelum
                          </TableHead>
                          <TableHead className="text-xs font-semibold text-ink-secondary">
                            Sesudah
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {selectedLogChanges.map((change) => (
                          <TableRow key={change.field}>
                            <TableCell className="align-top font-mono text-xs font-medium whitespace-normal break-words text-foreground">
                              {change.field}
                            </TableCell>
                            <TableCell className="align-top text-xs whitespace-pre-wrap break-words text-ink-secondary">
                              {change.before}
                            </TableCell>
                            <TableCell className="align-top text-xs font-medium whitespace-pre-wrap break-words text-foreground">
                              {change.after}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </div>

              {/* Bagian JSON mentah yang dapat dibuka/tutup dengan elemen HTML `<details>` */}
              <details className="group min-w-0 rounded-xl border border-border bg-card">
                <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-xl px-3.5 py-2.5 text-sm font-medium text-foreground hover:bg-secondary/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
                  <span>Data Teknis (JSON)</span>
                  <ChevronDown
                    className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
                    strokeWidth={ICON_STROKE_WIDTH}
                    aria-hidden="true"
                  />
                </summary>
                <div className="grid min-w-0 grid-cols-1 gap-4 border-t border-border p-3.5 md:grid-cols-2">
                  <div className="min-w-0 space-y-1.5">
                    <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                      Nilai Sebelum
                    </p>
                    <pre className="max-h-80 overflow-auto rounded-xl border border-border bg-secondary p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
                      {formatJsonBlock(selectedLog.beforeValue)}
                    </pre>
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <p className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
                      Nilai Sesudah
                    </p>
                    <pre className="max-h-80 overflow-auto rounded-xl border border-emerald-200 bg-emerald-50/40 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
                      {formatJsonBlock(selectedLog.afterValue)}
                    </pre>
                  </div>
                </div>
              </details>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}