# Akun & Data Demo Lokal (`KasirUMKM`)

> **Khusus Lingkungan Development Lokal:** Akun dan data di bawah ini hanya untuk pengujian lokal pada database `pos_umkm` (`http://localhost:3000`). Jangan gunakan kredensial ini di lingkungan produksi.

- **Nama Usaha:** Warung Nusantara Demo
- **Jenis Usaha:** F&B / Kuliner
- **Zona Waktu:** WIB (`Asia/Jakarta`)
- **Outlet Aktif:** Outlet Utama
- **URL Login:** `http://localhost:3000/login`

## 1. Daftar Akun Login (3 Peran RBAC)

| Peran | Nama | Email | Kata Sandi | Akses Outlet | Hak Akses Utama |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Pemilik (Owner)** | Budi Santoso | `pemilik@demo.id` | `Demo1234!` | Outlet Utama | Akses penuh seluruh modul termasuk Pengaturan, Manajemen Pengguna, dan Log Audit |
| **Manajer (Manager)** | Rina Wijaya | `manajer@demo.id` | `Demo1234!` | Outlet Utama | Kasir POS, Katalog, Stok & Mutasi, Laporan Bisnis, dan Void Transaksi |
| **Kasir (Cashier)** | Dina Putri | `kasir@demo.id` | `Demo1234!` | Outlet Utama | Layar Kasir POS, buka/tutup shift sendiri, dan lihat riwayat transaksi |

## 2. Daftar 9 Menu Demo Berfoto Studio

Seluruh foto tersimpan lokal di `public/images/menu/` (rasio `4:3`, `1152×864 px`):

| SKU | Nama Menu | Kategori | Harga | Favorit | Path Foto |
| :--- | :--- | :--- | ---: | :---: | :--- |
| `MKN-001` | Nasi Goreng Spesial | Makanan | Rp 28.000 | Ya | `/images/menu/nasi-goreng.jpg` |
| `MNM-001` | Es Kopi Susu Aren | Minuman | Rp 17.000 | Ya | `/images/menu/kopi-susu.jpg` |
| `MKN-002` | Ayam Bakar Madu | Makanan | Rp 32.000 | Ya | `/images/menu/ayam-bakar.jpg` |
| `MKN-003` | Mie Tek-Tek Jawa | Makanan | Rp 24.000 | Tidak | `/images/menu/mie-tek-tek.jpg` |
| `MNM-002` | Es Teh Manis | Minuman | Rp 8.000 | Ya | `/images/menu/es-teh.jpg` |
| `MNM-003` | Teh Tarik Hangat | Minuman | Rp 14.000 | Tidak | `/images/menu/teh-tarik.jpg` |
| `CML-001` | Kentang Goreng | Cemilan | Rp 16.000 | Tidak | `/images/menu/kentang-goreng.jpg` |
| `CML-002` | Roti Bakar Coklat | Cemilan | Rp 18.000 | Tidak | `/images/menu/roti-bakar.jpg` |
| `CML-003` | Brownies Panggang | Cemilan | Rp 18.000 | Tidak | `/images/menu/brownies.jpg` |

## 3. Reset & Seeding Database Lokal

Gunakan script CLI berikut khusus untuk lingkungan development lokal (`NODE_ENV` tidak boleh `production`):

```bash
# Reset total database lokal, jalankan migrasi Drizzle, lalu isi data demo
npm run db:fresh -- --confirm --seed

# Reset total database lokal dan jalankan migrasi saja (tanpa data demo)
npm run db:fresh -- --confirm

# Jalankan seeding data demo secara terpisah (aman dijalankan berulang / idempoten)
npm run db:seed
```

Catatan keamanan:
- `npm run db:fresh` menolak berjalan tanpa flag `--confirm` maupun saat `NODE_ENV=production`.
- `npm run db:seed` melewati proses secara otomatis jika `pemilik@demo.id` sudah ada di tabel `users`.
- Jika `SINGLE_TENANT_MODE=true` dan database sudah berisi usaha lain selain akun demo, reset terlebih dahulu dengan `npm run db:fresh -- --confirm --seed`.

## 4. Ringkasan Data Demo Hasil Seeding

