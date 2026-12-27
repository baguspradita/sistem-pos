# Panduan Serah Terima dan Deployment Jual Putus (1 Klien = 1 Server / PC Toko)

Panduan ini digunakan saat memasang **KasirUMKM** untuk model bisnis **jual putus** (satu server lokal, PC toko, atau VPS khusus untuk satu klien). Seluruh arsitektur SaaS multi-tenant (`tenant_id`, RBAC, serta kuota paket `plan` dan `max_outlets`) tetap utuh di dalam aplikasi dan tidak dihapus.

---

## 1. Prasyarat Server / PC Toko

Pastikan perangkat klien memenuhi kebutuhan berikut sebelum instalasi:

- **Node.js 20+** (LTS disarankan) beserta `npm`
- **MySQL 8.4** (melalui **Laragon**, **Docker**, atau layanan MySQL di **VPS**)
- **Printer thermal 58mm atau 80mm** yang sudah terpasang driver di sistem operasi (lebar kertas dapat dipilih di menu **Pengaturan**)
- Browser modern (Chrome / Edge terbaru) pada perangkat kasir atau tablet

Catatan direktori file logo:

- Logo struk yang diunggah dari menu **Pengaturan** (format PNG/JPEG/WEBP, maksimal 512 KB) disimpan secara default di `storage/logos`, atau di path variabel lingkungan `TENANT_LOGO_DIR` jika dikonfigurasi khusus. Pastikan folder tersebut memiliki izin baca/tulis oleh proses Node.js.

---

## 2. Langkah Instalasi Klien Baru (1 Toko)

### Langkah 1: Siapkan Database dan File `.env`

1. Buat database kosong di MySQL 8.4 (contoh nama: `pos_umkm`), misalnya lewat HeidiSQL/phpMyAdmin/Laragon atau CLI:

```sql
CREATE DATABASE pos_umkm CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
```

2. Salin `.env.example` menjadi `.env`:

- **Windows PowerShell:**
  ```powershell
  Copy-Item .env.example .env
  ```
- **Linux / macOS:**
  ```bash
  cp .env.example .env
  ```

3. Buat nilai `AUTH_SECRET` acak minimal 32 byte (64 karakter hex) menggunakan Node.js:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

4. Edit file `.env`, lalu isi minimal ketiga variabel berikut:

```env
DATABASE_URL="mysql://USER:PASSWORD@127.0.0.1:3306/pos_umkm"
AUTH_SECRET="replace-with-64-char-hex-secret"
SINGLE_TENANT_MODE=true
```

Ganti `replace-with-64-char-hex-secret` dengan hasil acak minimal 32 byte dari langkah sebelumnya (nilai placeholder bawaan akan ditolak saat proses autentikasi).

Pastikan **`SINGLE_TENANT_MODE=true`** aktif agar server berjalan dalam mode 1 toko privat.

### Variabel Lingkungan Opsional (LAN HTTP, Proxy, & White-Label)

Atur variabel berikut di `.env` hanya jika dibutuhkan oleh lingkungan klien:

- **`SESSION_COOKIE_SECURE`**: Secara default mengikuti `NODE_ENV=production` (`true` saat `npm run start`). Jika aplikasi berjalan di jaringan **LAN toko lokal menggunakan HTTP biasa** (misalnya `http://192.168.1.10:3000` tanpa HTTPS), set `SESSION_COOKIE_SECURE=false` agar browser mau menyimpan cookie sesi.
  > **Peringatan Keamanan:** Jangan pernah menggunakan `SESSION_COOKIE_SECURE=false` di internet publik atau VPS tanpa HTTPS. Untuk akses publik, selalu aktifkan HTTPS (reverse proxy TLS) dan biarkan bernilai `true` atau tidak diisi.
- **`APP_ORIGIN`**: Override origin kanonis aplikasi (contoh: `https://kasir.tokoanda.id`) untuk verifikasi CSRF/origin saat berada di belakang reverse proxy.
- **`DB_POOL_LIMIT`**: Batas ukuran connection pool MySQL (bilangan bulat `1..100`, default `10`).
- **`NEXT_PUBLIC_APP_NAME`**: Nama merek white-label aplikasi (default `KasirUMKM`).
- **`NEXT_PUBLIC_APP_TAGLINE`**: Tagline merek white-label aplikasi (default `Sistem Kasir & Operasional UMKM`).

### Langkah 2: Pasang Dependensi, Migrasi, Build, dan Jalankan

