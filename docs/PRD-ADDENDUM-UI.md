# Addendum PRD: Referensi Komponen Antarmuka (`shadcn/ui`)

**Dokumen Induk:** `PRD SISTEM POS.pdf` — *PRD: Sistem Kasir UMKM* (Versi 2.0)  
**Bagian yang Dilengkapi:** Bab 12 (Alur Pengguna dan Desain Antarmuka), Bab 14 (Kebutuhan Non-Fungsional), Bab 17 (Pertimbangan Teknis), Bab 20.3 (Milestone dan Estimasi), dan Bab 24 (Log Keputusan)  
**Tanggal:** 2 Desember 2026  
**Status:** Resmi (Acuan Implementasi UI Milestone 2 dan Seterusnya)  
**Versi Addendum:** 1.0

---

## 1. Konteks dan Tujuan Addendum

Dokumen `PRD SISTEM POS.pdf` Versi 2.0 telah menetapkan alur pengguna, sketsa tata letak kasir (Bab 12.2), daftar layar MVP hingga Fase 2 (Bab 12.3), standar aksesibilitas dan kegunaan (Bab 14), serta fondasi teknis Next.js full-stack dengan validasi Zod (Bab 17), sambil mencatat bahwa desain visual final dan standar komponen UI akan ditetapkan terpisah (Bab 12.2 & Bab 16).

Addendum ini menetapkan **`shadcn/ui`** sebagai standar sistem desain dan referensi komponen antarmuka resmi untuk seluruh proyek **POS UMKM (KasirUMKM)** mulai **Milestone 2 (M2)** dan seterusnya, agar:

1. Seluruh layar memiliki konsistensi visual, perilaku keyboard, dan aksesibilitas yang seragam.
2. Implementasi antarmuka oleh pengembang tunggal atau tim kecil tetap cepat tanpa ketergantungan pada pustaka UI tertutup (*black-box*).
3. Komponen M1 yang saat ini masih memakai elemen HTML/Tailwind langsung (`login`, `register`, `dashboard-shell`, `users`, `settings`) memiliki jalur migrasi yang jelas ke `src/components/ui/*`.

### Ringkasan Informasi Dokumen

| Atribut | Keterangan |
|---|---|
| Kode Dokumen | `PRD-ADDENDUM-UI` |
| Dokumen Induk | `PRD SISTEM POS.pdf` (Versi 2.0, 2 Desember 2026) |
| Tanggal Penetapan | 2 Desember 2026 |
| Lingkup Berlaku | Seluruh antarmuka web/PWA (`src/app/**`, `src/components/**`) mulai M2+ |
| Stack UI Terpasang (Baseline M1) | Next.js `16.4.6` (App Router), React `19.3.0`, Tailwind CSS `4.3.3` (`@import "tailwindcss";` di `src/app/globals.css`), `lucide-react` `^1.85.0`, `zod` `^4.6.7` |

---

## 2. Standar Sistem Desain UI (`shadcn/ui`)

### 2.1 Arsitektur dan Prinsip Implementasi

- **Basis Komponen:** **shadcn/ui** dengan pola *copy-paste ownership* di direktori `src/components/ui/` (alias impor `@/components/ui/*` sesuai `tsconfig.json`). Kode sumber setiap komponen berada di dalam repositori sehingga mudah disesuaikan untuk kebutuhan kasir berkecepatan tinggi.
- **Primitif Interaksi:** Dibangun di atas **Radix UI primitives** untuk menjamin manajemen fokus (*focus trap* pada modal/drawer), navigasi keyboard (`Tab`, `Enter`, `Escape`, panah), dan atribut ARIA (`role`, `aria-expanded`, `aria-checked`, `aria-describedby`) yang andal.
- **Styling Engine:** **Tailwind CSS v4** yang sudah terpasang di proyek (`src/app/globals.css` menggunakan `@import "tailwindcss";` dan blok `@theme inline`), memanfaatkan token CSS variables semantik (`--background`, `--foreground`, `--primary`, `--destructive`, `--border`, `--ring`, dll.) untuk menjaga konsistensi desain.
- **Ikonografi:** **Lucide React** (`lucide-react` sudah terpasang di `package.json`), digunakan secara konsisten dengan ukuran standar `16px–20px` (`h-4 w-4` atau `h-5 w-5`) untuk tombol, navigasi, dan indikator status.

