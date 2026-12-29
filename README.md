<p align="center">
  <img src="public/logo-bagita-pos.png" alt="bagitaPOS" width="240" />
</p>

<p align="center">
  Aplikasi kasir (Point of Sale) dan back-office untuk UMKM Indonesia.<br />
  Mendukung instalasi privat satu toko (<code>SINGLE_TENANT_MODE=true</code>) maupun multi-outlet/SaaS (<code>SINGLE_TENANT_MODE=false</code>) dalam satu codebase.
</p>

---

## Fitur Utama

- **Kasir (POS) Responsif:** pencarian nama/SKU/barcode (`F2`, `/`, `Ctrl+K`), pintasan bayar (`F4`), dukungan kuantitas desimal, dan cetak struk thermal `58mm` / `80mm`.
- **QRIS Dinamis EMVCo Lokal:** konversi otomatis kode QRIS Statis milik toko menjadi QRIS Dinamis sesuai nominal transaksi (tag `01=12`, tag `54`, dan CRC-16/CCITT-FALSE tag `63`) tanpa biaya payment gateway, lengkap dengan auto-decode saat unggah gambar dan *fallback* aman ke QRIS Statis.
- **Katalog & Auto-SKU:** pengelolaan item, kategori, satuan, riwayat perubahan harga, foto menu WebP, serta pembuatan SKU otomatis berbasis prefix kategori yang terkunci atomik di database.
- **Manajemen Stok & Shift:** mutasi barang masuk (`purchase_in`) dan penyesuaian (`adjustment`) berbasis buku besar (*append-only* `stock_ledger`), plus buka/tutup shift dengan perhitungan selisih kas.
- **Laporan, Void, & Audit:** laporan omzet, tren harian, metode bayar, item/kategori, dan rekap shift; pembatalan transaksi (*void*) khusus pemilik dengan pengembalian stok otomatis; serta log aktivitas lengkap dengan *diff* sebelum/sesudah.
- **Keamanan & RBAC:** peran `owner` (Pemilik) dan `cashier` (Kasir), cookie sesi `HttpOnly` + `user_sessions`, rate-limit login, proteksi CSRF *same-origin*, penguncian transaksi MySQL (`FOR UPDATE`), dan idempotensi checkout.
- **Penyimpanan Media Hibrida:** mendukung disk lokal (`STORAGE_DRIVER=local`) maupun object storage S3-compatible (`STORAGE_DRIVER=s3`: Backblaze B2, Cloudflare R2, MinIO, AWS S3) dengan optimasi otomatis WebP via Sharp.

---

## Teknologi

| Lapisan | Teknologi |
|---|---|
| Framework & Runtime | Next.js `16.4.6` (App Router, Turbopack), React `19.3.0`, TypeScript `5` |
| Antarmuka | Tailwind CSS `4`, shadcn/ui, Radix UI, Lucide Icons, Sonner |
| Database & ORM | MySQL `8`, Drizzle ORM `0.45`, `mysql2`, `drizzle-kit` |
| Validasi & Auth | Zod `4`, `jose` (JWT HS256), `bcryptjs`, `uuid` (UUIDv7) |
| QRIS & Media | `qrcode`, `jsqr`, `sharp`, `@aws-sdk/client-s3` |
| Pengujian & Kualitas | Vitest `5`, ESLint `9` (`eslint-config-next`), GitHub Actions CI |

---

## Memulai Cepat

### Prasyarat

- Node.js `22+` dan npm
- MySQL `8` aktif (lokal atau jaringan)

### Langkah Instalasi

1. Pasang dependensi:

   ```bash
   npm install
   ```

2. Salin berkas konfigurasi lingkungan:

   ```bash
   cp .env.example .env
   ```

   Di Windows PowerShell:

   ```powershell
   Copy-Item .env.example .env
   ```

3. Isi `DATABASE_URL` dan `AUTH_SECRET` pada `.env` (jangan pernah commit berkas `.env`).

4. Jalankan migrasi database dan isi data demo:

   ```bash
   npx drizzle-kit migrate
   npm run db:seed
   ```

   Informasi akun demo tersedia di [`docs/demo-accounts.md`](docs/demo-accounts.md).