Jalankan perintah berikut di folder root proyek:

```bash
npm ci
npm run db:migrate
npm run build
npm run start
```

> **Catatan `npm run db:migrate`:** `drizzle.config.ts` membaca `process.env.DATABASE_URL` langsung dari environment shell. Jika muncul error koneksi kosong karena `.env` belum termuat oleh shell, muat terlebih dahulu sebelum migrasi:
>
> - **Windows PowerShell:**
>   ```powershell
>   $env:DATABASE_URL="mysql://USER:PASSWORD@127.0.0.1:3306/pos_umkm"
>   npm run db:migrate
>   ```
> - **Linux / macOS:**
>   ```bash
>   set -a; source .env; set +a
>   npm run db:migrate
>   ```

Aplikasi default berjalan di `http://localhost:3000`. Untuk penggunaan permanen di PC toko atau VPS, disarankan menjalankan `npm run start` lewat process manager (misalnya PM2, systemd, atau Windows Service) agar otomatis menyala kembali saat perangkat restart.

### Langkah 3: Daftarkan Akun Pemilik (Hanya 1 Kali)

1. Buka `http://localhost:3000/register` **1 kali** dari browser.
2. Isi profil toko (nama usaha, jenis usaha, zona waktu) dan data akun **Pemilik** (nama, email, kata sandi).
3. Setelah pendaftaran pertama berhasil:
   - Halaman `/register` otomatis terkunci dan menampilkan pesan bahwa pendaftaran sudah ditutup.
   - Tautan daftar usaha baru di halaman `/login` otomatis disembunyikan.
   - Permintaan langsung ke endpoint `POST /api/auth/register` otomatis ditolak dengan status **`403 REGISTRATION_CLOSED`**.

### Langkah 4: Konfigurasi Awal oleh Pemilik

Setelah masuk ke dasbor sebagai **Pemilik**:

1. **Tambah Staf (Menu Pengguna):** Buat akun **Manajer** dan **Kasir** sesuai kebutuhan toko dari menu **Pengguna** (`/dashboard/users`).
2. **Logo Struk & Modul (Menu Pengaturan):** Buka menu **Pengaturan** (`/dashboard/settings`) untuk:
   - Mengunggah logo struk toko (PNG/JPEG/WEBP, maksimal 512 KB).
   - Memilih lebar printer thermal (`58 mm` atau `80 mm`) serta teks header/footer struk.
   - Mengatur modul aktif sesuai kebutuhan usaha (misalnya stok dan shift).
3. **Katalog Produk (Menu Katalog):** Tambahkan kategori/satuan dan masukkan produk melalui menu **Katalog** (`/dashboard/catalog`), baik **manual** satu per satu maupun **impor CSV** secara massal.
4. **Uji Coba Kasir & Struk:** Lakukan satu transaksi uji di menu **Kasir** (`/pos`) dan pastikan cetakan printer thermal 58mm/80mm rapi.

---

## 3. Jika Klien Membeli Lisensi Multi-Cabang (Supermarket / Jaringan)

Secara default setiap toko baru dibuat dengan `plan = 'single'` dan `max_outlets = 1`. Kolom lisensi tersebut dilindungi dari perubahan massal (`mass-assignment`) di form **Pengaturan** maupun `PATCH /api/tenant/settings`, sehingga upgrade lisensi hanya dapat dilakukan oleh operator/developer melalui query SQL.

### Langkah Upgrade Paket yang Aman

1. Pastikan terlebih dahulu `id` dan `name` toko yang akan di-upgrade:

```sql
SELECT id, name, plan, max_outlets
FROM tenants
ORDER BY created_at ASC;
```

2. Ganti `<TENANT_ID>` dengan ID toko yang tepat dan sesuaikan nilai `max_outlets` (contoh: `5`) dengan kuota lisensi klien, lalu jalankan di dalam transaksi:

```sql
START TRANSACTION;

UPDATE tenants
SET
  plan = 'multi_outlet',
  max_outlets = 5,
  updated_at = UTC_TIMESTAMP(3)
WHERE id = '<TENANT_ID>';

SELECT id, name, plan, max_outlets
FROM tenants
WHERE id = '<TENANT_ID>';

-- Jika baris yang tampil sudah tepat (1 baris sesuai klien), jalankan:
COMMIT;
-- Jika keliru, jalankan: ROLLBACK;
```

