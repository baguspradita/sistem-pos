# Draft Best Practice: Cloudflare R2 Object Storage untuk POS UMKM

> [!NOTE]
> Dokumen ini adalah draft standar implementasi **Cloudflare R2** yang diselaraskan 100% dengan arsitektur proyek `POS UMKM` saat ini (`src/lib/storage/object-storage.ts`, `tenant-logo.ts`, `item-image.ts`) agar siap untuk model **Jual Putus (1 Klien = 1 Server)** maupun **Multi-Outlet / SaaS**.

---

## 1. Keputusan Arsitektur & Mode Penyajian (Serving Mode)

Sistem sudah mendukung **Hybrid Serving Mode** tanpa perubahan kode:

| Aspek | Mode A: Private Bucket + Proxy API (Rekomendasi Jual Putus) | Mode B: Custom Domain CDN (`S3_PUBLIC_BASE_URL`) (Rekomendasi Scale / Multi-Outlet) |
|---|---|---|
| **Akses Bucket R2** | **Private penuh** (public access mati) | Public hanya lewat **Custom Domain** (`https://cdn.tokoanda.id`) |
| **Endpoint Gambar** | `/api/tenant/logo?v=...` & `/api/items/<uuid>/image?v=...` | `https://cdn.tokoanda.id/<prefix>/tenants/...?v=...` |
| **Keamanan & Isolasi** | Cek sesi login + cek kepemilikan tenant di MySQL + header `nosniff` & `CSP: sandbox` | URL publik langsung, tetap terlindungi UUID acak & validasi magic-byte saat upload |
| **Performa & Beban App** | Ringan untuk 1-10 perangkat kasir (cache browser `private, max-age=3600`) | Paling cepat (Cloudflare Edge Cache `public, max-age=31536000, immutable`, nol beban bandwidth Next.js) |
| **Kapan Dipakai** | Toko privat, Jual Putus di VPS/PC lokal, tidak ingin mengurus DNS CDN | Trafik tinggi, banyak cabang, atau deployment SaaS |

> [!WARNING]
> **Jangan pernah mengaktifkan subdomain bawaan `*.r2.dev` untuk produksi.** Cloudflare membatasi rate-limit pada `r2.dev` dan tidak menyertakan fitur keamanan/caching penuh. Untuk mode publik, wajib pakai **Custom Domain** (`https://cdn.domainanda.com`).

---

## 2. Topologi Bucket, Region, & Struktur Key

### 2.1 Pemisahan Bucket per Environment
Gunakan bucket terpisah agar data pengujian tidak pernah mencemari data klien produksi:

- `pos-umkm-dev` (opsional; lokal dev cukup pakai `STORAGE_DRIVER=local`)
- `pos-umkm-staging`
- `pos-umkm-prod` (untuk SaaS atau multi-klien dengan prefix)
- Atau **1 bucket per klien Jual Putus** (misal `pos-klien-warungnusantara`) jika klien memakai akun Cloudflare sendiri.

### 2.2 Pilihan Region / Location Hint
Saat membuat bucket di Cloudflare R2, pilih **Location Hint: Asia-Pacific (APAC)** agar latensi baca/tulis dari Indonesia paling rendah.

### 2.3 Struktur Object Key (Sudah Terpasang di Kode)
```text
<S3_KEY_PREFIX (opsional)>/
└── tenants/
    └── <tenantUuid>/
        ├── logo.<png|jpg|webp>              (maks 512 KB)
        └── items/
            └── <itemUuid>.<png|jpg|webp>    (maks 2 MB)
```

Keuntungan struktur ini:
- Isolasi folder jelas per tenant (`tenants/<tenantUuid>/...`).
- Mudah dibersihkan jika satu tenant dihentikan (`prefix: tenants/<tenantUuid>/`).
- Aman dari kolisi nama file karena memakai UUID, bukan nama file asli dari perangkat pengguna.
- Saat format berubah (misal `.png` diganti `.webp`), ekstensi lama otomatis dihapus oleh aplikasi sehingga tidak menumpuk file yatim.

---

## 3. Keamanan & Least-Privilege Access (Wajib)