5. Jalankan server development:

   ```bash
   npm run dev
   ```

   Buka [http://localhost:3000](http://localhost:3000).

---

## Konfigurasi Lingkungan

| Variabel | Wajib | Default | Keterangan |
|---|---|---|---|
| `DATABASE_URL` | Ya | - | URI koneksi MySQL (`mysql://user:pass@host:3306/nama_db`). |
| `AUTH_SECRET` | Ya | - | Secret acak 64 karakter heksadesimal untuk penandatanganan sesi. |
| `SINGLE_TENANT_MODE` | Tidak | `false` | Set `true` untuk mode 1 toko (menutup `/register` setelah pemilik pertama terdaftar). |
| `SESSION_COOKIE_SECURE` | Tidak | Mengikuti `NODE_ENV` | Set `false` hanya pada akses HTTP lokal/LAN tanpa HTTPS. |
| `DB_POOL_LIMIT` | Tidak | `10` | Jumlah maksimum koneksi pool MySQL (`1` sampai `100`). |
| `APP_ORIGIN` | Tidak | - | Origin kanonikal aplikasi untuk validasi CSRF di belakang reverse proxy. |
| `NEXT_PUBLIC_APP_NAME` | Tidak | `bagitaPOS` | Nama merek yang tampil pada UI dan judul halaman. |
| `NEXT_PUBLIC_APP_TAGLINE` | Tidak | `Sistem Kasir & Operasional UMKM` | Slogan singkat aplikasi. |
| `STORAGE_DRIVER` | Tidak | `local` | Driver media: `local` atau `s3`. |
| `STORAGE_LOCAL_DIR` | Tidak | `./storage` | Direktori akar penyimpanan lokal. |
| `TENANT_LOGO_DIR` | Tidak | `./storage/logos` | Override direktori lokal logo struk. |
| `TENANT_QRIS_DIR` | Tidak | `./storage/qris` | Override direktori lokal gambar QRIS. |
| `IMAGE_AUTO_OPTIMIZE` | Tidak | `true` | Konversi otomatis unggahan gambar ke WebP dan hapus metadata EXIF. |

Untuk konfigurasi object storage (`S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_FORCE_PATH_STYLE`, `S3_KEY_PREFIX`, `S3_PUBLIC_BASE_URL`), lihat komentar pada `.env.example` dan panduan [`docs/CLOUDFLARE_R2_BEST_PRACTICE.md`](docs/CLOUDFLARE_R2_BEST_PRACTICE.md).

> Kosongkan `S3_PUBLIC_BASE_URL` bila ingin bucket tetap privat; gambar akan dilayani lewat endpoint terautentikasi (`/api/tenant/logo`, `/api/tenant/qris`, `/api/items/[id]/image`).

---

## Alur QRIS Dinamis

1. Pemilik membuka **Pengaturan -> QRIS** lalu mengunggah gambar QRIS Statis toko (atau menempelkan teks payload EMVCo `000201...` pada panel opsional).
2. Server otomatis membaca dan memvalidasi payload EMVCo (CRC-16, kode negara `ID`, mata uang `360`) lalu menyimpannya di kolom `tenants.qris_payload`.
3. Saat kasir memilih metode **QRIS** pada layar pembayaran, aplikasi membentuk QRIS Dinamis baru sesuai total belanja sehingga nominal langsung terkunci saat dipindai pembeli.
4. Kasir memverifikasi notifikasi uang masuk pada aplikasi merchant toko sebelum menekan **Simpan pembayaran**.

> Karena konversi berjalan lokal tanpa payment gateway, tidak ada biaya admin tambahan maupun kebutuhan webhook. Jika payload belum tersedia atau gambar tidak terbaca, layar kasir otomatis menampilkan gambar QRIS Statis.

---

## Daftar Perintah

### Pengembangan & Verifikasi

| Perintah | Fungsi |
|---|---|
| `npm run dev` | Menjalankan server development (`http://localhost:3000`). |
| `npm run lint` | Menjalankan pemeriksaan ESLint. |
| `npx tsc --noEmit` | Pemeriksaan tipe TypeScript tanpa output kompilasi. |
| `npm test` | Menjalankan seluruh suite pengujian Vitest terhadap MySQL lokal. |
| `npm run build` | Membuat build produksi Next.js. |
| `npm start` | Menjalankan server hasil build produksi. |

> Suite pengujian (`vitest.config.mts`) otomatis memaksa `SINGLE_TENANT_MODE=false` dan `STORAGE_DRIVER=local` agar pengujian terisolasi dan tidak menyentuh storage produksi di `.env`.

### Database & Operasional

| Perintah | Fungsi |
|---|---|
| `npm run db:generate` | Membuat berkas migrasi Drizzle baru dari perubahan skema. |
| `npm run db:migrate` | Menerapkan migrasi SQL di `drizzle/` ke MySQL. |
| `npm run db:push` | Sinkronisasi skema langsung ke database (khusus development lokal). |
| `npm run db:seed` | Mengisi data demo awal secara idempoten. |
| `npm run db:fresh -- --confirm --seed` | Mereset dan migrasi ulang database (wajib `--confirm`, khusus non-produksi). |
| `npm run db:cleanup-auth` | Memindai `user_sessions` dan `login_attempts` kedaluwarsa (tambah `-- --apply` untuk menghapus). |
| `npm run db:backup` | Mencadangkan database MySQL ke folder `backups/` via `mysqldump`. |

### Penyimpanan Media

| Perintah | Fungsi |
|---|---|
| `npm run check:storage` | Menguji konfigurasi storage, baca/tulis/hapus, dan optimasi Sharp. |
| `npm run cleanup:storage` | Memindai berkas *orphan* (mode dry-run; tambah `-- --apply --min-age-minutes=60` untuk menghapus). |
| `npm run migrate:item-images` | Memigrasikan foto menu statis ke penyimpanan terkelola. |

---

## Struktur Direktori

```text
.
├── .github/workflows/   Pipeline CI GitHub Actions (Node.js 22 + MySQL 8.4)
├── drizzle/             Migrasi SQL Drizzle ORM
├── scripts/             Utilitas CLI (seed, reset DB, cleanup auth, backup, storage)
├── src/
│   ├── app/             Halaman App Router (/login, /register, /pos, /dashboard) & API routes
│   ├── components/      Komponen UI (auth, dashboard, pos, ui primitives)
│   ├── db/              Koneksi pool MySQL dan skema 20 tabel (schema.mysql.ts)
│   ├── lib/             Utilitas inti (auth, qris EMVCo, storage, validators, money, sku)
│   ├── repositories/    Query terisolasi ke MySQL via Drizzle ORM
│   └── services/        Logika bisnis, transaksi atomik, RBAC, dan audit
├── tests/               Pengujian unit dan integrasi Vitest
├── public/              Aset web publik yang sudah dioptimasi
└── docs/                Dokumentasi arsitektur, akun demo, panduan, dan arsip logo master
```

---

## Monitoring & Keamanan

- **Health Check:** `GET /api/health` (`Cache-Control: no-store`) memeriksa konektivitas MySQL (`SELECT 1`, batas waktu 3 detik) dan mengembalikan status `200` atau `503` tanpa membocorkan kredensial.
- **CI Otomatis:** `.github/workflows/ci.yml` menjalankan `next typegen`, `tsc --noEmit`, `eslint`, `drizzle-kit migrate`, `npm test`, dan `npm run build` pada setiap *push* dan *pull request* ke `main`/`master`.
- **Pengarsipan Aset:** berkas master resolusi tinggi disimpan di [`docs/brand/logo-bagita-pos-master.png`](docs/brand/logo-bagita-pos-master.png), terpisah dari aset web teroptimasi di `public/`.

---

## Dokumentasi Terkait

- [`docs/demo-accounts.md`](docs/demo-accounts.md): daftar akun demo lokal.
- [`docs/PANDUAN_JUAL_PUTUS.md`](docs/PANDUAN_JUAL_PUTUS.md): panduan instalasi mode satu toko.
- [`docs/CLOUDFLARE_R2_BEST_PRACTICE.md`](docs/CLOUDFLARE_R2_BEST_PRACTICE.md): praktik terbaik object storage Cloudflare R2.
- [`docs/ALGORITMA_SISTEM.md`](docs/ALGORITMA_SISTEM.md): penjelasan algoritma dan alur data sistem.
- [`docs/diagrams/`](docs/diagrams): diagram arsitektur, ERD database, dan flowchart operasional.
