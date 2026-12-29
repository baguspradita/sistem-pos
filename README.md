# bagitaPOS

Aplikasi kasir (Point of Sale) dan back-office untuk UMKM Indonesia. Mendukung **mode 1 toko (`SINGLE_TENANT_MODE=true`)** untuk instalasi privat maupun **mode multi-outlet/SaaS (`SINGLE_TENANT_MODE=false`)** dalam satu codebase.

## Teknologi Utama

- **Framework:** Next.js 16 (App Router) & React 19
- **Bahasa:** TypeScript 5
- **UI:** Tailwind CSS v4 + shadcn/ui (Radix UI, Lucide Icons)
- **Database & ORM:** MySQL 8 + Drizzle ORM (`mysql2`, `drizzle-kit`)
- **Validasi:** Zod v4
- **Pengolahan Gambar & Storage:** Sharp + driver `local` / S3-compatible (`@aws-sdk/client-s3`)
- **Pengujian:** Vitest 5

## Struktur Folder

```text
src/
  app/            Route halaman (login, register, pos, dashboard) & API routes
  components/     Komponen UI (auth, dashboard, pos, ui)
  services/       Logika bisnis (auth, checkout, shift, stock, report, dll.)
  repositories/   Akses data terstruktur ke MySQL via Drizzle ORM
  db/             Koneksi pool MySQL dan skema tabel (schema.mysql.ts)
  lib/            Utilitas inti (auth, config, storage, validators, money)
drizzle/          File migrasi SQL Drizzle
scripts/          Skrip CLI operasional (seed, fresh DB, storage check/cleanup)
tests/            Suite pengujian otomatis Vitest
docs/             Dokumentasi teknis, akun demo, panduan deployment, arsip brand
```

## Prasyarat & Instalasi Lokal

Prasyarat:
- Node.js (LTS terbaru) & npm
- MySQL 8 berjalan secara lokal atau dapat diakses lewat jaringan

Langkah instalasi:

1. Pasang dependensi:

   ```bash
   npm install
   ```

2. Salin `.env.example` menjadi `.env`:

   ```bash
   cp .env.example .env
   ```

   Di PowerShell:

   ```powershell
   Copy-Item .env.example .env
   ```

3. Sesuaikan variabel lingkungan di `.env` (jangan pernah commit `.env` ke repositori).

### Variabel Lingkungan Utama

| Variabel | Wajib | Keterangan |
|---|---|---|
| `DATABASE_URL` | Ya | URI koneksi MySQL (format `mysql://user:pass@host:3306/nama_db`). |
| `AUTH_SECRET` | Ya | Secret acak 64 karakter heksadesimal untuk penandatanganan sesi/token. |
| `SINGLE_TENANT_MODE` | Tidak | `true` mengunci registrasi publik `/register` setelah toko/pemilik pertama dibuat (mode 1 toko). Default `false` (multi-outlet/SaaS). |
| `SESSION_COOKIE_SECURE` | Tidak | Paksa flag `Secure` pada cookie sesi (`true`/`false`). Default mengikuti `NODE_ENV=production`; set `false` hanya untuk HTTP lokal/LAN tanpa HTTPS. |
| `DB_POOL_LIMIT` | Tidak | Batas pool koneksi MySQL (`1` sampai `100`, default `10`). |
| `APP_ORIGIN` | Tidak | Origin kanonikal aplikasi untuk verifikasi CSRF/origin di belakang reverse proxy (contoh: `https://kasir.tokoanda.id`). |
| `NEXT_PUBLIC_APP_NAME` | Tidak | Nama merek yang tampil di UI (default `bagitaPOS`). |
| `NEXT_PUBLIC_APP_TAGLINE` | Tidak | Slogan singkat aplikasi (default `Sistem Kasir & Operasional UMKM`). |
| `STORAGE_DRIVER` | Tidak | Driver penyimpanan gambar: `local` (default) atau `s3`. |
| `STORAGE_LOCAL_DIR` | Tidak | Direktori akar penyimpanan lokal saat `STORAGE_DRIVER=local` (default `./storage`). |
| `TENANT_LOGO_DIR` | Tidak | Override direktori lokal untuk logo struk toko (default `./storage/logos`). |
| `IMAGE_AUTO_OPTIMIZE` | Tidak | Optimasi gambar otomatis di server dengan Sharp ke WebP & hapus EXIF (default `true`). |