1. **Scope API Token Ketat:**
   - Buka **Cloudflare Dashboard -> R2 -> Manage R2 API Tokens -> Create API Token**.
   - Pilih izin **Object Read & Write** (bukan Admin Read & Write).
   - Batasi **Specify bucket(s)** hanya ke bucket target (misal `pos-umkm-prod`), jangan pilih *Apply to all buckets*.
   - Tetapkan jadwal rotasi token (disarankan setiap 90 hari atau saat pergantian tim teknis).
2. **Keamanan Upload & Baca (Sudah Aktif di Aplikasi):**
   - Magic-byte sniffing untuk PNG, JPEG, dan WebP (menolak SVG, HTML, PDF, atau file berekstensi palsu).
   - Proteksi *pixel-bomb* (`16 MP`, `failOn: "error"`), pembersihan otomatis metadata EXIF/GPS (plus auto-orient), dan optimasi WebP server-side via `sharp` (`IMAGE_AUTO_OPTIMIZE=true` secara default: logo maks `512px` WebP kualitas `85`, foto menu maks `800px` WebP kualitas `82`; set `false` untuk menonaktifkan re-encoding WebP).
   - Validasi batas ukuran sebelum dan sesudah parsing multipart (`512 KB` untuk logo, `2 MB` untuk foto menu) serta stream `maxBytes` cap saat membaca dari S3.
   - Cek `assertSameOriginRequest` (CSRF), autentikasi sesi, dan RBAC (`owner` untuk logo; `owner`/`manager` untuk foto menu).
   - Anti-IDOR lintas tenant: `GET /api/items/[id]/image` memverifikasi kepemilikan `itemId` terhadap `session.tenantId` di MySQL sebelum mengambil object dari R2.
3. **CORS Bucket:**
   - Karena seluruh upload saat ini berjalan **server-to-R2** melalui Next.js API (`/api/tenant/logo` dan `/api/items/[id]/image`), **CORS di bucket R2 tidak perlu dibuka**. Ini memperkecil permukaan serangan karena browser tidak pernah memegang kredensial atau mengakses endpoint S3 secara langsung.

---

## 4. Draft Konfigurasi `.env`

### Skenario A: Lokal Development (Tanpa R2)
```env
STORAGE_DRIVER=local
# File tersimpan di ./storage/logos dan ./storage/tenants/...
```

### Skenario B: Produksi R2 Private Bucket (Rekomendasi Jual Putus)
```env
STORAGE_DRIVER=s3
S3_BUCKET=pos-umkm-prod
S3_REGION=auto
S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
S3_ACCESS_KEY_ID=<R2_ACCESS_KEY_ID>
S3_SECRET_ACCESS_KEY=<R2_SECRET_ACCESS_KEY>
S3_FORCE_PATH_STYLE=true
# Opsional jika 1 bucket dipakai beberapa klien:
# S3_KEY_PREFIX=klien-toko-a
# Kosongkan S3_PUBLIC_BASE_URL agar bucket tetap private
```

### Skenario C: Produksi R2 + Custom Domain CDN (Rekomendasi Scale / SaaS)
```env
STORAGE_DRIVER=s3
S3_BUCKET=pos-umkm-prod
S3_REGION=auto
S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
S3_ACCESS_KEY_ID=<R2_ACCESS_KEY_ID>
S3_SECRET_ACCESS_KEY=<R2_SECRET_ACCESS_KEY>
S3_FORCE_PATH_STYLE=true
S3_KEY_PREFIX=prod
S3_PUBLIC_BASE_URL=https://cdn.tokoanda.id
```

---

## 5. Lifecycle Rules, Caching, & Kontrol Biaya

### 5.1 R2 Lifecycle Rule (Wajib Aktifkan)
Di dashboard bucket R2 -> **Settings -> Object lifecycle rules**, tambahkan 1 aturan:
- **Rule name:** `abort-incomplete-multipart`
- **Action:** Abort incomplete multipart uploads after **1 day**
- **Tujuan:** Mencegah fragmen upload yang terputus di tengah jalan menumpuk dan memakan kuota penyimpanan.

### 5.2 Strategi Caching
- Aplikasi menulis header `Cache-Control: public, max-age=31536000, immutable` pada setiap object yang diunggah ke R2.
- Setiap unggahan baru otomatis menyertakan query cache-buster `?v=<timestamp>` pada URL yang disimpan di MySQL (`tenants.logo_url` dan `items.image_url`), sehingga gambar baru langsung tampil tanpa masalah cache lama.