3. Minta **Pemilik** menambah cabang baru sesuai kuota (batas kuota dijaga dengan `FOR UPDATE` dan menolak kelebihan cabang dengan `403 OUTLET_LIMIT_REACHED`). Hanya peran **Pemilik** yang dapat menambah cabang.

### Perilaku UI Multi-Cabang Otomatis

- Fitur antarmuka multi-cabang (seperti filter cabang, pengelolaan stok per cabang, dan penugasan kasir per cabang di menu **Pengguna**) **aktif otomatis begitu jumlah outlet aktif `> 1`**.
- Tidak perlu mengganti build aplikasi atau mengubah `SINGLE_TENANT_MODE` untuk mengaktifkan multi-cabang pada satu klien jaringan.

---

## 4. Cara Backup Harian Database (`mysqldump`)

Lakukan backup otomatis setiap hari (setelah jam tutup toko) dan salin hasilnya ke media eksternal atau cloud drive klien.

### Contoh Perintah `mysqldump` (Linux / macOS / VPS)

```bash
mkdir -p /backup/pos_umkm
mysqldump \
  --single-transaction \
  --routines \
  --triggers \
  --default-character-set=utf8mb4 \
  -h 127.0.0.1 \
  -u USER_BACKUP \
  -p \
  pos_umkm > "/backup/pos_umkm/pos_umkm_$(date +%F).sql"
```

### Contoh Perintah `mysqldump` (Windows PowerShell / Laragon)

```powershell
$backupDir = "D:\Backup\pos_umkm"
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null
$tanggal = Get-Date -Format "yyyy-MM-dd"
$mysqldump = "C:\laragon\bin\mysql\mysql-8.4.x\bin\mysqldump.exe"

& $mysqldump `
  --single-transaction `
  --routines `
  --triggers `
  --default-character-set=utf8mb4 `
  -h 127.0.0.1 `
  -u root `
  -p `
  pos_umkm > "$backupDir\pos_umkm_$tanggal.sql"
```

> Sesuaikan path `mysqldump.exe` dengan versi folder MySQL 8.4 di instalasi Laragon klien.

### Catatan Backup & Retensi

- Gunakan **Task Scheduler** (Windows) atau **cron** (Linux) untuk jadwal harian otomatis. Untuk job non-interaktif, simpan kredensial khusus baca/backup di file opsi MySQL (`--defaults-extra-file`) dengan izin file terbatas, bukan menaruh password di command line.
- Selain file `.sql`, ikut cadangkan folder logo struk (`storage/logos` atau path `TENANT_LOGO_DIR`) dan simpan salinan file `.env` (terutama `AUTH_SECRET`) di tempat aman.
- Simpan minimal 14 sampai 30 hari riwayat backup dan uji restore ke database sementara secara berkala agar file backup terjamin dapat dipulihkan.

---

## 5. Cara Beralih ke Mode SaaS Kapan Saja

Jika suatu saat server yang sama ingin dibuka kembali menjadi platform SaaS multi-tenant:

1. Buka file `.env` dan ubah:

```env
SINGLE_TENANT_MODE=false
```

2. Restart server aplikasi (misalnya restart proses `npm run start` / PM2 / systemd / Windows Service).

Setelah restart:

- Halaman `/register` dan tautan daftar di `/login` kembali terbuka untuk pendaftaran tenant baru.
- Seluruh isolasi `tenant_id`, kontrol akses peran (**Pemilik**, **Manajer**, **Kasir**), serta aturan kuota paket `plan` dan `max_outlets` **tetap utuh dan tidak pernah dihapus**.
- Data toko klien yang sudah ada tetap terisolasi penuh di dalam `tenant_id` miliknya sendiri.

---

## 6. Penyimpanan Gambar di Object Storage (MinIO / Cloudflare R2 / S3)

Secara opsional, aplikasi mendukung penyimpanan objek kompatibel S3 untuk menyimpan:

- **Logo Toko** (format PNG/JPEG/WEBP, maksimal **512 KB**)
- **Foto Menu Katalog** (format PNG/JPEG/WEBP, maksimal **2 MB**)

### Mode Default Lokal (`STORAGE_DRIVER=local`)

Jika `STORAGE_DRIVER` tidak diisi atau bernilai `local`, aplikasi menyimpan file di disk lokal tanpa memerlukan kredensial S3. Mode ini cocok untuk instalasi cepat **1 PC toko**:

