# DESIGN.md: KasirUMKM Design System

> **Reading this as:** Web & tablet multi-tenant SaaS POS (Point of Sale) application for Indonesian UMKM cashiers, managers, and business owners, in a calm minimalist-flat operational language, dial **ENERGY 1 / RHYTHM 2 / MOTION 1**.

## 1. Dials & Identity

- **ENERGY:** `1 (Calm)`: Kasir bekerja cepat di jam sibuk; tampilan tenang dan bebas distraksi mencegah salah ketik harga atau kuantitas.
- **RHYTHM:** `2 (Consistent with intentional breaks)`: Layar back-office konsisten memakai shell navigasi terkelompok, sedangkan layar Kasir POS menggunakan split grid layar penuh, dan kartu KPI menonjolkan satu metrik keputusan utama (`Omzet Hari Ini` / `Total Penjualan`) lebih besar daripada metrik pendukung.
- **MOTION:** `1 (Hover & functional state transitions only)`: Tidak ada animasi dekoratif berulang (`animate-ping`/`animate-pulse`), parallax, atau fade-up massal. Transisi terbatas pada hover, `:focus-visible`, modal open/close, dan drawer keranjang mobile, serta dinonaktifkan di bawah `prefers-reduced-motion: reduce`.
- **Identity Motif:** Sudut tegas terstruktur (`8px` kontrol, `12px` kartu, `16px` modal) + aksen tunggal solid **Prussian Slate** `#1F3E5A` di atas kanvas hangat **Ivory** `#F9F9F7` khusus pada aksi transaksi utama (`BAYAR`, `Simpan`, navigasi aktif) dan kode struk monospace tabular (`tabular-nums`), dengan warna status fungsional (`Shift Aktif`, `Lunas`, `Stok Menipis`, `Void`) terpisah dari aksen brand.

## 2. One-Line Design Reasons (R-31)

- **Color (`#1F3E5A` Prussian Slate + `#F9F9F7` Ivory neutrals):** Dipilih untuk operasional multi-usaha (F&B, ritel, jasa) selama shift 8 jam; warna solid tanpa gradien, kontras AAA (`11.08:1` dengan teks putih), teduh di bawah lampu toko terang, dan tidak mendistorsi warna foto menu makanan/minuman. Status fungsional (`#166534` hijau sukses, `#92400E` kuning peringatan, `#BE123C` merah void) dipisahkan tegas dari warna brand agar makna status tetap langsung terbaca.
- **Theme (Light-first fixed, `R-21`):** Meja kasir ritel/F&B umumnya terang sehingga latar terang hangat (`#F9F9F7`) meminimalkan silau pantulan layar kaca; mode gelap tidak dipaksakan karena tidak diminta pengguna. Blok CSS `.dark` di `src/app/globals.css` sengaja dinonaktifkan untuk MVP (`color-scheme: light`) dan disimpan untuk kemungkinan fitur masa depan.
- **Typography (`Plus Jakarta Sans` + `JetBrains Mono`, `R-06`):** `Plus Jakarta Sans` dipilih karena bentuk huruf geometris-humanisnya terbaca jelas pada layar HP/tablet dan teks Bahasa Indonesia; `JetBrains Mono` dibatasi khusus untuk kode struk (`INV-...`), SKU, angka stok desimal, dan layout thermal 58/80mm agar kolom angka sejajar (`tabular-nums`).
- **Icons (Uniform 1.75px stroke geometric outline SVG, `R-04`):** Dipilih satu set ikon outline fungsional untuk memperjelas aksi kasir (cari, keranjang, cetak, tutup kasir, ceklist, peringatan, silang) tanpa mencampur glyph teks Unicode (`●`, `▲`, `×`, `✓`, `★`) maupun ikon AI dekoratif.
- **Badges (`R-09`):** Capsule badge hanya digunakan untuk status operasional nyata (`Shift Pagi · Aktif`, `Sisa 4`, `Habis`, `Dibatalkan`, `Pemilik`), selalu berpasangan ikon/bentuk + teks (bukan warna saja), dan tidak dipakai sebagai eyebrow dekoratif di atas judul. Mode tampilan kasir (`Padat | Foto`) memakai segmented toggle, bukan pill pasif.
- **Layout & KPI Hierarchy (`R-14`, `R-05`):** Layar `Beranda` dan `Laporan` menempatkan metrik keputusan utama (`Omzet Hari Ini` / `Total Penjualan`) dengan skala lebih besar daripada metrik pendukung; grafik batang selalu menyertakan sumbu Y, nilai bar, satuan Rupiah, dan pertanyaan di judul.
- **Photo Menu Mode (`R-39`, `R-40`):** Tersedia opsional di samping mode padat (`Padat | Foto`) agar usaha F&B bisa mengenali produk cepat, dengan frame rasio `4:3` (`aspect-[4/3]`) supaya foto `1152x864` tidak terpotong berlebihan (~0% crop vs ~32% pada `1.97:1`).
- **Flat Elevation & Border (`R-12`):** Mayoritas permukaan rata tanpa shadow besar; batas kontrol interaktif (input, tombol sekunder, tab) memakai `#647280` (`4.93:1` pada putih, `4.68:1` pada kanvas) agar tegas di layar terang, sementara `#D8DBD7` dibatasi sebagai pemisah dekoratif tabel/kartu.

