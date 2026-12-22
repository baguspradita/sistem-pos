# Wireframe Ukuran Nyata: Layar Kasir (M4)

**Status:** acuan desain. Belum ada komponen kasir yang ditulis.
**Referensi:** `docs/PRD-ADDENDUM-UI.md`, `docs/PROGRESS.md` bagian 5, `src/app/globals.css`.

Angka di dokumen ini adalah piksel CSS pada skala 1x. Semua ukuran turunan diambil dari satu skala, bukan angka acak: 4, 8, 12, 16, 20, 24, 32, 36, 44, 48, 56, 64, 72, 88.

---

## 1. Target Layar dan Breakpoint

| Nama | Viewport | Layout | Kolom katalog | Panel keranjang |
|---|---|---|---|---|
| Tablet kecil | 1024 x 768 | Dua kolom, tanpa sidebar | 3 | 420 |
| Tablet | 1180 x 820 | Dua kolom, tanpa sidebar | 3 (xl baru aktif di 1280) | 420 |
| Desktop | 1280 x 800 | Dua kolom, tanpa sidebar | 4 | 420 |
| HP besar | 390 x 844 | Satu kolom, bottom bar | 2 | Sheet 85vh |
| HP minimum | 360 x 640 | Satu kolom, bottom bar | 2 | Sheet 85vh |

Alasan tanpa sidebar: layar kasir punya satu pekerjaan, yaitu menyelesaikan transaksi. Navigasi ke katalog atau laporan bukan bagian dari pekerjaan itu, jadi tempatnya di menu akun, bukan di rel permanen yang memakan 240 px.

---

## 2. Kerangka Global Tablet 1024 x 768

```
+--------------------------------------------------------------------------+
| TOP BAR 56                                                            [A] |
+--------------------------------------------+-----------------------------+
|                                            | KERANJANG  420              |
| KATALOG  604                               |                             |
| padding 20                                 | header 44                   |
|                                            |-----------------------------|
| [ Tab kategori 44 ]                        | baris item 88               |
|                                            | baris item 88               |
| [ Cari produk 44 ]                         | baris item 88               |
|                                            | baris item 88               |
| +--------+ +--------+ +--------+           | baris item 88               |
| | 180    | | 180    | | 180    |           | (sisa 52 px)                |
| | 112    | | 112    | | 112    |           |-----------------------------|
| +--------+ +--------+ +--------+           | footer 176                  |
| +--------+ +--------+ +--------+           | Total        Rp 128.500     |
| | 112    | | 112    | | 112    |           | [      BAYAR  64      ]     |
| +--------+ +--------+ +--------+           |                             |
| +--------+ +--------+ +--------+           |                             |
| +--------+ +--------+ +--------+           |                             |
+--------------------------------------------+-----------------------------+
```

Hitungan yang harus cocok:

- Tinggi konten = 768 - 56 = 712.
- Katalog = 1024 - 420 = 604. Isi katalog = 604 - 40 (padding 20 kiri kanan) = 564.
- Kartu katalog = (564 - 2 x 12) / 3 = 180.
- Baris yang terlihat: tab 44 + gap 12 + search 44 + gap 12 = 112 dari atas. Sisa tinggi grid = 712 - 20 - 112 - 20 = 560. Kartu 112 dengan gap 12 memberi 4 baris penuh (484) dan sisa 76 px untuk baris kelima yang terpotong.
- Keranjang: 420 dengan padding 16 sehingga isi 388.
- Footer keranjang = 16 + 20 (label) + 40 (total) + 8 + 64 (tombol) + 16 + garis 1 = 165, dibulatkan 176 dengan jarak aman.
- Daftar item = 712 - 44 - 176 = 492, cukup 5 baris 88 px dan sisa 52 px.

Pada 1280 lebar, katalog menjadi 860, isi 820, empat kartu (820 - 36) / 4 = 196.

---

## 3. Top Bar (56 px)

```
+--------------------------------------------------------------------------+
| [logo 28] Nama Usaha   [Outlet v]  [Kasir: Shift Pagi]      [Cari 320] [A]|
|  8   12        16         8   12      8        12            8      8  8 |
+--------------------------------------------------------------------------+
```

