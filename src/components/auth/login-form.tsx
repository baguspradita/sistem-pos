/**
 * @file login-form.tsx
 * Form masuk pengguna (Client Component) pada alur autentikasi Next.js 16 App Router.
 *
 * Mengapa memakai directive `"use client"`?
 * Karena komponen ini menggunakan state React (`useState`), efek timer hitung mundur
 * (`useEffect`), event handler browser (`onSubmit`, `onChange`, `onClick`), dan navigasi
 * sisi klien (`useRouter`).
 *
 * Fitur utama:
 * - Pengiriman kredensial via `POST /api/auth/login`.
 * - Penanganan batas percobaan (rate limit HTTP `429`) lengkap dengan countdown `MM:SS`.
 * - Tombol lihat/sembunyikan kata sandi yang ramah aksesibilitas (`aria-label` & `aria-pressed`).
 * - Perlindungan double-submit lewat state `isSubmitting`.
 */
"use client";

import { AlertCircle, Eye, EyeOff, Loader2, LogIn } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";

/**
 * Bentuk respons error JSON dari endpoint `/api/auth/login`.
 */
interface ApiErrorPayload {
  /** Pesan error utama yang siap ditampilkan kepada pengguna. */
  error?: string;
  /** Sisa waktu tunggu dalam detik saat server mengembalikan status HTTP `429` (rate limit). */
  retryAfterSeconds?: number;
}

/**
 * Memformat jumlah detik tersisa menjadi teks `MM:SS` (misalnya `95` menjadi `"01:35"`).
 * `padStart(2, "0")` memastikan angka satu digit tetap diberi nol di depan.
 *
 * @param totalSeconds Sisa waktu tunggu dalam satuan detik.
 * @returns String countdown berformat `MM:SS`.
 */
function formatCountdown(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Komponen form login interaktif.
 *
 * @param props Properti yang diteruskan dari Server Component `LoginPage`.
 * @param props.registrationOpen Menentukan apakah tautan pendaftaran usaha baru ditampilkan.
 */
export function LoginForm({
  registrationOpen = true,
}: {
  registrationOpen?: boolean;
}) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // Menyimpan sisa detik blokir rate limit; saat > 0, tombol Masuk dinonaktifkan sementara.
  const [retrySeconds, setRetrySeconds] = useState<number>(0);

  // Timer hitung mundur rate limit: berkurang 1 detik setiap 1000 ms hingga menyentuh 0.
  useEffect(() => {
    if (retrySeconds <= 0) {
      return;
    }

    const timerId = window.setInterval(() => {
      // Memakai updater fungsional agar selalu membaca nilai `previous` terbaru tanpa closure usang.
      setRetrySeconds((previous) => (previous <= 1 ? 0 : previous - 1));
    }, 1000);

    // Bersihkan interval saat nilai berubah atau komponen unmount agar tidak terjadi kebocoran timer.
    return () => window.clearInterval(timerId);
  }, [retrySeconds]);

  /**
   * Menangani pengiriman form login ke API server.
   *
   * @param event Event submit form HTML.
   */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    // Cegah perilaku reload halaman bawaan form HTML agar proses berjalan via `fetch`.
    event.preventDefault();
    setErrorMessage(null);
    setIsSubmitting(true);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });

      // Gunakan `.catch(() => ({}))` agar tetap aman jika respons error dari server bukan JSON valid.
      const payload = (await response.json().catch(() => ({}))) as ApiErrorPayload;

      if (!response.ok) {
        // HTTP 429 (Too Many Requests): aktifkan countdown sesuai `retryAfterSeconds` dari backend.
        if (response.status === 429 && typeof payload.retryAfterSeconds === "number") {
          setRetrySeconds(payload.retryAfterSeconds);
        }
        setErrorMessage(
          payload.error ?? "Gagal masuk. Periksa kembali email dan kata sandi.",
        );
        return;
      }

      // Pindah ke dasbor, lalu `router.refresh()` agar Server Component membaca ulang cookie sesi baru.
      router.push("/dashboard");
      router.refresh();
    } catch {
      setErrorMessage(
        "Tidak dapat terhubung ke server. Periksa koneksi internet Anda.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    /* `noValidate` menonaktifkan tooltip bawaan browser agar semua pesan error tampil lewat komponen `<Alert />` */
    <form onSubmit={handleSubmit} className="space-y-5" noValidate>
      {/* Tampilkan kotak pesan error hanya ketika `errorMessage` terisi */}
      {errorMessage ? (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
          <AlertDescription className="space-y-1 [&_p:not(:last-child)]:mb-0">
            <p className="font-medium">{errorMessage}</p>
            {/* Tampilkan timer hitung mundur tambahan ketika pengguna terkena rate limit */}
            {retrySeconds > 0 ? (
              <p className="text-xs text-rose-800">
                Silakan tunggu{" "}
                <span className="font-mono font-semibold">
                  {formatCountdown(retrySeconds)}
                </span>{" "}
                sebelum mencoba masuk lagi.
              </p>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="space-y-1.5">
        <label
          htmlFor="login-email"
          className="block text-sm font-medium text-ink-secondary"
        >
          Email
        </label>
        <input
          id="login-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="pemilik@usahaku.id"
          className="block w-full min-h-[48px] rounded-xl border border-control-border bg-card px-4 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="login-password"
          className="block text-sm font-medium text-ink-secondary"
        >
          Kata Sandi
        </label>
        <div className="relative">
          {/* Ubah `type` antara `"password"` dan `"text"` sesuai state `showPassword` */}
          <input
            id="login-password"
            name="password"
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Masukkan kata sandi"
            className="block w-full min-h-12 rounded-xl border border-control-border bg-card pl-4 pr-12 text-base text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
          {/* Tombol ikon mata untuk melihat/menyembunyikan sandi; `type="button"` agar tidak ikut men-submit form */}
          <button
            type="button"
            onClick={() => setShowPassword((prev) => !prev)}
            aria-label={showPassword ? "Sembunyikan kata sandi" : "Tampilkan kata sandi"}
            aria-pressed={showPassword}
            className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {showPassword ? (
              <EyeOff className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
            ) : (
              <Eye className="h-5 w-5" strokeWidth={1.75} aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Nonaktifkan tombol selama request berlangsung atau masa tunggu rate limit belum habis */}
      <button
        type="submit"
        disabled={isSubmitting || retrySeconds > 0}
        className="flex w-full min-h-12 items-center justify-center gap-2 rounded-xl bg-primary px-5 py-3 text-base font-semibold text-primary-foreground transition hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-secondary disabled:text-muted-foreground"
      >
        {isSubmitting ? (
          <>
            <Loader2 className="h-5 w-5 animate-spin" />
            <span>Memproses...</span>
          </>
        ) : (
          <>
            <LogIn className="h-5 w-5" />
            <span>Masuk</span>
          </>
        )}
      </button>

      {/* Tautan pendaftaran hanya muncul bila mode sistem masih membuka usaha baru */}
      {registrationOpen ? (
        <p className="text-center text-sm text-ink-secondary">
          Belum punya akun usaha?{" "}
          <Link
            href="/register"
            className="font-semibold text-primary underline-offset-4 hover:text-primary-hover hover:underline"
          >
            Daftar usaha baru
          </Link>
        </p>
      ) : null}
    </form>
  );
}