Untuk variabel S3-compatible (`S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `S3_KEY_PREFIX`, `S3_PUBLIC_BASE_URL`), lihat bagian **Penyimpanan Gambar** di bawah dan komentar pada `.env.example`.

## Database & Seeder

Jalankan migrasi skema MySQL:

```bash
npx drizzle-kit migrate
```

Isi data demo lokal (akun, kategori, produk, metode bayar, dan contoh transaksi):

```bash
npm run db:seed
```

Daftar akun demo dapat dilihat pada [`docs/demo-accounts.md`](docs/demo-accounts.md).

Hapus dan buat ulang database dari nol (khusus development/staging):

```bash
npm run db:fresh -- --confirm --seed
```

Opsi `--confirm` wajib diberikan sebagai pengaman, dan `--seed` opsional untuk langsung mengisi data demo setelah migrasi selesai.

Skrip pemeliharaan operasional:
- `npm run db:cleanup-auth`: membersihkan sesi (`user_sessions`) dan percobaan login (`login_attempts`) kedaluwarsa (default mode dry-run; tambahkan `-- --apply` untuk menghapus).
- `npm run db:backup`: membuat cadangan database MySQL ke folder `backups/` menggunakan `mysqldump` (`--single-transaction --routines --triggers`, password diteruskan lewat `MYSQL_PWD`).

Skrip Drizzle tambahan yang tersedia di `package.json`:
- `npm run db:generate`: membuat file migrasi baru dari perubahan skema.
- `npm run db:migrate`: alias `drizzle-kit migrate`.
- `npm run db:push`: mendorong skema langsung tanpa file migrasi (khusus dev lokal).

## Penyimpanan Gambar

Aplikasi mendukung logo toko (maks 512 KB) dan foto produk katalog (maks 2 MB) dengan dua pilihan driver:

- **`STORAGE_DRIVER=local` (default):** menyimpan berkas di disk lokal (`STORAGE_LOCAL_DIR`, default `./storage`) tanpa memerlukan kredensial object storage.
- **`STORAGE_DRIVER=s3`:** mendukung penyimpanan S3-compatible seperti **Backblaze B2**, **Cloudflare R2**, **MinIO**, atau **AWS S3**.
  - Wajib isi `S3_BUCKET`, `S3_ACCESS_KEY_ID`, dan `S3_SECRET_ACCESS_KEY`.
  - Isi `S3_ENDPOINT` dan `S3_REGION` sesuai provider (contoh Cloudflare R2: `S3_REGION=auto`, Backblaze B2 / MinIO: sesuaikan endpoint S3-compatible masing-masing).
  - Kosongkan `S3_PUBLIC_BASE_URL` agar bucket tetap privat dan gambar dilayani lewat proxy terautentikasi (`/api/tenant/logo` dan `/api/items/[id]/image`). Isi dengan URL CDN `https://` hanya bila memakai custom domain publik.

Panduan operasional storage:

```bash
# Cek konfigurasi, konektivitas baca/tulis/hapus, dan optimasi Sharp
npm run check:storage

# Pindai objek orphan (mode dry-run aman secara default)
npm run cleanup:storage

# Hapus objek orphan yang melewati ambang umur
npm run cleanup:storage -- --apply --min-age-minutes=60
```

Skrip migrasi foto menu statis ke object storage tersedia melalui `npm run migrate:item-images`.

Referensi arsitektur Cloudflare R2 tersedia di [`docs/CLOUDFLARE_R2_BEST_PRACTICE.md`](docs/CLOUDFLARE_R2_BEST_PRACTICE.md).

## Verifikasi & Build

```bash
# Menjalankan server development (http://localhost:3000)
npm run dev

# Pemeriksaan lint ESLint
npm run lint

# Pemeriksaan tipe TypeScript tanpa output kompilasi
npx tsc --noEmit

# Menjalankan seluruh test suite Vitest
npm test

# Build produksi dan jalankan server produksi
npm run build
npm start
```

Catatan: suite pengujian Vitest (`vitest.config.mts`) otomatis memaksa `SINGLE_TENANT_MODE=false` dan `STORAGE_DRIVER=local` agar pengujian tetap deterministik dan tidak menyentuh storage produksi di `.env`.

## Endpoint Monitoring

- `GET /api/health`: endpoint health check publik (`Cache-Control: no-store`) yang memverifikasi kesiapan aplikasi dan konektivitas MySQL (`SELECT 1`, batas waktu 3 detik) tanpa membocorkan detail koneksi.

## Aset & Arsip Logo Master

- Berkas master beresolusi tinggi disimpan di [`docs/brand/logo-bagita-pos-master.png`](docs/brand/logo-bagita-pos-master.png) (di luar `public/` agar tidak ikut dipublikasikan ke web).
- Aset web siap pakai berada di `public/logo-bagita-pos.png`, `public/logo-bagita-pos-light.png`, `public/icon-bagita.png`, serta favicon `src/app/icon.png`.

## Dokumentasi Lainnya

- [`docs/demo-accounts.md`](docs/demo-accounts.md): informasi akun demo lokal.
- [`docs/PANDUAN_JUAL_PUTUS.md`](docs/PANDUAN_JUAL_PUTUS.md): panduan instalasi mode satu toko/jual putus.
- [`docs/CLOUDFLARE_R2_BEST_PRACTICE.md`](docs/CLOUDFLARE_R2_BEST_PRACTICE.md): praktik terbaik object storage Cloudflare R2.
