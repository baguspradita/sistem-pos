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

## 3. Alur Uji Cepat

1. Masuk di `http://localhost:3000/login` memakai salah satu akun di atas.
2. Buka menu **Kasir** (`/pos`), klik **Buka Kasir**, lalu masukkan modal awal laci (mis. `200.000`).
3. Pilih toggle **`Foto`** di atas katalog untuk melihat tampilan kartu menu dengan foto studio, atau **`Padat`** untuk mode cepat kasir.
4. Uji tambah/kurang item (termasuk toast **`Urungkan`** di bagian atas), checkout (`F4`), pratinjau struk thermal 58/80mm, serta uji pembatasan peran (mis. akses `/dashboard/audit` dengan akun Kasir akan menampilkan state `403`).