### 5.3 Estimasi Biaya Cloudflare R2 untuk UMKM
Cloudflare R2 memiliki **Free Tier permanen per bulan**:
- Penyimpanan: **10 GB gratis** (cukup untuk ~5.000 foto menu @ 2 MB atau ~25.000 foto terkompresi @ 400 KB).
- Class A Operations (PUT/DELETE/LIST): **1.000.000 request gratis/bulan**.
- Class B Operations (GET): **10.000.000 request gratis/bulan**.
- **Biaya Egress / Bandwidth: Rp 0 (Gratis selamanya).**

Untuk penggunaan UMKM satuan hingga puluhan cabang, biaya operasional bulanan R2 praktis **Rp 0**.

---

## 6. Checklist Go-Live & Verifikasi

- [ ] Bucket R2 dibuat dengan location hint **APAC**.
- [ ] Lifecycle rule `abort-incomplete-multipart` (1 hari) aktif.
- [ ] Subdomain `r2.dev` dalam kondisi **Disabled**.
- [ ] API Token dibuat dengan izin **Object Read & Write** khusus untuk 1 bucket saja.
- [ ] Variabel `STORAGE_DRIVER=s3` dan `S3_*` terisi di `.env` server produksi (bukan di-commit ke Git).
- [ ] Jalankan `npm run check:storage` sebelum go-live untuk memverifikasi koneksi serta siklus `Put -> Get -> Delete` pada storage aktif.
- [ ] Uji **Unggah Logo** di `/dashboard/settings` -> cek gambar tampil di Top Bar POS dan pratinjau struk.
- [ ] Uji **Unggah Foto Menu** (mode Tambah Baru dan mode Edit) di `/dashboard/catalog` -> cek tampil di POS mode grid foto.
- [ ] Uji **Ganti Format** (misal PNG -> WebP) -> pastikan file `.png` lama terhapus di bucket R2.
- [ ] Uji **Hapus Gambar** -> pastikan object hilang di bucket R2 dan kolom DB kembali `NULL`.
- [ ] Jika memakai Mode A (Private), pastikan akses langsung tanpa login ke `/api/items/<uuid>/image` mengembalikan `401`.
- [ ] Jadwalkan `npm run cleanup:storage` secara berkala (default *dry-run*; jalankan `npm run cleanup:storage -- --apply --min-age-minutes=60` untuk menghapus object yatim yang berumur lebih dari 60 menit).

---

## 7. Fitur Operasional Terpasang

Ketiga fitur operasional berikut sudah terpasang dan siap dipakai baik pada mode `STORAGE_DRIVER=local` maupun `STORAGE_DRIVER=s3`:

1. **Auto-Optimasi Gambar Server-Side (`sharp`):** Aktif secara default (`IMAGE_AUTO_OPTIMIZE=true`). Secara otomatis menerapkan auto-orient, menghapus metadata EXIF/GPS, menolak payload *pixel-bomb* di atas `16 MP`, me-resize logo (maks `512px`, WebP kualitas `85`) serta foto menu (maks `800px`, WebP kualitas `82`), dan fallback ke file asli tervalidasi bila hasil WebP melebihi batas ukuran. Set `IMAGE_AUTO_OPTIMIZE=false` (atau `0`) untuk menonaktifkan re-encoding WebP.
2. **CLI Verifikasi Koneksi (`npm run check:storage`):** Script diagnostik untuk menguji siklus `Put -> Get -> Delete` ke storage aktif saat instalasi atau sebelum go-live:
   ```bash
   npm run check:storage
   ```
3. **Orphan Cleanup Job (`npm run cleanup:storage`):** Membandingkan daftar object di storage (`listStorageObjects`) terhadap `tenants.logo_url` dan `items.image_url` di MySQL agar object yatim tidak menumpuk. Aman dijalankan dalam mode *dry-run* secara default, dan memakai masa tenggang (*grace period*) minimal `60` menit sebelum penghapusan:
   ```bash
   # Simulasi (dry-run, tidak menghapus file)
   npm run cleanup:storage

   # Hapus object yatim yang berumur > 60 menit
   npm run cleanup:storage -- --apply --min-age-minutes=60
   ```