- `STORAGE_LOCAL_DIR`: direktori dasar penyimpanan lokal (default: `./storage`).
- `TENANT_LOGO_DIR`: override direktori khusus logo struk lokal (default: `./storage/logos`).

### Contoh Konfigurasi `STORAGE_DRIVER=s3`

Gunakan mode ini jika klien memakai VPS terpisah, banyak instance server, atau ingin menyimpan gambar di object storage terkelola. Saat `STORAGE_DRIVER=s3`, variabel `S3_BUCKET`, `S3_ACCESS_KEY_ID`, dan `S3_SECRET_ACCESS_KEY` wajib diisi (`S3_REGION` default `auto`, dan `S3_FORCE_PATH_STYLE` default `true` bila `S3_ENDPOINT` diisi atau `false` bila kosong).

#### A. MinIO Lokal / VPS (Private Bucket via Proxy Aplikasi)

```env
STORAGE_DRIVER=s3
S3_BUCKET=pos-umkm
S3_REGION=us-east-1
S3_ENDPOINT=http://127.0.0.1:9000
S3_ACCESS_KEY_ID=MINIO_ACCESS_KEY
S3_SECRET_ACCESS_KEY=MINIO_SECRET_KEY
S3_FORCE_PATH_STYLE=true
S3_KEY_PREFIX=toko-a
S3_PUBLIC_BASE_URL=
```

#### B. Cloudflare R2 / AWS S3 (Opsional CDN Langsung)

Contoh untuk **Cloudflare R2**:

```env
STORAGE_DRIVER=s3
S3_BUCKET=pos-umkm
S3_REGION=auto
S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
S3_ACCESS_KEY_ID=R2_ACCESS_KEY_ID
S3_SECRET_ACCESS_KEY=R2_SECRET_ACCESS_KEY
S3_FORCE_PATH_STYLE=true
S3_KEY_PREFIX=prod
# Opsional: isi dengan URL CDN https:// untuk mode langsung, atau kosongkan agar bucket tetap privat
S3_PUBLIC_BASE_URL=https://cdn.tokoanda.id
```

Untuk **AWS S3**, kosongkan `S3_ENDPOINT`, isi `S3_REGION` sesuai region bucket (contoh: `ap-southeast-1`), dan set `S3_FORCE_PATH_STYLE=false`.

### Catatan Keamanan & Mode Hybrid

- **`S3_PUBLIC_BASE_URL` wajib menggunakan `https://`** tanpa query string (`?`), fragment (`#`), maupun username/password di dalam URL.
- **MinIO LAN HTTP lokal:** jika endpoint MinIO masih memakai `http://` di jaringan lokal, **kosongkan `S3_PUBLIC_BASE_URL`** agar bucket tetap privat dan gambar tetap disajikan secara aman melalui endpoint aplikasi terautentikasi (`/api/tenant/logo` dan `/api/items/[id]/image`).
- **`S3_KEY_PREFIX`** (opsional) hanya menerima segmen alfanumerik, titik (`.`), garis bawah (`_`), dan tanda hubung (`-`), tanpa `..` atau backslash (`\`).
- Pastikan kebijakan backup atau versioning bucket aktif di MinIO, Cloudflare R2, atau AWS S3 untuk melindungi logo dan foto menu klien.

### Verifikasi, Pemeliharaan, & Optimasi Gambar

- **Verifikasi setup storage** sebelum serah terima atau setelah mengubah konfigurasi `.env` (menguji siklus tulis, baca, dan hapus file sementara):
  ```bash
  npm run check:storage
  ```
- **Pemeliharaan file yatim (*orphan cleanup*)** secara berkala untuk membersihkan object yang tidak lagi dirujuk oleh `tenants.logo_url` atau `items.image_url` di MySQL:
  ```bash
  # Mode simulasi (dry-run, default)
  npm run cleanup:storage

  # Hapus object yatim berumur lebih dari 60 menit
  npm run cleanup:storage -- --apply --min-age-minutes=60
  ```
- **Optimasi gambar otomatis (`IMAGE_AUTO_OPTIMIZE`):** Secara default aplikasi me-resize dan mengonversi unggahan ke WebP via `sharp` (logo maks `512px` kualitas `85`, foto menu maks `800px` kualitas `82`) sekaligus menghapus metadata EXIF/GPS. Jika file mentah tanpa re-encoding WebP diperlukan, set `IMAGE_AUTO_OPTIMIZE=false` di `.env` lalu restart server.