## 3. Verified Color Tokens (WCAG 2.x Computed)

| Token | Hex | Pemakaian | Kontras Terukur |
|---|---|---|---|
| `bg/canvas` | `#F9F9F7` | Latar halaman utama (Ivory hangat) | Base |
| `bg/surface` | `#FFFFFF` | Kartu, panel, input, modal | Base |
| `bg/subtle` | `#F0F1EE` | Header tabel, chip netral, sidebar, stepper bg | Base |
| `bg/accent-soft` | `#EEF4F8` | Highlight kartu aktif, chip metode bayar terpilih | Base |
| `text/primary` | `#121921` | Judul, harga, isi utama | `17.70:1` (white), `16.79:1` (canvas), `15.61:1` (subtle) |
| `text/secondary` | `#414D59` | Label, deskripsi, header tabel | `8.64:1` (white), `8.20:1` (canvas), `7.62:1` (subtle) |
| `text/muted` | `#54616E` | Hint, SKU, caption, placeholder | `6.34:1` (white), `6.01:1` (canvas), `5.59:1` (subtle) |
| `text/on-dark` | `#CBD5E1` | Subjudul panel gelap Auth (`#121921`) | `11.92:1` on `#121921` |
| `text/on-dark-muted` | `#94A3B8` | Footer/caption panel gelap Auth | `6.90:1` on `#121921` |
| `border/control` | `#647280` | Border input, tombol sekunder, focus base | `4.93:1` (white), `4.68:1` (canvas), `4.35:1` (subtle) |
| `border/default` | `#D8DBD7` | Garis pemisah kartu & baris tabel (non-input) | Dekoratif |
| `border/accent` | `#A8C0D6` | Border lembut pada permukaan `bg/accent-soft` | Dekoratif |
| `brand/primary` | `#1F3E5A` | Tombol utama, nav aktif, focus ring, harga terpilih | `11.08:1` (white), `10.51:1` (canvas), `9.99:1` (soft) |
| `brand/primary-hover` | `#162D42` | Hover/pressed tombol utama | `14.11:1` dengan putih |
| `status/success-text` | `#166534` | Teks & border `Shift Aktif` / `Lunas` di atas `#F0FDF4` | `6.81:1` |
| `status/warning-text` | `#92400E` | Teks di atas `#FFFBEB` (border `#B45309`) | `6.84:1` teks, `4.84:1` border |
| `status/danger-text` | `#BE123C` | Teks di atas `#FFF1F2` / tombol void | `5.72:1` on soft, `6.29:1` dengan putih |
| `status/info-text` | `#075985` | Teks di atas `#F0F9FF` (border `#0369A1`) | `7.09:1` teks, `5.57:1` border |
| `chart/bar-primary` | `#1F3E5A` | Batang chart hari tertinggi / aktif | `11.08:1` on `#FFFFFF` |
| `chart/bar-secondary` | `#4A6D8C` | Batang chart hari reguler | `5.44:1` on `#FFFFFF` |

## 4. Typography, Spacing & Radius Scale

- **Minimum Font Size:** `12px` untuk seluruh UI desktop, tablet, dan mobile (kecuali preview cetak thermal fisik `58mm` yang dapat memakai `10–11px` monospace sesuai lebar kertas cetak).
- **Spacing Scale:** `4 / 8 / 12 / 16 / 20 / 24 / 32 / 48 px`.
- **Radius Tokens (`R-11`):**
  - Control (input, button, tab, stepper): `8px`
  - Card & menu tile: `12px`
  - Modal / drawer sheet: `16px`
  - Status badge (khusus status semantik): `999px`