### 2.2 Prinsip Tema, Kontras, dan Ergonomi Sentuh (Bab 14 PRD)

Seluruh komponen `shadcn/ui` yang dikonfigurasi dan dikustomisasi wajib mematuhi batasan non-fungsional berikut:

1. **Tema *Light-First* Kontras Tinggi:**
   - Dioptimalkan untuk lingkungan meja kasir yang terang (pencahayaan toko/kafe) dan perangkat Android entry-level.
   - Selaras dengan fondasi warna M1 pada `src/app/globals.css` (`--background: #f8fafc`, `--foreground: #0f172a`, permukaan kartu putih `#ffffff`, garis batas `slate-200`, dan warna aksi utama hijau `emerald-600`/`emerald-700`).
2. **Kepatuhan WCAG 2.1 AA (Minimal 4,5:1):**
   - Rasio kontras teks normal terhadap latar belakang minimal **4,5:1** (teks besar/tebal minimal **3:1**), termasuk teks placeholder, label form, badge peran, dan pesan error.
   - **Tidak mengandalkan warna saja untuk status** (Bab 14 PRD): setiap status (Online/Offline, peran Pemilik/Manajer/Kasir, stok menipis, error, sukses) wajib disertai label teks eksplisit dan/atau ikon Lucide.
   - Mendukung pembesaran ukuran huruf peramban tanpa mematahkan tata letak (`rem`-based typography).
3. **Target Sentuh Minimal `44 × 44 px`:**
   - Setiap elemen interaktif (tombol, input, select, switch, item menu sidebar, tab kategori, tombol jumlah keranjang) wajib memiliki dimensi sentuh minimal **44 × 44 px** (`min-h-11 min-w-11`).
   - Untuk kontrol utama transaksi di layar kasir dan formulir mobile/tablet (tombol *Bayar*, kolom input, tombol item cepat), disarankan tinggi **48 px atau lebih** (`min-h-12`) agar mudah dioperasikan satu tangan (melanjutkan konvensi `min-h-[48px]` pada M1).
4. **Kejelasan Umpan Balik & Ketahanan Offline:**
   - Status koneksi dan antrean sinkronisasi selalu terlihat jelas di bilah atas (Bab 12.2 & `FR-OFF-05`).
   - Pesan error mengikuti pola bahasa Indonesia yang jelas dan dapat ditindaklanjuti sesuai Bab 12.4 PRD.

---

## 3. Pemetaan Komponen `shadcn/ui` per Modul / Layar (Bab 12.3 PRD)

Pemetaan berikut menghubungkan daftar layar pada **Bab 12.3 PRD** dan cerita pengguna (**US-01 s/d US-25**) dengan komponen `shadcn/ui` yang menjadi standar implementasi.

### 3.1 Login, Registrasi, dan Onboarding Awal (`US-01`, `US-02`)

Mencakup layar **Login** (`/login`), **Registrasi Bisnis** (`/register`), serta **Panduan Setup** (`/dashboard` — `OnboardingChecklist`).