| Elemen | Ukuran | Catatan |
|---|---|---|
| Tinggi bar | 56 | `h-14`, border bawah 1 px |
| Logo | 28 x 28 | Nama usaha 15 px semibold |
| Pengalih outlet | 36 tinggi, lebar mengikuti nama | Hanya dirender bila pengguna punya lebih dari satu outlet |
| Badge shift | 28 tinggi, padding 10 | Teks 12 px, bukan titik warna |
| Tombol cari | 44 x 44 ikon, atau field 320 x 40 | Di tablet field, di HP hanya ikon |
| Menu akun | 44 x 44 | `DropdownMenu`, berisi Pengaturan, Katalog, Keluar |

Fokus pertama saat layar dibuka adalah field cari, sehingga scanner barcode langsung bekerja tanpa klik.

Di HP, top bar hanya memuat nama usaha, tombol pengalih outlet berbentuk ikon 44 x 44 (bila pengguna punya lebih dari satu outlet), badge shift, dan menu akun. Field cari di top bar disembunyikan karena ruangnya tidak cukup; pencarian memakai field 44 px di bawah tab kategori, dan scanner tetap bekerja karena field itu menerima fokus pertama.

---

## 4. Katalog (604 x 712)

### 4.1 Tab kategori

Tinggi 44, jarak antar tab 8, scroll horizontal bila lebih dari 6 kategori. Tab aktif memakai latar solid dan teks kontras, bukan hanya garis bawah tipis, karena di tablet garis 2 px sulit terlihat.

```
[ Semua ] [ Minuman ] [ Makanan ] [ Rokok ] [ Lain-lain ]  ->
```

### 4.2 Kolom pencarian

Tinggi 44, ikon 16 di kiri, placeholder "Cari nama atau scan barcode". Tombol X 32 x 32 muncul saat ada isi. Tekan F2 atau `/` memfokuskan field ini.

### 4.3 Kartu produk

```
+----------------------+  180 x 112 minimum
| Nama produk dua      |  padding 12
| baris maksimal       |
|                      |
| Rp 12.000     [3]    |  harga 18 px semibold tabular
+----------------------+  badge stok 20 tinggi
```

- Lebar 180 (tablet) atau 196 (desktop), tinggi minimum 112, tumbuh bila nama butuh dua baris.
- Nama 14 px medium, `line-clamp-2`, tinggi baris 18.
- Harga 18 px semibold `tabular-nums` di kiri bawah.
- Badge stok 12 px hanya muncul bila stok <= 5 atau stok habis.
- Ketuk di mana saja menambah 1 ke keranjang. Umpan balik: keranjang bergetar halus 120 ms atau toast singkat, dan harga total berubah.
- Stok habis: kartu `disabled` dengan label "Habis", bukan disembunyikan, agar kasir tahu produk ada tapi kosong.
- Fokus keyboard: `Enter` atau `Space` menambah 1, tampil cincin fokus 2 px.

---

## 5. Panel Keranjang (420 x 712)

```
+------------------------------------------+
| Keranjang            5 item       [Hapus]|  44
+------------------------------------------+
| Kopi Susu                           88    |
| Rp 18.000                    Rp 36.000    |
| [ - 44 ] [ 2 ] [ + 44 ]            [x 44] |
+------------------------------------------+
```

| Elemen | Ukuran | Catatan |
|---|---|---|
| Header | 44 | Jumlah item 13 px, tombol hapus semua 44 tinggi |
| Baris | 88 minimum | Nama 14 px medium satu baris + ellipsis |
| Harga satuan | 13 px muted | Di bawah nama |
| Stepper | Tombol 44 x 44, angka 32 lebar | Angka 16 px tabular, tengah |
| Total baris | 15 px semibold tabular | Rata kanan |
| Hapus baris | 44 x 44 ikon | `aria-label="Hapus Kopi Susu"` |
| Footer | 176 | Lihat 5.1 |

Batas praktis: 999 baris di klien. Di atas itu keranjang tetap jalan tetapi daftar memakai `ScrollArea` dengan tinggi tetap.