### Metode Pembayaran
- `Tunai` (tunai, tanpa referensi)
- `QRIS` (non-tunai, wajib nomor referensi)
- `Transfer Bank` (non-tunai, wajib nomor referensi)
- `Debit / EDC` (non-tunai, wajib nomor referensi)

### Skenario Stok Awal & Menipis (Batas `<= 5`)
Seluruh 9 menu memakai pelacakan stok aktif (`trackStock: true`) dengan stok awal (`purchase_in`) yang telah memperhitungkan transaksi demo:
- **7 menu stok aman (`20` sampai `40` unit):** Nasi Goreng Spesial (`30 porsi`), Mie Tek-Tek Jawa (`25 porsi`), Es Kopi Susu Aren (`35 pcs`), Es Teh Manis (`40 pcs`), Teh Tarik Hangat (`28 pcs`), Kentang Goreng (`22 pcs`), Roti Bakar Coklat (`20 pcs`).
- **2 menu stok menipis (`<= 5`):** Ayam Bakar Madu (`4 porsi`) dan Brownies Panggang (`3 pcs`), agar peringatan stok menipis di Dashboard dan layar Kasir langsung terlihat.

### 1 Shift Tertutup (Kasir: Dina Putri)
- **Modal awal:** Rp 200.000
- **Penjualan tunai bersih (selesai):** Rp 148.000 (transaksi void tidak dihitung)
- **Kas seharusnya / kas fisik:** Rp 348.000
- **Selisih kas:** Rp 0

### 6 Sampel Transaksi (5 Selesai + 1 Dibatalkan)
1. **Selesai (`Tunai`, dengan kembalian):** 2x Nasi Goreng Spesial + 2x Es Teh Manis = Rp 72.000 (uang diterima Rp 100.000, kembalian Rp 28.000).
2. **Selesai (`QRIS`):** 1x Ayam Bakar Madu + 2x Es Kopi Susu Aren + 1x Kentang Goreng = Rp 82.000 (`QRIS-DEMO-0001`).
3. **Selesai (`Tunai`, uang pas):** 2x Mie Tek-Tek Jawa + 2x Teh Tarik Hangat = Rp 76.000 (uang diterima Rp 76.000, kembalian Rp 0).
4. **Selesai (`Transfer Bank`):** 2x Nasi Goreng Spesial + 1x Roti Bakar Coklat + 2x Brownies Panggang = Rp 110.000 (`TRF-DEMO-0001`).
5. **Selesai (`QRIS`):** 1x Ayam Bakar Madu + 1x Es Kopi Susu Aren + 1x Es Teh Manis + 1x Kentang Goreng = Rp 73.000 (`QRIS-DEMO-0002`).
6. **Dibatalkan / Void (`Tunai`):** 1x Ayam Bakar Madu + 1x Brownies Panggang = Rp 50.000, dibatalkan oleh Manajer (`manajer@demo.id`) dengan alasan `"Salah input pesanan pelanggan"` sehingga stok kembali otomatis dan tercatat di Log Audit.

Total omzet selesai: **Rp 413.000** (`Tunai` Rp 148.000, `QRIS` Rp 155.000, `Transfer Bank` Rp 110.000).

## 5. Alur Uji Cepat

1. Jalankan `npm run db:fresh -- --confirm --seed` bila ingin mulai dari data demo bersih.
2. Masuk di `http://localhost:3000/login` memakai salah satu akun di atas.
3. Buka **Dashboard** (`/dashboard`) untuk melihat ringkasan omzet demo dan peringatan stok menipis (`Ayam Bakar Madu`, `Brownies Panggang`).
4. Buka menu **Kasir** (`/pos`), klik **Buka Kasir**, lalu masukkan modal awal laci (mis. `200.000`).
5. Pilih toggle **`Foto`** di atas katalog untuk melihat tampilan kartu menu dengan foto studio, atau **`Padat`** untuk mode cepat kasir.
6. Uji tambah/kurang item (termasuk toast **`Urungkan`** di bagian atas), checkout (`F4`), pratinjau struk thermal 58/80mm, serta uji pembatasan peran (mis. akses `/dashboard/audit` dengan akun Kasir akan menampilkan state `403`).