- **Touch Targets (`R-03`):**
  - Minimum semua tombol, tab, stepper `-`/`+`, tombol tutup, dan link ikon: **`44x44 px`** dengan jarak antar target `>= 8px`.
  - Tombol primer form: `48px` tinggi.
  - CTA transaksi utama (`BAYAR · F4`): `56px` tinggi.

## 5. Interaction, Focus & Accessibility Specs (R-26, R-32, R-39)

- **Focus Ring:** `:focus-visible` memakai `outline: 2px solid #1F3E5A; outline-offset: 2px;` (rasio `11.08:1` terhadap putih, `10.51:1` terhadap kanvas). Dilarang `outline: none` tanpa pengganti.
- **Cursor & Semantics:** Elemen interaktif aktif memakai `cursor: pointer`, elemen disabled memakai `cursor: not-allowed` + atribut `disabled` (bukan sekadar opacity). Aksi memakai `<button type="button">`, navigasi memakai `<a href="...">`.
- **Labels & Names:** Semua input memiliki `<label>` terlihat (`for`/`id`). Tombol ikon saja (seperti tutup modal `X`, menu drawer mobile, stepper `-`/`+`) wajib `aria-label` deskriptif.
- **Keyboard Shortcuts Kasir:**
  - `F2`: Fokus pencarian produk / scanner barcode.
  - `F4`: Buka modal pembayaran (ketika keranjang berisi `>= 1` item).
  - `Escape`: Tutup modal pembayaran, tutup shift, drawer keranjang mobile, atau drawer navigasi.
  - `Tab` / `Shift+Tab`: Urutan visual kiri-ke-kanan, atas-ke-bawah.
- **Control States:** Setiap tombol dan input wajib mendefinisikan 5 state: `Default`, `Hover` (`#162D42` untuk primer / `#F0F1EE` untuk sekunder), `Active/Pressed`, `Focus-Visible` (ring `#1F3E5A`), dan `Disabled` (`#D8DBD7` bg / `#54616E` text).

## 6. Media & Performance Guidelines (R-39, R-40)

- **Aspect Ratio:** Frame foto menu wajib `4:3` (`aspect-[4/3]`, contoh `256x192` atau `240x180`) selaras dengan rasio sumber `1152x864 px`.
- **HTML Attributes:** Setiap `<img>` wajib `width`/`height` eksplisit dan `alt` deskriptif (mis. `alt="Nasi Goreng Kampung"`). Gambar dekoratif memakai `alt=""`.
- **Format & Ukuran:** File `public/images/menu/*.jpg` (saat ini `400–609 KB`) disarankan dikonversi/disajikan sebagai `WebP` terkompresi (`~35–70 KB` per thumbnail `480x360`) saat diimplementasikan di produksi; jangan klaim skor Lighthouse/Web Vitals sebelum diukur langsung (`R-36`).
- **Late Content:** Kartu menu mereservasi tinggi `aspect-[4/3]` agar zero layout shift (CLS) saat foto dimuat.

## 7. Prototype Data Policy (R-17, R-23, R-38)

- Semua angka penjualan, stok contoh, nama usaha (`[CONTOH] Warung Nusantara`), alamat, serta data pengguna di mockup Figma wajib diberi label `[CONTOH DATA]` atau memakai placeholder form jujur (`email@usaha.id`, `Nama Usaha Anda`, `[LOGO]`).
- Tidak ada klaim waktu/performa yang belum diuji (`<= 15 menit`, `kurang dari 30 menit`) pada layar autentikasi.

## 8. Cakupan MVP vs Phase 2 (R-31)

- **Termasuk MVP Online Mode:** Transaksi tunai/QRIS/transfer, decimal qty (3 desimal), modul Shift & Stok opsional, cetak thermal 58/80mm, void manajer/pemilik, impor CSV katalog, riwayat harga, laporan 4 tab, log audit owner-only, logo tenant, persistensi keranjang `localStorage`.
- **Sengaja di luar MVP (Phase 2):** Diskon per item/nota, catatan pesanan dapur (mis. *"tanpa pedas"*), tipe order (*Dine-in / Takeaway*), nama pelanggan/meja, serta antrean sinkronisasi offline (IndexedDB/PWA).