### 5.1 Footer total

```
+------------------------------------------+
| Subtotal                     Rp 128.500   |  20
| TOTAL                        Rp 128.500   |  40, 36 px semibold tabular
| [               BAYAR  64              ] |  64
+------------------------------------------+
                                         16 padding bawah
```

Tombol BAYAR memakai `size="lg"` yang di-override tinggi 64, teks 18 px semibold. Bila keranjang kosong, tombol `disabled` dengan label "Bayar", bukan hilang, supaya posisi tidak melompat.

---

## 6. Dialog Pembayaran (Tablet)

Lebar 480, tinggi maksimum 90vh, padding 24.

```
+--------------------------------------------+
| Pembayaran                            [x]  |  56
| Total  Rp 128.500                          |  48
| [ Tunai ] [ QRIS ] [ Transfer ]            |  44
| Uang diterima                              |  20
| [ Rp 150.000                        ]      |  56
| [ 20.000 ] [ 50.000 ] [ 100.000 ] [ Pas ]  |  44
| Kembalian                    Rp 21.500     |  72, 28 px semibold
| [        Simpan pembayaran 56         ]    |  56
+--------------------------------------------+
```

| Elemen | Ukuran |
|---|---|
| Header dialog | 56 |
| Angka total | 28 px semibold tabular |
| Tab metode | 44 |
| Input nominal | 56, teks 20 px tabular, `inputMode="numeric"` |
| Chip uang cepat | 44 tinggi, minimal 96 lebar |
| Blok kembalian | 72, angka 28 px |
| Tombol simpan | 56 |

Aturan tampilan:

- Metode tunai: tampilkan chip uang cepat dan blok kembalian. Tombol simpan `disabled` selama uang diterima kurang dari total, dengan teks bantuan "Kurang Rp 12.000".
- Metode non-tunai: sembunyikan chip dan kembalian, input berubah jadi "Nominal diterima (opsional)" untuk mencatat nominal yang masuk. Tombol simpan langsung aktif.
- Saat menyimpan: tombol berubah menjadi "Menyimpan..." dengan spinner 16 px dan `disabled` untuk mencegah klik ganda. Idempotency key dibuat sekali saat dialog dibuka, bukan saat tombol ditekan.
- Sukses: dialog berganti ke pratinjau struk dalam satu panel, tanpa menutup lalu membuka dialog baru.

---

## 7. Layout HP 390 x 844

```
+----------------------------------------+
| TOP BAR 56                             |
+----------------------------------------+
| [ Cari atau scan ]  44                 |
| +--------+ +--------+                  |
| | 173    | | 173    |                  |
| | 112    | | 112    |                  |
| +--------+ +--------+                  |
|         (scroll)                       |
+----------------------------------------+
| 3 item        Rp 42.000   [BAYAR 56]   |  bottom bar 72
+----------------------------------------+
```

- Padding 16, grid 2 kolom, gap 12, kartu (358 - 12) / 2 = 173.
- Bottom bar 72 dengan border atas, total 16 px tabular, tombol bayar 56 tinggi dan 168 lebar.
- Ketuk area total membuka `Sheet side="bottom"` tinggi 85vh berisi keranjang.
- Sheet: handle 4 x 36 di tengah atas, header 44, daftar item, footer 176 dipatok di bawah. `Escape` dan tombol tutup 44 x 44.
- Setelah bayar, struk tampil sebagai sheet penuh, bukan dialog.

---

## 8. Shift

**Buka kasir:** `Dialog` lebar 420, input saldo awal 56, teks bantuan "Uang di laci sebelum transaksi pertama", tombol 56.

**Tutup kasir:** `Dialog` lebar 520.

```
+------------------------------------------+
| Tutup kasir                          [x] |
| Saldo awal              Rp   200.000     |
| Penjualan tunai         Rp 1.850.000     |
| Seharusnya di laci      Rp 2.050.000     |
| Kas fisik               [ Rp 2.000.000 ] |
| Selisih                 -Rp   50.000     |
| Catatan (wajib bila selisih)             |
| [                                    ]   |
| [ Batal 44 ]            [ Tutup 44 ]     |
+------------------------------------------+
```

