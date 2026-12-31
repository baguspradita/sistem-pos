/**
 * @file Form Pengaturan Usaha untuk halaman `/dashboard/settings`.
 *
 * File ini adalah **Client Component** (`"use client"`) yang mengelola:
 * - Profil usaha (nama, telepon, alamat) serta unggah/hapus logo toko.
 * - Unggah/hapus gambar QRIS dan pengelolaan payload QRIS Dinamis EMVCo untuk layar kasir.
 * - Pengaturan struk thermal (lebar kertas 58/80 mm, header, footer) dengan pratinjau langsung.
 * - Informasi kuota paket & cabang (hanya-baca) serta sakelar modul Stok dan Shift.
 *
 * Endpoint API yang digunakan:
 * - `POST` / `DELETE /api/tenant/logo`: unggah atau hapus logo usaha secara langsung (`FormData`).
 * - `POST` / `DELETE /api/tenant/qris`: unggah atau hapus gambar QRIS secara langsung (`FormData`).
 * - `PATCH /api/tenant/settings`: menyimpan perubahan teks profil, payload QRIS Dinamis, lebar/teks struk,
 *   URL logo, dan status modul operasional.
 *
 * Konvensi umpan balik pengguna:
 * - Error simpan form utama dan error unggah/hapus logo memakai `<Alert variant="destructive">`
 *   di bagian atas form.
 * - Error unggah/hapus QRIS dan seluruh konfirmasi sukses memakai `toast`.
 */
"use client";

import {
  AlertCircle,
  Building2,
  Loader2,
  Lock,
  QrCode,
  Receipt,
  Save,
  Sliders,
  Store,
  Trash2,
  Upload,
} from "lucide-react";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { toast } from "sonner";
import { ThermalPrinterSettingsCard } from "@/components/dashboard/thermal-printer-settings-card";
import { isSafeTenantLogoUrl } from "@/components/pos/pos-types";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import type {
  BusinessType,
  ReceiptWidth,
  TenantTimezone,
} from "@/db/schema.mysql";
import {
  TENANT_PLAN_LABELS,
  type TenantPlan,
} from "@/lib/config/app-mode";
import {
  BUSINESS_TYPE_LABELS,
  TIMEZONE_SHORT_LABELS,
} from "@/lib/constants/business";
import {
  INTERNAL_QRIS_URL_PATTERN,
  MAX_TENANT_LOGO_BYTES,
  MAX_TENANT_LOGO_KB,
  MAX_TENANT_QRIS_BYTES,
  MAX_TENANT_QRIS_MB,
} from "@/lib/constants/limits";
import {
  extractQrisMerchantInfo,
  MAX_QRIS_PAYLOAD_LENGTH,
  validateQrisPayload,
  type QrisMerchantInfo,
} from "@/lib/qris/emvco";

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);
const ALLOWED_QRIS_EXTENSION_PATTERN = /\.(png|jpe?g|webp)$/i;
const MAX_QRIS_URL_LENGTH = 512;

// Disimpan di sisi klien agar tidak mengimpor validators/auth yang menarik schema.mysql ke bundle browser.
/**
 * Memeriksa apakah URL gambar QRIS aman untuk dirender (URL internal hasil upload atau HTTPS).
 *
 * @param value URL gambar QRIS dari server atau state lokal.
 * @returns `true` bila pola URL valid dan panjangnya masih dalam batas aman.
 */