| Area / Elemen (Bab 12.3) | Komponen `shadcn/ui` | Peran dan Ketentuan Penggunaan |
|---|---|---|
| Kontainer formulir autentikasi & kartu ringkasan | `Card` (`CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `CardFooter`) | Membungkus formulir login, pendaftaran usaha baru, dan kartu daftar persiapan usaha (*onboarding*). |
| Field email, kata sandi, nama usaha, nama pemilik | `Input`, `Label` | Tinggi minimal `48 px` (`min-h-[48px]`), terhubung lewat `htmlFor`, lengkap dengan tombol toggle tampil/sembunyi kata sandi (`min-h-11 min-w-11`). |
| Pilihan jenis usaha & zona waktu (`FR-ACC-01`) | `Select` (`SelectTrigger`, `SelectValue`, `SelectContent`, `SelectItem`) | Memilih jenis usaha (`retail`, `fnb`, `fashion`, `service`, `fresh_goods`, `other`) dan zona waktu (`Asia/Jakarta` WIB, `Asia/Makassar` WITA, `Asia/Jayapura` WIT). |
| Tombol masuk, daftar, dan aksi panduan setup | `Button` | Varian `default` (aksi utama), `outline`/`ghost` (toggle password & aksi sekunder), mendukung state `disabled` saat pengiriman data atau rate-limit aktif. |
| Pesan error login, validasi, & countdown rate-limit (`FR-ACC-07`) | `Alert` (`AlertTitle`, `AlertDescription`) | Varian `destructive` untuk kegagalan kredensial/jaringan serta menampilkan hitung mundur (`MM:SS`) saat HTTP `429` aktif. |
| Kemajuan panduan setup awal (`FR-ACC-02`) | `Progress`, `Badge`, `Button` | Menampilkan progres langkah persiapan bisnis (`accountCreated`, `profileConfigured`, `staffAdded`, `onboardingCompleted`). |

### 3.2 Dashboard Shell & Navigasi (`FR-ACC-04`, `FR-ACC-06`, `FR-OFF-05`)

Mencakup kerangka aplikasi terautentikasi pada `src/app/dashboard/layout.tsx` (`DashboardShell`) serta tampilan penolakan akses (`ForbiddenView`).

| Area / Elemen | Komponen `shadcn/ui` | Peran dan Ketentuan Penggunaan |
|---|---|---|
| Navigasi samping desktop & laci mobile/tablet | `Sidebar` (desktop `>= lg`) / `Sheet` (drawer slide-over `< lg`) | Menampilkan menu yang telah disaring sesuai RBAC (`Beranda`, `Kasir`, `Riwayat`, `Shift`, `Katalog`, `Stok`, `Laporan`, `Pengguna`, `Pengaturan`). Target sentuh tiap item navigasi minimal `44–48 px`. |
| Menu profil pengguna & tombol keluar (*logout*) | `DropdownMenu` (`DropdownMenuTrigger`, `DropdownMenuContent`, `DropdownMenuItem`, `DropdownMenuLabel`, `DropdownMenuSeparator`) | Menampilkan nama pengguna, email, tenant/outlet aktif, zona waktu, serta aksi **Keluar** (`POST /api/auth/logout`). |
| Penanda peran & status koneksi | `Badge` | Menampilkan peran pengguna (**Pemilik**, **Manajer**, **Kasir**) dan **status Online / Offline + jumlah antrean sinkronisasi** di bilah atas (Bab 12.2 & `FR-OFF-05`) dengan ikon + teks agar tidak bergantung pada warna saja. |
| Halaman akses ditolak (HTTP 403 di server) | `Card`, `Alert`, `Button` | Menggantikan tampilan statis `ForbiddenView` dengan komponen standar dan tombol kembali ke `/dashboard`. |

### 3.3 Layar Kasir, Pembayaran, & Shift (`US-04` s/d `US-09`, Bab 12.2 & 12.3 PRD)

Mengacu pada wireframe **Bab 12.2 (Tablet Lanskap)** — katalog di sisi kiri, keranjang di sisi kanan, bilah status di atas — serta adaptasi layar **HP** di mana keranjang menjadi panel yang muncul dari bawah.

| Layar / Elemen (Bab 12.2 & 12.3) | Komponen `shadcn/ui` | Peran dan Ketentuan Penggunaan |
|---|---|---|
| Pencarian cepat & scan barcode (`FR-CAT-05`, `FR-POS-01`) | `Command` / `Input` | Pencarian instan **< 200 ms** untuk 1.000+ item berdasarkan nama, SKU, atau barcode (kompatibel dengan scanner USB/Bluetooth mode keyboard-wedge pada Bab 18 PRD). |
| Filter kategori item (`FR-CAT-04`) | `Tabs` (`TabsList`, `TabsTrigger`, `TabsContent`) | Tab horizontal sentuh ramah jari (`Semua`, `Makanan`, `Minuman`, `Jasa`, dll.) untuk menyaring grid tombol cepat item favorit. |
| Daftar item katalog & daftar item keranjang | `ScrollArea` | Memisahkan area gulir katalog (kiri) dan daftar item keranjang (kanan) pada tablet lanskap sehingga ringkasan **Subtotal**, **Total**, tombol **Tahan**, dan tombol **BAYAR** tetap menempel dan selalu terlihat. |
| Panel keranjang di perangkat HP (Bab 12.2) | `Drawer` / `Sheet` (`side="bottom"`) | Di layar kecil (HP), ringkasan jumlah item & total tampil sebagai bilah ringkas di bawah yang dapat ditarik/dibuka menjadi `Drawer` (atau `Sheet` bawah) berisi daftar keranjang penuh dan tombol **BAYAR**. |
| Pembayaran tunai, non-tunai, & kembalian (`FR-PAY-01`, `FR-PAY-02`) | `Dialog` | Modal pembayaran berisi pilihan metode aktif (Tunai, QRIS, Transfer, Debit, e-Wallet), tombol nominal cepat pecahan rupiah, input uang diterima, tampilan **kembalian otomatis**, input **nomor referensi** non-tunai, serta tombol selesai/cetak struk. |
| Buka/tutup Shift & rekonsiliasi kas (`FR-SHF-01` s/d `FR-SHF-03`) | `Dialog` | Modal buka shift (modal kas awal) sebelum transaksi dimulai dan modal tutup shift (input hitungan kas fisik, kas diharapkan, dan selisih). |
| Konfirmasi **Void Manajer** (`US-21`, `FR-VOID-01`, `FR-ACC-08`) | `Dialog` (atau `AlertDialog`) | Meminta otorisasi peran Manajer/Pemilik (termasuk input PIN pada Fase 2) dan **alasan wajib** sebelum membatalkan transaksi melalui mutasi balik stok & log audit. |
| Tombol item cepat, kuantitas, Tahan, & Bayar | `Button` | Minimal `44 × 44 px` (tombol item cepat dan tombol **BAYAR** direkomendasikan `>= 48–56 px`), mencegah input desimal pada item bersatuan bulat (`FR-POS-02`). |

### 3.4 Katalog, Pengguna, Stok, Riwayat Transaksi, Laporan, & Pengaturan (`US-03`, `US-10` s/d `US-13`)

| Modul / Layar (Bab 12.3) | Komponen `shadcn/ui` | Peran dan Ketentuan Penggunaan |
|---|---|---|
| **Katalog**, **Pengguna**, **Stok**, **Riwayat Transaksi**, & **Laporan** | `Table` / `DataTable` | Menyajikan tabel item (harga, tipe barang/jasa, satuan, status aktif, riwayat perubahan harga `FR-CAT-06`), daftar staf & outlet, ledger mutasi stok append-only (`FR-STK-01`), daftar transaksi (filter tanggal/status & tombol cetak ulang struk `FR-POS-04`), serta ringkasan laporan harian/per item (`FR-RPT-01`, `FR-RPT-02`) dan log audit *read-only* (`FR-AUD-02`) dengan dukungan sorting & filtering. |
| Aktivasi modul & status item (`FR-SET-03`, `FR-CAT-03`, `FR-CAT-07`) | `Switch` | Mengaktifkan/menonaktifkan modul bisnis (**Stok**, **Shift**, **Pelanggan**, **Pajak**) di Pengaturan, pelacakan stok per item, status aktif item katalog (nonaktif tanpa hapus), dan status aktif akun staf. |
| Seluruh formulir CRUD & Pengaturan (`Katalog`, `Pengguna`, `Penyesuaian Stok`, `Pengaturan`) | `Form` (`react-hook-form` + `@hookform/resolvers/zod` + `zod`) | Mengintegrasikan komponen `Form` (`FormField`, `FormItem`, `FormLabel`, `FormControl`, `FormMessage`) dengan skema `zod` bersama klien-server (Bab 17 PRD). |
| Umpan balik aksi cepat | `Sonner` / `Toast` | Notifikasi ringkas non-blokir (`<Toaster />` di root layout) untuk aksi seperti item disimpan, stok disesuaikan, pengaturan struk tersimpan, atau struk dikirim ke printer. |
| Kondisi memuat data (*loading state*) | `Skeleton` | Placeholder tata letak saat mengambil daftar katalog, riwayat harga, mutasi stok, data pengguna, atau laporan harian agar tidak terjadi pergeseran tata letak (*layout shift*). |
| Form modal tambah/ubah item, penyesuaian stok dengan alasan wajib (`FR-STK-03`), & preview pengaturan | `Dialog` / `Sheet`, `Select`, `Textarea`, `Checkbox`, `Separator` | Memisahkan form tambah/ubah agar tabel tetap bersih di layar tablet dan desktop. |

---

## 4. Rencana Adopsi di Milestone Berikutnya (M2+)

Mengacu pada jadwal milestone pada **Bab 20.3 PRD** (*M1 Setup & Auth/RBAC -> M2 Katalog -> M3 Penjualan & Stok -> M4 UI Kasir/Struk/Shift -> M5 Laporan/Audit -> Fase 2 Offline & Fitur Lanjutan*), adopsi `shadcn/ui` dilaksanakan secara bertahap tanpa mengganggu fondasi M1 yang sudah berjalan.

### 4.1 Inisialisasi di Awal Milestone 2 (M2)

1. **Jalankan Inisialisasi CLI:**
   ```bash
   npx shadcn@latest init
   ```
   Konfigurasi disesuaikan dengan struktur proyek yang sudah ada:
   - Framework: **Next.js App Router** (`src/app/`)
   - Bahasa: **TypeScript** (`strict: true`)
   - CSS: **Tailwind CSS v4** pada `src/app/globals.css`
   - Direktori komponen UI: `src/components/ui` (alias `@/components/ui`)
   - Pustaka ikon: `lucide-react` (sudah terpasang)
   - Gaya dasar: *light-first* dengan pemetaan token warna utama ke palet `emerald` dan netral `slate` agar selaras dengan identitas KasirUMKM M1.
2. **Instalasi Dependensi Pendukung Komponen:**
   - Dependensi utilitas dari CLI `shadcn` (`class-variance-authority`, `clsx`, `tailwind-merge`, serta `@radix-ui/*` per komponen yang ditambahkan).
   - Paket integrasi formulir & tabel sesuai pemetaan Bab 3: `react-hook-form` + `@hookform/resolvers` (dipadukan dengan `zod` `^4.6.7` yang sudah ada), `sonner` (toast), `vaul` (untuk `Drawer` HP), `cmdk` (untuk `Command` pencarian kasir), dan `@tanstack/react-table` (bila fitur `DataTable` sorting/pagination diaktifkan).
3. **Pemasangan Komponen Dasar Gelombang Pertama (M2):**
   ```bash
   npx shadcn@latest add button input label card alert select switch table dialog form badge sonner skeleton
   ```

### 4.2 Refactor Bertahap Komponen UI M1

Agar kode M1 tidak terisolasi dengan pola styling manual yang berbeda dari fitur M2+, seluruh komponen M1 direfaktor secara bertahap pada M2 ke `src/components/ui/*` **tanpa mengubah kontrak API, RBAC server-side, atau skema validasi Zod yang sudah lolos uji**:

| Urutan | Modul M1 & Berkas Target | Komponen `shadcn/ui` Pengganti | Fokus Verifikasi |
|---|---|---|---|
| 1 | **`login`** (`src/app/login/page.tsx`, `src/components/auth/login-form.tsx`) | `Card`, `Input`, `Label`, `Button`, `Alert` | Countdown rate-limit HTTP 429, toggle password `>= 44 px`, pesan error jelas. |
| 2 | **`register`** (`src/app/register/page.tsx`, `src/components/auth/register-form.tsx`) | `Card`, `Form`, `Input`, `Label`, `Select`, `Button`, `Alert` | Select jenis usaha & zona waktu, error per-field dari API, tinggi input `>= 48 px`. |
| 3 | **`dashboard` shell & onboarding** (`src/components/dashboard/dashboard-shell.tsx`, `onboarding-checklist.tsx`, `forbidden-view.tsx`) | `Sidebar` / `Sheet`, `DropdownMenu`, `Badge`, `Card`, `Progress`, `Button`, `Alert` | Drawer navigasi mobile/tablet, filter menu RBAC, badge peran Pemilik/Manajer/Kasir. |
| 4 | **`users`** (`src/app/dashboard/users/page.tsx`, `src/components/dashboard/users-management.tsx`) | `Table`, `Dialog`, `Form`, `Input`, `Select`, `Checkbox`, `Badge`, `Button`, `Sonner` | Tambah staf, ubah peran, aktif/nonaktif akun, pilihan outlet, umpan balik toast. |
| 5 | **`settings`** (`src/app/dashboard/settings/page.tsx`, `src/components/dashboard/tenant-settings-form.tsx`) | `Card`, `Form`, `Input`, `Textarea`, `Select`, `Switch`, `Button`, `Sonner` | Switch 4 modul (`moduleStock`, `moduleShift`, `moduleCustomer`, `moduleTax`), lebar struk `58`/`80 mm`. |

### 4.3 Peta Penambahan Komponen M2 – Fase 2

| Milestone (Bab 20.3 PRD) | Fokus Fungsional | Penambahan Komponen `shadcn/ui` |
|---|---|---|
| **M2** — Katalog, satuan, kategori, riwayat harga | Inisialisasi `shadcn/ui`, refactor UI M1 (`login`, `register`, `users`, `settings`), CRUD item barang/jasa & riwayat harga. | `button`, `input`, `label`, `card`, `alert`, `select`, `switch`, `table`, `dialog`, `form`, `badge`, `sonner`, `skeleton`, `dropdown-menu`, `sheet`, `progress`, `textarea`, `checkbox` |
| **M3 – M4** — Penjualan, pembayaran, stok dasar, UI kasir, struk, shift | Layar kasir tablet lanskap & drawer HP, pencarian cepat `< 200 ms`, pembayaran tunai/non-tunai, buka/tutup shift, riwayat transaksi & cetak ulang struk. | `command`, `tabs`, `scroll-area`, `drawer`, `separator`, `alert-dialog` |
| **M5** — Laporan dasar, audit, analitik, panduan onboarding | Laporan harian/per item dengan filter tanggal, ekspor, serta tampilan log audit *read-only* khusus Pemilik. | `popover`, `calendar` (filter rentang tanggal), penyempurnaan `DataTable` |
| **Fase 2** — Offline sync, varian, void/refund, pelanggan, multi-outlet | Indikator antrean transaksi offline & resolusi error sync, modal otorisasi PIN/Void Manajer, stok opname, dan manajemen pelanggan. | Perluasan `Badge` status sinkronisasi, `Dialog` otorisasi PIN/Void, `Sheet` antrean transaksi offline |

### 4.4 Kriteria Penerimaan UI per Komponen (*Checklist* Pra-Rilis)

Setiap komponen atau layar baru yang dibangun menggunakan `src/components/ui/*` dinyatakan selesai apabila memenuhi butir berikut:

- [ ] Menggunakan primitif `src/components/ui/*` dan ikon `lucide-react` (tidak menduplikasi styling manual untuk tombol, modal, select, atau switch).
- [ ] Seluruh target sentuh interaktif berukuran minimal `44 × 44 px` dan teruji di viewport HP (`360px`) maupun tablet lanskap (`1024px`).
- [ ] Kontras teks dan elemen fokus (`focus-visible`) memenuhi WCAG 2.1 AA (`>= 4,5:1`), serta status selalu disertai teks/ikon (tidak warna saja).
- [ ] Validasi form klien memakai skema Zod bersama (`react-hook-form` + `zod`) dan tetap konsisten dengan validasi otoritatif di server.