Selisih negatif berwarna merah teks, positif hijau, nol netral, dan selalu disertai tanda plus atau minus plus kata "kurang" atau "lebih". Warna tidak dipakai sendirian.

---

## 9. Void

`AlertDialog` lebar 440, judul "Batalkan transaksi INV-20261211-0007", `Textarea` 96 untuk alasan wajib (minimal 5 karakter), tombol 44: "Kembali" dan "Batalkan transaksi". Tombol destruktif memakai varian merah, bukan `default`.

---

## 10. Struk dan Cetak

Lebar kertas mengikuti `tenants.receipt_width`: 58 mm atau 80 mm. Area cetak 48 mm dan 72 mm dengan margin 5 mm per sisi.

```
        NAMA USAHA            12 px semibold, tengah
        Alamat singkat         9 px, tengah
        --------------------------------
        INV-20261211-0007      10 px tabular
        11 Des 2026 14:32      10 px
        Kasir: Sari            10 px
        --------------------------------
        Kopi Susu      2 x 18.000
                        36.000
        --------------------------------
        TOTAL             128.500
        Tunai             150.000
        Kembali            21.500
        --------------------------------
        Terima kasih           9 px
```

- Font struk memakai monospace 10 px karena printer termal butuh lebar karakter tetap agar kolom angka rata.
- `@media print` menyembunyikan seluruh UI kecuali area struk, tanpa `position: fixed` pada konten utama.
- Tombol "Cetak" memanggil `window.print()` dari dialog pratinjau. Tidak ada `window.open`.

---

## 11. Urutan Fokus dan Keyboard

| Urutan | Elemen | Kunci |
|---|---|---|
| 1 | Field cari | `/` atau F2 |
| 2 | Tab kategori | Panah kiri kanan |
| 3 | Kartu katalog | Panah, Enter menambah |
| 4 | Baris keranjang | Tab |
| 5 | Tombol BAYAR | Enter, atau F4 dari mana saja |
| 6 | Dialog pembayaran | Esc menutup, Tab terkurung di dialog |

Saat dialog terbuka, fokus kembali ke elemen pemicu setelah dialog ditutup. Tidak ada shortcut yang menimpa input teks selain Esc.

---

## 12. Daftar State

### 12.1 Katalog

| State | Kondisi | Tampilan | Aksi |
|---|---|---|---|
| Loading | Fetch pertama | 6 `Skeleton` kartu 180 x 112 | Tidak ada |
| Kosong | Tenant belum punya produk | Ilustrasi garis sederhana, teks "Belum ada produk", tombol "Buka Katalog" 44 | Navigasi ke `/dashboard/catalog` |
| Tanpa hasil | Pencarian tidak cocok | "Tidak ada produk untuk 'kopi'", tombol "Hapus pencarian" | Reset query |
| Error | Request gagal | "Katalog gagal dimuat. Periksa koneksi." tombol "Coba lagi" 44 | Refetch |
| Stok habis | Stok 0 | Kartu disabled, label "Habis" | Tidak bisa ditambah |

### 12.2 Keranjang

| State | Kondisi | Tampilan | Aksi |
|---|---|---|---|
| Kosong | Belum ada item | "Scan barcode atau pilih produk" | Fokus ke pencarian |
| Terisi | Ada item | Daftar item + total | Ubah qty, hapus |
| Stok kurang | Qty melebihi stok | Toast "Stok Kopi Susu tinggal 3", qty dikembalikan ke batas | Tetap di keranjang |
| Harga berubah | Total server beda | Toast "Harga berubah, total disesuaikan" dan total baru | Lanjut bayar |
| Shift belum dibuka | Belum ada shift aktif | Panel keranjang diganti ajakan "Buka kasir dulu" | Buka dialog shift |

### 12.3 Pembayaran