function isSafeTenantQrisUrl(
  value: string | null | undefined,
): value is string {
  if (!value) {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_QRIS_URL_LENGTH) {
    return false;
  }
  if (INTERNAL_QRIS_URL_PATTERN.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Memvalidasi file gambar QRIS sebelum diunggah ke server (format PNG/JPEG/WebP, tidak kosong,
 * dan ukuran tidak melebihi `MAX_TENANT_QRIS_BYTES`).
 *
 * @param file File gambar dari input `<input type="file">`.
 * @returns Pesan error berbahasa Indonesia jika tidak valid, atau `null` jika valid.
 */
function validateQrisFile(file: File): string | null {
  const normalizedType = file.type.trim().toLowerCase();
  if (normalizedType.length > 0) {
    if (!ALLOWED_IMAGE_MIME_TYPES.has(normalizedType)) {
      return "Format gambar QRIS harus berupa PNG, JPEG, atau WebP.";
    }
  } else if (!ALLOWED_QRIS_EXTENSION_PATTERN.test(file.name)) {
    return "Format gambar QRIS harus berupa PNG, JPEG, atau WebP.";
  }

  if (file.size === 0) {
    return "File gambar QRIS tidak boleh kosong.";
  }

  if (file.size > MAX_TENANT_QRIS_BYTES) {
    return `Ukuran file gambar QRIS maksimal ${MAX_TENANT_QRIS_MB} MB.`;
  }

  return null;
}

/**
 * Data pengaturan usaha yang sudah diserialisasi dari Server Component `/dashboard/settings`.
 */
export interface SerializedTenantSettings {
  /** ID unik tenant/usaha. */
  id: string;
  /** Nama usaha yang tampil di dashboard dan header struk. */
  name: string;
  /** Jenis usaha (mis. F&B, ritel, jasa). */
  businessType: BusinessType;
  /** Zona waktu operasional usaha. */
  timezone: TenantTimezone;
  /** Kode mata uang usaha (mis. `IDR`). */
  currency: string;
  /** Paket langganan aktif (menentukan apakah multi-cabang diizinkan). */
  plan: TenantPlan;
  /** Batas maksimal outlet aktif sesuai paket. */
  maxOutlets: number;
  /** Jumlah outlet aktif saat ini. */
  activeOutletCount: number;
  /** Penanda `true` jika tenant berada di mode paket 1 toko. */
  isSingleStorePlan: boolean;
  /** Nomor telepon/WhatsApp usaha, bila diisi. */
  phone: string | null;
  /** Alamat usaha untuk dicetak di struk, bila diisi. */
  address: string | null;
  /** URL logo usaha saat ini, atau `null` jika belum ada. */
  logoUrl: string | null;
  /** URL gambar QRIS statis usaha, atau `null` jika belum diunggah. */
  qrisImageUrl: string | null;
  /** Payload string QRIS EMVCo untuk QRIS Dinamis, atau `null` jika belum tersedia. */
  qrisPayload?: string | null;
  /** Lebar kertas printer thermal (`58` atau `80` mm). */
  receiptWidth: ReceiptWidth;
  /** Teks tambahan di bagian atas struk, bila ada. */
  receiptHeader: string | null;
  /** Teks penutup di bagian bawah struk, bila ada. */
  receiptFooter: string | null;
  /** Status aktif fitur pelacakan stok otomatis saat checkout. */
  moduleStock: boolean;
  /** Status aktif kewajiban buka/tutup shift kasir. */
  moduleShift: boolean;
}

/**
 * Props awal untuk komponen `TenantSettingsForm`.
 */
interface TenantSettingsFormProps {
  /** Data pengaturan usaha hasil render awal di server. */
  initialSettings: SerializedTenantSettings;
}

/**
 * Props untuk sakelar modul operasional (`ModuleSwitch`).
 */
interface ModuleSwitchProps {
  /** ID elemen `<button>` yang terhubung dengan `<label htmlFor>`. */
  id: string;
  /** Judul singkat modul. */
  label: string;
  /** Penjelasan singkat fungsi modul. */
  description: string;
  /** Status aktif/nonaktif sakelar saat ini. */
  checked: boolean;
  /** Callback saat sakelar ditekan pengguna. */
  onToggle: () => void;
}

/**
 * Komponen tombol switch aksesibel (`role="switch"` dan `aria-checked`)
 * untuk menyalakan atau mematikan modul opsional usaha.
 *
 * @param props Identitas label, deskripsi, nilai boolean, dan callback toggle.
 * @returns Elemen kartu switch interaktif.
 */
function ModuleSwitch({
  id,
  label,
  description,
  checked,
  onToggle,
}: ModuleSwitchProps) {
  return (
    <div className="flex min-h-[56px] items-center justify-between gap-4 rounded-xl border border-border bg-secondary/70 px-4 py-3">
      <div className="min-w-0">
        <label
          htmlFor={id}
          className="block cursor-pointer text-sm font-semibold text-foreground"
        >
          {label}
        </label>
        <p className="text-xs text-ink-secondary">{description}</p>
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={onToggle}
        className={`relative inline-flex h-8 w-14 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 ${
          checked ? "bg-primary" : "bg-control-border"
        }`}
      >
        <span
          className={`pointer-events-none inline-block h-6 w-6 transform rounded-full bg-white shadow transition ${
            checked ? "translate-x-6" : "translate-x-0.5"
          }`}
        />
      </button>
    </div>
  );
}

/**
 * Snapshot field yang ikut disimpan lewat tombol "Simpan Pengaturan" (`PATCH /api/tenant/settings`).
 * Gambar QRIS tidak masuk snapshot karena unggah/hapus QRIS langsung tersimpan ke server.
 */
interface SettingsFormSnapshot {
  name: string;
  phone: string;
  address: string;
  logoUrlInput: string;
  receiptWidth: ReceiptWidth;
  receiptHeader: string;
  receiptFooter: string;
  moduleStock: boolean;
  moduleShift: boolean;
}

/**
 * Membentuk snapshot awal dari data server sebagai acuan deteksi perubahan belum disimpan (`isDirty`).
 *
 * @param settings Pengaturan awal usaha dari server.
 * @returns Objek snapshot dengan nilai `null` dinormalisasi menjadi string kosong.
 */
function createSettingsSnapshot(
  settings: SerializedTenantSettings,
): SettingsFormSnapshot {
  return {
    name: settings.name,
    phone: settings.phone ?? "",
    address: settings.address ?? "",
    logoUrlInput: settings.logoUrl ?? "",
    receiptWidth: settings.receiptWidth,
    receiptHeader: settings.receiptHeader ?? "",
    receiptFooter: settings.receiptFooter ?? "",
    moduleStock: settings.moduleStock,
    moduleShift: settings.moduleShift,
  };
}

/**
 * Form lengkap Pengaturan Usaha yang menggabungkan profil toko, unggah/hapus logo dan QRIS,
 * pengaturan struk dengan pratinjau thermal langsung, kuota paket, dan sakelar modul.
 *
 * @param props Pengaturan awal tenant dari Server Component.
 * @returns Elemen `<form>` pengaturan usaha lengkap.
 */
export function TenantSettingsForm({
  initialSettings,
}: TenantSettingsFormProps) {
  const router = useRouter();

  const [savedValues, setSavedValues] = useState<SettingsFormSnapshot>(() =>
    createSettingsSnapshot(initialSettings),
  );
  const [name, setName] = useState(initialSettings.name);
  const [phone, setPhone] = useState(initialSettings.phone ?? "");
  const [address, setAddress] = useState(initialSettings.address ?? "");
  const [logoUrl, setLogoUrl] = useState<string | null>(initialSettings.logoUrl);
  const [logoUrlInput, setLogoUrlInput] = useState(
    initialSettings.logoUrl ?? "",
  );
  // Melacak URL gambar yang gagal dimuat (`onError`) agar bisa jatuh ke placeholder ikon.
  const [brokenLogoUrl, setBrokenLogoUrl] = useState<string | null>(null);
  const [isUploadingLogo, setIsUploadingLogo] = useState(false);
  const [isDeletingLogo, setIsDeletingLogo] = useState(false);
  const [qrisImageUrl, setQrisImageUrl] = useState(
    initialSettings.qrisImageUrl ?? "",
  );
  const [qrisPayload, setQrisPayload] = useState<string | null>(
    initialSettings.qrisPayload ?? null,
  );
  const [qrisPayloadDraft, setQrisPayloadDraft] = useState<string>(
    initialSettings.qrisPayload ?? "",
  );
  const [qrisPayloadError, setQrisPayloadError] = useState<string | null>(null);
  const [isSavingQrisPayload, setIsSavingQrisPayload] = useState<boolean>(false);
  const [brokenQrisUrl, setBrokenQrisUrl] = useState<string | null>(null);
  const [isUploadingQris, setIsUploadingQris] = useState(false);
  const [isDeletingQris, setIsDeletingQris] = useState(false);
  const [receiptWidth, setReceiptWidth] = useState<ReceiptWidth>(
    initialSettings.receiptWidth,
  );
  const [receiptHeader, setReceiptHeader] = useState(
    initialSettings.receiptHeader ?? "",
  );
  const [receiptFooter, setReceiptFooter] = useState(
    initialSettings.receiptFooter ?? "",
  );
  const [moduleStock, setModuleStock] = useState(initialSettings.moduleStock);
  const [moduleShift, setModuleShift] = useState(initialSettings.moduleShift);

  const [isSaving, setIsSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  // Referensi ke `<input type="file">` tersembunyi agar bisa dibuka dari tombol bergaya khusus.
  const logoFileInputRef = useRef<HTMLInputElement | null>(null);
  const qrisFileInputRef = useRef<HTMLInputElement | null>(null);

  // `isDirty` bernilai `true` jika ada perubahan field PATCH yang belum disimpan pengguna.
  const isDirty =
    name !== savedValues.name ||
    phone !== savedValues.phone ||
    address !== savedValues.address ||
    logoUrlInput !== savedValues.logoUrlInput ||
    receiptWidth !== savedValues.receiptWidth ||
    receiptHeader !== savedValues.receiptHeader ||
    receiptFooter !== savedValues.receiptFooter ||
    moduleStock !== savedValues.moduleStock ||
    moduleShift !== savedValues.moduleShift;

  // Tampilkan dialog konfirmasi browser saat pengguna mencoba menutup/reload tab
  // ketika masih ada perubahan pengaturan yang belum disimpan.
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

  const trimmedLogoInput = logoUrlInput.trim();
  const previewLogoUrl =
    trimmedLogoInput.length > 0 && isSafeTenantLogoUrl(trimmedLogoInput)
      ? trimmedLogoInput
      : null;
  const activePreviewLogo =
    previewLogoUrl && brokenLogoUrl !== previewLogoUrl ? previewLogoUrl : null;
  const isLogoBusy = isUploadingLogo || isDeletingLogo;
  const trimmedQrisUrl = qrisImageUrl.trim();
  const previewQrisUrl = isSafeTenantQrisUrl(trimmedQrisUrl)
    ? trimmedQrisUrl
    : null;
  const activePreviewQris =
    previewQrisUrl && brokenQrisUrl !== previewQrisUrl ? previewQrisUrl : null;
  const qrisMerchant = extractQrisMerchantInfo(qrisPayload);
  const isQrisBusy = isUploadingQris || isDeletingQris || isSavingQrisPayload;
  const remainingOutletSlots = Math.max(
    0,
    initialSettings.maxOutlets - initialSettings.activeOutletCount,
  );
  const isOutletLimitReached =
    initialSettings.isSingleStorePlan ||
    initialSettings.activeOutletCount >= initialSettings.maxOutlets;
  const quotaReachedHelperText = initialSettings.isSingleStorePlan
    ? "Mode 1 toko aktif. Hubungi admin untuk mengaktifkan paket Multi-Cabang dan menambah outlet."
    : "Kuota cabang sudah penuh. Hubungi admin untuk menambah slot cabang pada paket Anda.";

  /**
   * Mengunggah file logo usaha langsung ke `POST /api/tenant/logo` (terpisah dari tombol Simpan).
   * Setelah sukses, `savedValues.logoUrlInput` ikut disinkronkan agar form tidak dianggap kotor.
   *
   * @param event Event perubahan pada input file logo tersembunyi.
   */
  async function handleLogoFileChange(event: ChangeEvent<HTMLInputElement>) {
    const selectedFile = event.target.files?.[0];
    if (!selectedFile) {
      return;
    }

    setErrorMessage(null);
    setFieldErrors((prev) => {
      if (!prev.logoUrl) return prev;
      const next = { ...prev };
      delete next.logoUrl;
      return next;
    });

    if (
      selectedFile.type &&
      !ALLOWED_IMAGE_MIME_TYPES.has(selectedFile.type.toLowerCase())
    ) {
      setErrorMessage("Format logo harus berupa PNG, JPEG, atau WebP.");
      event.target.value = "";
      return;
    }

    if (selectedFile.size === 0) {
      setErrorMessage("File logo tidak boleh kosong.");
      event.target.value = "";
      return;
    }

    if (selectedFile.size > MAX_TENANT_LOGO_BYTES) {
      setErrorMessage(
        `Ukuran file logo maksimal ${MAX_TENANT_LOGO_KB} KB.`,
      );
      event.target.value = "";
      return;
    }

    setIsUploadingLogo(true);
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);

      const response = await fetch("/api/tenant/logo", {
        method: "POST",
        body: formData,
      });

      const payload = (await response.json().catch(() => ({}))) as {
        logoUrl?: string | null;
        error?: string;
      };

      if (!response.ok || !payload.logoUrl) {
        setErrorMessage(payload.error ?? "Gagal mengunggah logo usaha.");
        return;
      }

      const uploadedLogoUrl = payload.logoUrl;
      setLogoUrl(uploadedLogoUrl);
      setLogoUrlInput(uploadedLogoUrl);
      setSavedValues((prev) => ({ ...prev, logoUrlInput: uploadedLogoUrl }));
      setBrokenLogoUrl(null);
      toast.success("Logo usaha berhasil diunggah.");
      router.refresh();
    } catch {
      setErrorMessage("Tidak dapat terhubung ke server.");
    } finally {
      setIsUploadingLogo(false);
      // Kosongkan nilai input agar pengguna tetap bisa memilih ulang file yang sama setelah gagal/hapus.
      event.target.value = "";
    }
  }

  /**
   * Menghapus logo usaha yang tersimpan di server lewat `DELETE /api/tenant/logo`
   * dan mengosongkan snapshot `logoUrlInput`.
   */
  async function handleDeleteLogo() {
    if (isLogoBusy) {
      return;
    }

    setErrorMessage(null);
    setIsDeletingLogo(true);

    try {
      const response = await fetch("/api/tenant/logo", {
        method: "DELETE",
      });

      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
      };

      if (!response.ok) {
        setErrorMessage(payload.error ?? "Gagal menghapus logo usaha.");
        return;
      }

      setLogoUrl(null);
      setLogoUrlInput("");
      setSavedValues((prev) => ({ ...prev, logoUrlInput: "" }));
      setBrokenLogoUrl(null);
      toast.success("Logo usaha berhasil dihapus.");
      router.refresh();
    } catch {
      setErrorMessage("Tidak dapat terhubung ke server.");
    } finally {
      setIsDeletingLogo(false);
    }
  }

  /**
   * Mengunggah gambar QRIS statis ke `POST /api/tenant/qris` menggunakan `FormData`.
   * Berbeda dengan error logo yang memakai `<Alert>` inline di atas form, error QRIS
   * ditampilkan lewat `toast.error` karena section QRIS berada lebih bawah.
   *
   * @param event Event perubahan pada input file QRIS tersembunyi.
   */
  async function handleQrisFileChange(event: ChangeEvent<HTMLInputElement>) {
    const selectedFile = event.target.files?.[0];
    if (!selectedFile || isQrisBusy) {
      return;
    }

    const validationError = validateQrisFile(selectedFile);
    if (validationError) {
      toast.error(validationError);
      event.target.value = "";
      return;
    }

    setIsUploadingQris(true);
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);

      const response = await fetch("/api/tenant/qris", {
        method: "POST",
        body: formData,
      });

      const payload = (await response.json().catch(() => ({}))) as {
        qrisImageUrl?: string | null;
        settings?: { qrisPayload?: string | null };
        qrisDecodeStatus?: "decoded" | "unreadable" | "invalid_emvco";
        qrisDecodeError?: string | null;
        qrisMerchant?: QrisMerchantInfo | null;
        error?: string;
      };

      if (!response.ok || !payload.qrisImageUrl) {
        toast.error(payload.error ?? "Gagal mengunggah gambar QRIS.");
        return;
      }

      const nextPayload = payload.settings?.qrisPayload ?? null;
      setQrisImageUrl(payload.qrisImageUrl);
      setQrisPayload(nextPayload);
      setQrisPayloadDraft(nextPayload ?? "");
      setQrisPayloadError(null);
      setBrokenQrisUrl(null);

      if (payload.qrisDecodeStatus === "decoded") {
        const merchantLabel = payload.qrisMerchant?.merchantName
          ? ` (${payload.qrisMerchant.merchantName})`
          : "";
        toast.success(
          `Gambar QRIS tersimpan dan QRIS Dinamis aktif${merchantLabel}.`,
        );
      } else {
        toast.warning(
          "Gambar QRIS Statis tersimpan, namun payload QRIS Dinamis belum terbaca. Tempelkan teks payload secara manual jika diperlukan.",
        );
      }
      router.refresh();
    } catch {
      toast.error("Tidak dapat terhubung ke server.");
    } finally {
      setIsUploadingQris(false);
      // Kosongkan nilai input file agar file yang sama bisa dipilih ulang bila diperlukan.
      event.target.value = "";
    }
  }

  /**
   * Menghapus gambar QRIS statis dari server melalui `DELETE /api/tenant/qris`.
   */
  async function handleDeleteQris() {
    if (isQrisBusy) {
      return;
    }

    setIsDeletingQris(true);
    try {
      const response = await fetch("/api/tenant/qris", {
        method: "DELETE",
      });

      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
      };

      if (!response.ok) {
        toast.error(payload.error ?? "Gagal menghapus gambar QRIS.");
        return;
      }

      setQrisImageUrl("");
      setQrisPayload(null);
      setQrisPayloadDraft("");
      setQrisPayloadError(null);
      setBrokenQrisUrl(null);
      toast.success("Gambar QRIS statis berhasil dihapus.");
      router.refresh();
    } catch {
      toast.error("Tidak dapat terhubung ke server.");
    } finally {
      setIsDeletingQris(false);
    }
  }

  /**
   * Mengirim pembaruan `qrisPayload` secara langsung lewat `PATCH /api/tenant/settings`
   * tanpa mengubah snapshot form utama.
   *
   * @param normalizedPayload Payload EMVCo tervalidasi atau `null` untuk menghapus.
   */
  async function saveQrisPayloadValue(normalizedPayload: string | null) {
    setQrisPayloadError(null);
    setIsSavingQrisPayload(true);

    try {
      const response = await fetch("/api/tenant/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ qrisPayload: normalizedPayload }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        settings?: { qrisPayload?: string | null };
        error?: string;
        details?: Record<string, string[]>;
      };

      if (!response.ok) {
        setQrisPayloadError(
          payload.details?.qrisPayload?.[0] ??
            payload.error ??
            "Gagal menyimpan payload QRIS Dinamis.",
        );
        return;
      }

      const savedPayload = payload.settings
        ? (payload.settings.qrisPayload ?? null)
        : normalizedPayload;
      setQrisPayload(savedPayload);
      setQrisPayloadDraft(savedPayload ?? "");
      toast.success(
        savedPayload
          ? "Payload QRIS Dinamis disimpan."
          : "Payload QRIS Dinamis dihapus. Kasir akan memakai QRIS Statis.",
      );
      router.refresh();
    } catch {
      setQrisPayloadError("Tidak dapat terhubung ke server.");
    } finally {
      setIsSavingQrisPayload(false);
    }
  }

  /**
   * Memvalidasi teks draft payload QRIS Dinamis di sisi klien lalu menyimpannya ke server.
   */
  async function handleSaveQrisPayload() {
    if (isQrisBusy) {
      return;
    }

    const trimmed = qrisPayloadDraft.trim();
    if (trimmed.length > 0) {
      const validation = validateQrisPayload(trimmed);
      if (!validation.valid) {
        setQrisPayloadError(
          validation.error ?? "Payload QRIS EMVCo tidak valid.",
        );
        return;
      }
    }

    await saveQrisPayloadValue(trimmed === "" ? null : trimmed);
  }

  /**
   * Menghapus payload QRIS Dinamis tersimpan sehingga kasir kembali memakai QRIS Statis.
   */
  async function handleDeleteQrisPayload() {
    if (isQrisBusy) {
      return;
    }

    await saveQrisPayloadValue(null);
  }

  /**
   * Menyimpan perubahan profil usaha, URL logo manual, pengaturan struk, dan sakelar modul
   * ke `PATCH /api/tenant/settings`, lalu menyegarkan data server dan snapshot `savedValues`.
   *
   * @param event Event submit form HTML.
   */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setFieldErrors({});
    setIsSaving(true);

    try {
      const normalizedLogoUrl =
        trimmedLogoInput === "" ? null : trimmedLogoInput;
      const response = await fetch("/api/tenant/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          phone: phone.trim() === "" ? null : phone.trim(),
          address: address.trim() === "" ? null : address.trim(),
          logoUrl: normalizedLogoUrl,
          receiptWidth,
          receiptHeader:
            receiptHeader.trim() === "" ? null : receiptHeader.trim(),
          receiptFooter:
            receiptFooter.trim() === "" ? null : receiptFooter.trim(),
          moduleStock,
          moduleShift,
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        settings?: { logoUrl?: string | null };
        error?: string;
        details?: Record<string, string[]>;
      };

      if (!response.ok) {
        setErrorMessage(payload.error ?? "Gagal menyimpan pengaturan usaha.");
        if (payload.details) {
          setFieldErrors(payload.details);
        }
        return;
      }

      const savedLogoUrl = payload.settings?.logoUrl ?? normalizedLogoUrl;
      const nextLogoUrlInput = savedLogoUrl ?? "";
      setLogoUrl(savedLogoUrl);
      setLogoUrlInput(nextLogoUrlInput);
      setSavedValues({
        name,
        phone,
        address,
        logoUrlInput: nextLogoUrlInput,
        receiptWidth,
        receiptHeader,
        receiptFooter,
        moduleStock,
        moduleShift,
      });
      setBrokenLogoUrl(null);
      toast.success("Pengaturan usaha dan struk berhasil disimpan.");
      router.refresh();
    } catch {
      setErrorMessage("Tidak dapat terhubung ke server.");
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6" noValidate>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            Pengaturan Usaha
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Atur profil toko, tampilan struk kasir, serta modul operasional yang
            aktif.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 text-xs font-semibold">
          <span className="rounded-full bg-secondary px-3 py-1 text-ink-secondary">
            {BUSINESS_TYPE_LABELS[initialSettings.businessType]}
          </span>
          <span className="rounded-full bg-primary-soft px-3 py-1 text-primary">
            Zona {TIMEZONE_SHORT_LABELS[initialSettings.timezone]}
          </span>
        </div>
      </div>

      {/* Error simpan utama dan error logo ditampilkan persisten sebagai Alert inline */}
      {errorMessage ? (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          <AlertDescription className="font-medium">
            {errorMessage}
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="min-w-0 space-y-6 lg:col-span-7">
          {/* Profil Usaha */}
          <section className="rounded-2xl border border-border bg-card p-6 shadow-sm space-y-4">
            <div className="flex items-center gap-2.5 border-b border-border pb-3">
              <Store className="h-5 w-5 text-primary" />
              <h2 className="text-base font-bold text-foreground">
                Profil Usaha
              </h2>
            </div>

            <div className="space-y-3 rounded-xl border border-border bg-secondary/70 p-4">
              <div>
                <p className="text-sm font-semibold text-foreground">
                  Logo Usaha
                </p>
                <p className="text-xs text-ink-secondary">
                  Tampil di layar kasir dan bagian atas struk thermal (PNG,
                  JPEG, atau WebP, maks. {MAX_TENANT_LOGO_KB} KB).
                </p>
              </div>

              <div className="flex min-w-0 flex-wrap items-center gap-4">
                {activePreviewLogo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={activePreviewLogo}
                    alt={`Logo ${name || "Usaha"}`}
                    onError={() => setBrokenLogoUrl(activePreviewLogo)}
                    className="max-h-16 max-w-40 rounded-lg border border-border bg-card object-contain"
                  />
                ) : (
                  <div className="flex h-16 min-w-24 items-center justify-center rounded-lg border border-border bg-card px-3">
                    <div className="flex flex-col items-center justify-center gap-1 text-muted-foreground">
                      <Store className="h-6 w-6" />
                      <span className="text-[10px] font-medium">
                        Belum ada logo
                      </span>
                    </div>
                  </div>
                )}

                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <input
                    ref={logoFileInputRef}
                    id="settings-logo-file"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(event) => void handleLogoFileChange(event)}
                    disabled={isLogoBusy}
                    aria-label="Pilih file logo usaha"
                    className="sr-only"
                  />
                  <button
                    type="button"
                    disabled={isLogoBusy}
                    onClick={() => logoFileInputRef.current?.click()}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-control-border bg-card px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-secondary disabled:opacity-60"
                  >
                    {isUploadingLogo ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Mengunggah...</span>
                      </>
                    ) : (
                      <>
                        <Upload className="h-4 w-4" />
                        <span>Unggah Logo</span>
                      </>
                    )}
                  </button>

                  {logoUrl ? (
                    <button
                      type="button"
                      disabled={isLogoBusy}
                      onClick={() => void handleDeleteLogo()}
                      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-rose-200 bg-card px-4 py-2 text-sm font-semibold text-rose-700 transition hover:bg-rose-50 disabled:opacity-60"
                    >
                      {isDeletingLogo ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          <span>Menghapus...</span>
                        </>
                      ) : (
                        <>
                          <Trash2 className="h-4 w-4" />
                          <span>Hapus Logo</span>
                        </>
                      )}
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="settings-logo-url"
                  className="block text-sm font-medium text-ink-secondary"
                >
                  URL Logo (HTTPS)
                </label>
                <input
                  id="settings-logo-url"
                  type="text"
                  value={logoUrlInput}
                  onChange={(event) => {
                    setLogoUrlInput(event.target.value);
                    setBrokenLogoUrl(null);
                  }}
                  placeholder="https://contoh.com/logo.png"
                  className="block w-full min-h-[48px] rounded-xl border border-control-border bg-card px-4 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
                <p className="text-xs text-muted-foreground">
                  Opsional. Terisi otomatis saat mengunggah file logo. Kosongkan
                  lalu simpan untuk melepas logo.
                </p>
                {fieldErrors.logoUrl?.[0] ? (
                  <p className="text-xs text-rose-600">
                    {fieldErrors.logoUrl[0]}
                  </p>
                ) : null}
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="settings-name"
                className="block text-sm font-medium text-ink-secondary"
              >
                Nama Usaha
              </label>
              <input
                id="settings-name"
                type="text"
                required
                value={name}
                onChange={(event) => setName(event.target.value)}
                className="block w-full min-h-[48px] rounded-xl border border-control-border bg-card px-4 text-base text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
              {fieldErrors.name?.[0] ? (
                <p className="text-xs text-rose-600">{fieldErrors.name[0]}</p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="settings-phone"
                className="block text-sm font-medium text-ink-secondary"
              >
                Nomor Telepon / WhatsApp
              </label>
              <input
                id="settings-phone"
                type="tel"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                placeholder="0812-3456-7890"
                className="block w-full min-h-[48px] rounded-xl border border-control-border bg-card px-4 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
              {fieldErrors.phone?.[0] ? (
                <p className="text-xs text-rose-600">{fieldErrors.phone[0]}</p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="settings-address"
                className="block text-sm font-medium text-ink-secondary"
              >
                Alamat Usaha
              </label>
              <textarea
                id="settings-address"
                rows={3}
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                placeholder="Jl. Merdeka No. 10, Jakarta"
                className="block w-full rounded-xl border border-control-border bg-card px-4 py-3 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
              {fieldErrors.address?.[0] ? (
                <p className="text-xs text-rose-600">
                  {fieldErrors.address[0]}
                </p>
              ) : null}
            </div>
          </section>

          {/* QRIS */}
          <section
            aria-labelledby="settings-qris-heading"
            className="min-w-0 space-y-4 rounded-2xl border border-border bg-card p-6 shadow-sm"
          >
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <QrCode
                  strokeWidth={1.75}
                  className="size-5 shrink-0 text-primary"
                  aria-hidden="true"
                />
                <h2
                  id="settings-qris-heading"
                  className="text-base font-bold text-foreground"
                >
                  QRIS
                </h2>
              </div>
              {qrisPayload && qrisMerchant ? (
                <Badge variant="success">QRIS Dinamis Aktif</Badge>
              ) : trimmedQrisUrl ? (
                <Badge variant="secondary">QRIS Statis</Badge>
              ) : null}
            </div>

            {qrisPayload && qrisMerchant && qrisMerchant.merchantName ? (
              <p className="text-xs text-ink-secondary">
                Merchant:{" "}
                <span className="font-semibold text-foreground">
                  {qrisMerchant.merchantName}
                </span>
                {qrisMerchant.merchantCity
                  ? `, ${qrisMerchant.merchantCity}`
                  : null}
              </p>
            ) : null}

            <div className="flex min-w-0 flex-col gap-4 sm:flex-row sm:items-start">
              <div className="flex aspect-square w-36 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-white p-2">
                {activePreviewQris ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={activePreviewQris}
                    alt={`QRIS Statis ${name || "Usaha"}`}
                    width={128}
                    height={128}
                    onError={() => setBrokenQrisUrl(activePreviewQris)}
                    className="h-full w-full object-contain"
                  />
                ) : (
                  <div className="flex flex-col items-center justify-center gap-1.5 text-center text-muted-foreground">
                    <QrCode
                      strokeWidth={1.75}
                      className="size-8"
                      aria-hidden="true"
                    />
                    <span className="text-xs font-medium">Belum ada QRIS</span>
                  </div>
                )}
              </div>

              <div className="flex min-w-0 flex-1 flex-col gap-3">
                <p className="text-xs leading-relaxed text-ink-secondary">
                  Tampil otomatis di layar Kasir saat metode bayar QRIS dipilih.
                  Gambar dioptimasi agar tetap tajam saat dipindai (PNG, JPEG,
                  atau WebP, maks. {MAX_TENANT_QRIS_MB} MB).
                </p>

                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <input
                    ref={qrisFileInputRef}
                    id="tenant-qris-file"
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(event) => void handleQrisFileChange(event)}
                    disabled={isQrisBusy}
                    aria-label="Pilih file gambar QRIS statis"
                    className="sr-only"
                  />
                  <button
                    type="button"
                    disabled={isQrisBusy}
                    onClick={() => qrisFileInputRef.current?.click()}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-control-border bg-card px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-60"
                  >
                    {isUploadingQris ? (
                      <>
                        <Loader2
                          strokeWidth={1.75}
                          className="size-4 shrink-0 animate-spin"
                          aria-hidden="true"
                        />
                        <span>Mengunggah...</span>
                      </>
                    ) : (
                      <>
                        <Upload
                          strokeWidth={1.75}
                          className="size-4 shrink-0"
                          aria-hidden="true"
                        />
                        <span>
                          {trimmedQrisUrl ? "Ganti QRIS" : "Unggah QRIS"}
                        </span>
                      </>
                    )}
                  </button>

                  {trimmedQrisUrl ? (
                    <button
                      type="button"
                      disabled={isQrisBusy}
                      onClick={() => void handleDeleteQris()}
                      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-rose-200 bg-card px-4 py-2 text-sm font-semibold text-rose-700 transition hover:bg-rose-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:ring-offset-2 disabled:opacity-60"
                    >
                      {isDeletingQris ? (
                        <>
                          <Loader2
                            strokeWidth={1.75}
                            className="size-4 shrink-0 animate-spin"
                            aria-hidden="true"
                          />
                          <span>Menghapus...</span>
                        </>
                      ) : (
                        <>
                          <Trash2
                            strokeWidth={1.75}
                            className="size-4 shrink-0"
                            aria-hidden="true"
                          />
                          <span>Hapus</span>
                        </>
                      )}
                    </button>
                  ) : null}
                </div>
              </div>
            </div>

            <details className="rounded-xl border border-border bg-muted/30 p-3.5">
              <summary className="min-h-11 cursor-pointer rounded-lg py-2.5 text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2">
                Payload QRIS Dinamis (Opsional)
              </summary>
              <div className="mt-2 space-y-3">
                <p className="text-xs leading-relaxed text-ink-secondary">
                  Terisi otomatis saat Anda mengunggah gambar QRIS yang terbaca.
                  Anda juga bisa menempelkan teks payload EMVCo (diawali
                  000201...) secara manual.
                </p>
                <div className="space-y-1.5">
                  <label
                    htmlFor="qris-payload"
                    className="block text-sm font-medium text-ink-secondary"
                  >
                    Teks Payload EMVCo
                  </label>
                  <textarea
                    id="qris-payload"
                    rows={3}
                    maxLength={MAX_QRIS_PAYLOAD_LENGTH}
                    value={qrisPayloadDraft}
                    onChange={(event) => {
                      setQrisPayloadDraft(event.target.value);
                      if (qrisPayloadError) {
                        setQrisPayloadError(null);
                      }
                    }}
                    disabled={isQrisBusy}
                    placeholder="000201010211..."
                    aria-invalid={qrisPayloadError ? true : undefined}
                    aria-describedby={
                      qrisPayloadError ? "qris-payload-error" : undefined
                    }
                    className="block w-full rounded-xl border border-control-border bg-card px-3.5 py-2.5 font-mono text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 disabled:opacity-60"
                  />
                  {qrisPayloadError ? (
                    <p
                      id="qris-payload-error"
                      role="alert"
                      className="text-xs text-destructive"
                    >
                      {qrisPayloadError}
                    </p>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={
                      isQrisBusy ||
                      qrisPayloadDraft.trim() === (qrisPayload ?? "")
                    }
                    onClick={() => void handleSaveQrisPayload()}
                    className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-control-border bg-card px-4 py-2 text-sm font-semibold text-foreground transition hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:opacity-60"
                  >
                    {isSavingQrisPayload ? (
                      <>
                        <Loader2
                          strokeWidth={1.75}
                          className="size-4 shrink-0 animate-spin"
                          aria-hidden="true"
                        />
                        <span>Menyimpan...</span>
                      </>
                    ) : (
                      <span>Simpan Payload</span>
                    )}
                  </button>
                  {qrisPayload ? (
                    <button
                      type="button"
                      disabled={isQrisBusy}
                      onClick={() => void handleDeleteQrisPayload()}
                      className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-destructive/30 bg-card px-4 py-2 text-sm font-semibold text-destructive transition hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive focus-visible:ring-offset-2 disabled:opacity-60"
                    >
                      <Trash2
                        strokeWidth={1.75}
                        className="size-4 shrink-0"
                        aria-hidden="true"
                      />
                      <span>Hapus Payload</span>
                    </button>
                  ) : null}
                </div>
              </div>
            </details>
          </section>

          {/* Pengaturan Struk */}
          <section className="rounded-2xl border border-border bg-card p-6 shadow-sm space-y-4">
            <div className="flex items-center gap-2.5 border-b border-border pb-3">
              <Receipt className="h-5 w-5 text-primary" />
              <h2 className="text-base font-bold text-foreground">
                Pengaturan Struk Kasir
              </h2>
            </div>

            <div className="space-y-2">
              <span className="block text-sm font-medium text-ink-secondary">
                Lebar Kertas Thermal
              </span>
              <div className="grid grid-cols-2 gap-3">
                {([58, 80] as const).map((widthOption) => {
                  const selected = receiptWidth === widthOption;
                  return (
                    <button
                      key={widthOption}
                      type="button"
                      onClick={() => setReceiptWidth(widthOption)}
                      className={`flex min-h-[52px] flex-col items-center justify-center rounded-xl border px-4 py-2.5 text-center transition ${
                        selected
                          ? "border-primary bg-primary-soft text-primary ring-1 ring-primary"
                          : "border-border bg-card text-ink-secondary hover:bg-secondary"
                      }`}
                    >
                      <span className="text-sm font-bold">
                        {widthOption} mm
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {widthOption === 58
                          ? "Printer Bluetooth mini"
                          : "Printer kasir meja"}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="settings-receipt-header"
                className="block text-sm font-medium text-ink-secondary"
              >
                Header Struk (Opsional)
              </label>
              <textarea
                id="settings-receipt-header"
                rows={2}
                value={receiptHeader}
                onChange={(event) => setReceiptHeader(event.target.value)}
                placeholder="Contoh: Buka Setiap Hari 08.00 - 21.00"
                className="block w-full rounded-xl border border-control-border bg-card px-4 py-2.5 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
              {fieldErrors.receiptHeader?.[0] ? (
                <p className="text-xs text-rose-600">
                  {fieldErrors.receiptHeader[0]}
                </p>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="settings-receipt-footer"
                className="block text-sm font-medium text-ink-secondary"
              >
                Footer Struk (Opsional)
              </label>
              <textarea
                id="settings-receipt-footer"
                rows={2}
                value={receiptFooter}
                onChange={(event) => setReceiptFooter(event.target.value)}
                placeholder="Contoh: Terima kasih sudah berbelanja!"
                className="block w-full rounded-xl border border-control-border bg-card px-4 py-2.5 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
              {fieldErrors.receiptFooter?.[0] ? (
                <p className="text-xs text-rose-600">
                  {fieldErrors.receiptFooter[0]}
                </p>
              ) : null}
            </div>

            <ThermalPrinterSettingsCard
              receiptWidth={receiptWidth}
              tenantName={name}
              logoUrl={activePreviewLogo}
            />
          </section>
        </div>

        <div className="space-y-6 lg:col-span-5">
          {/* Paket & Cabang (informasi kuota hanya-baca dari server) */}
          <section
            aria-labelledby="settings-plan-heading"
            className="space-y-4 rounded-xl border border-border bg-card p-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <Building2 className="h-5 w-5 shrink-0 text-primary" />
                <h2
                  id="settings-plan-heading"
                  className="text-base font-bold text-foreground"
                >
                  Paket &amp; Cabang
                </h2>
              </div>
              <Badge
                variant={initialSettings.isSingleStorePlan ? "info" : "success"}
              >
                {TENANT_PLAN_LABELS[initialSettings.plan]}
              </Badge>
            </div>

            <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-xl border border-border bg-secondary/70 px-4 py-3">
              <span className="text-sm font-medium text-ink-secondary">
                Kuota Outlet Aktif
              </span>
              <span className="text-sm font-bold text-foreground tabular-nums">
                {initialSettings.activeOutletCount} /{" "}
                {initialSettings.maxOutlets} toko aktif
              </span>
            </div>

            {isOutletLimitReached ? (
              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled
                  aria-describedby="settings-plan-helper"
                  className="inline-flex min-h-11 w-full cursor-not-allowed items-center justify-center gap-2 rounded-xl border border-border bg-secondary px-4 py-2.5 text-sm font-semibold text-ink-secondary"
                >
                  <Lock className="size-4 shrink-0" strokeWidth={1.75} />
                  <span>Tambah Cabang</span>
                </button>
                <p
                  id="settings-plan-helper"
                  className="text-xs leading-relaxed text-muted-foreground"
                >
                  {quotaReachedHelperText}
                </p>
              </div>
            ) : (
              <p className="text-xs leading-relaxed text-ink-secondary">
                Kuota multi-cabang tersedia ({remainingOutletSlots} slot cabang
                tersisa).
              </p>
            )}
          </section>

          {/* Modul Fitur */}
          <section className="rounded-2xl border border-border bg-card p-6 shadow-sm space-y-3">
            <div className="flex items-center gap-2.5 border-b border-border pb-3">
              <Sliders className="h-5 w-5 text-primary" />
              <h2 className="text-base font-bold text-foreground">
                Modul Operasional
              </h2>
            </div>

            <ModuleSwitch
              id="module-stock"
              label="Modul Stok"
              description="Pantau saldo stok barang dan mutasi stok keluar-masuk."
              checked={moduleStock}
              onToggle={() => setModuleStock((prev) => !prev)}
            />
            <ModuleSwitch
              id="module-shift"
              label="Modul Shift Kasir"
              description="Wajibkan buka/tutup shift dan hitung selisih kas laci."
              checked={moduleShift}
              onToggle={() => setModuleShift((prev) => !prev)}
            />
          </section>

          {/* Pratinjau Struk */}
          <section className="rounded-2xl border border-border bg-card p-6 shadow-sm">
            <h2 className="text-sm font-bold uppercase tracking-wide text-muted-foreground">
              Pratinjau Struk ({receiptWidth} mm)
            </h2>
            <div className="mt-4 flex justify-center rounded-xl bg-secondary p-4">
              <div
                className={`rounded-lg border border-dashed border-slate-300 bg-white p-4 font-mono text-xs text-slate-800 shadow-xs transition-all ${
                  receiptWidth === 58 ? "w-56" : "w-72"
                }`}
              >
                <div className="text-center space-y-1 border-b border-dashed border-slate-300 pb-2">
                  {activePreviewLogo ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={activePreviewLogo}
                      alt={`Logo ${name || "Usaha"}`}
                      onError={() => setBrokenLogoUrl(activePreviewLogo)}
                      className="mx-auto mb-1.5 max-h-12 max-w-[140px] object-contain grayscale"
                    />
                  ) : null}
                  <p className="text-sm font-bold">{name || "Nama Usaha"}</p>
                  {address ? <p className="text-[11px]">{address}</p> : null}
                  {phone ? <p className="text-[11px]">Telp: {phone}</p> : null}
                  {receiptHeader ? (
                    <p className="pt-1 text-[11px] text-slate-600">
                      {receiptHeader}
                    </p>
                  ) : null}
                </div>
                <div className="my-2 space-y-1 border-b border-dashed border-slate-300 pb-2 text-[11px]">
                  <div className="flex justify-between">
                    <span>Contoh Produk x1</span>
                    <span>Rp15.000</span>
                  </div>
                  <div className="flex justify-between font-bold">
                    <span>TOTAL</span>
                    <span>Rp15.000</span>
                  </div>
                </div>
                <p className="text-center text-[11px] text-slate-600">
                  {receiptFooter || "Terima kasih atas kunjungan Anda"}
                </p>
              </div>
            </div>
          </section>
        </div>
      </div>

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={isSaving}
          className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-primary px-6 py-3 text-base font-semibold text-primary-foreground shadow-sm transition hover:bg-primary-hover disabled:opacity-60 sm:w-auto"
        >
          {isSaving ? (
            <>
              <Loader2 className="h-5 w-5 animate-spin" />
              <span>Menyimpan Pengaturan...</span>
            </>
          ) : (
            <>
              <Save className="h-5 w-5" />
              <span>Simpan Pengaturan</span>
            </>
          )}
        </button>
      </div>
    </form>
  );
}