| State | Kondisi | Tampilan | Aksi |
|---|---|---|---|
| Siap | Total > 0 | Dialog pembayaran | Pilih metode |
| Kurang bayar | Nominal < total | Tombol simpan disabled, "Kurang Rp 12.000" | Ubah nominal |
| Pas | Nominal = total | Kembalian Rp 0 | Simpan |
| Kembalian | Nominal > total | Blok kembalian besar | Simpan |
| Menyimpan | Request berjalan | Tombol "Menyimpan...", disabled | Tunggu |
| Sukses | Server 201 | Pratinjau struk + tombol cetak dan "Transaksi baru" | Cetak atau lanjut |
| Gagal | 4xx/5xx | Pesan spesifik dari server, tombol "Coba lagi" | Ulangi dengan idempotency key sama |
| Ganda | Klik ganda | Tidak mungkin, tombol terkunci sejak klik pertama | Tidak ada |

### 12.4 Shift

| State | Kondisi | Tampilan |
|---|---|---|
| Belum ada shift | Kasir belum buka | Dialog buka kasir wajib, layar kasir tidak bisa dipakai |
| Aktif | Shift berjalan | Badge "Shift Pagi" di top bar |
| Selisih nol | Kas fisik cocok | Baris "Selisih Rp 0" netral |
| Selisih kurang | Kas fisik < seharusnya | Teks merah dengan kata "kurang" |
| Selisih lebih | Kas fisik > seharusnya | Teks hijau dengan kata "lebih" |
| Gagal tutup | Server menolak | Tetap di dialog, pesan alasan |

### 12.5 Void dan Struk

| State | Kondisi | Tampilan |
|---|---|---|
| Tanpa izin | Kasir menekan void | Tombol tidak dirender untuk kasir, bukan tombol disabled |
| Alasan kosong | Submit tanpa alasan | Pesan di bawah field, tombol tetap disabled |
| Sukses void | Server 200 | Baris ditandai "Dibatalkan", toast sukses |
| Sudah dibatalkan | Void kedua | Tombol tidak tersedia |
| Cetak gagal | Browser memblokir | Pesan "Izinkan dialog cetak lalu coba lagi" |

---

## 13. Token Ukuran Ringkas

| Kategori | Nilai |
|---|---|
| Tinggi kontrol | 32 (sekunder), 36 (top bar), 44 (minimum sentuh), 48 (tab), 56 (input besar, tombol aksi), 64 (BAYAR tablet), 72 (bottom bar HP) |
| Padding layar | 16 (HP), 20 (tablet), 24 (desktop) |
| Gap grid | 12 (tablet), 16 (desktop) |
| Radius | 8 untuk kontrol, 12 untuk kartu, 16 untuk sheet dan dialog, penuh hanya untuk badge |
| Tipografi | 12 (label), 13 (sekunder), 14 (nama), 15 sampai 16 (isi), 18 (harga), 28 (total dialog), 36 (total utama) |
| Angka | Semua nominal `tabular-nums`, tanpa desimal, pemisah ribuan titik |

---

## 14. Keputusan dan Alasannya

- Panel keranjang 420 px: cukup untuk nama dua kata plus stepper plus total tanpa memotong, dan menyisakan 604 px katalog yang masih menampung tiga kartu.
- Tanpa sidebar: pekerjaan kasir hanya satu, dan rel 240 px akan mengurangi katalog sampai dua kolom di tablet 1024.
- Stepper 44 x 44: memenuhi target sentuh dan tetap muat di baris 88 dengan dua tingkat teks.
- Nomor uang 36 px: terbaca dari jarak satu lengan di meja kasir tanpa perlu zoom.
- Warna hanya untuk status: aksen emerald dipakai pada aksi utama, merah pada void dan selisih kurang, supaya mata kasir langsung tertuju ke yang penting.
- Monospace hanya di struk: printer termal butuh kolom rata, bukan alasan estetika.
- Tanpa animasi halaman: layar ini dipakai berulang, gerakan hanya memperlambat. Umpan balik memakai transisi 120 sampai 150 ms pada state, bukan animasi masuk.

---

## 15. Di Luar Cakupan Dokumen Ini

- Diskon dan pajak (diputuskan di luar M3 dan belum ada kolomnya).
- Split payment.
- Fitur Tahan (butuh tabel `sale_drafts`).
- Adapter ESC/POS.
- Toggle tema gelap.
- Laporan penjualan (M5).
