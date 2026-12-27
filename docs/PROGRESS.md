# Catatan Progress Proyek POS UMKM

**Pembaruan Terakhir:** 27 Desember 2026  
**Referensi Produk:** `PRD SISTEM POS.pdf` (v2.0) & `docs/PRD-ADDENDUM-UI.md`

---

## 1. Keputusan Produk & Arsitektur yang Dikunci
- **Model Bisnis & Arsitektur:** SaaS Multi-Tenant (`tenant_id` & `outlet_id` pada tabel bisnis/operasional sejak M1) di atas satu database MySQL 8.4 bersama.
- **Lingkup MVP yang Disepakati:** Memasukkan **Impor CSV** dan **Void Manajer** ke cakupan MVP (selain seluruh fitur P0 di PRD v2.0).
- **Stack Teknis Aktif:** Next.js `16.4.6` (App Router, Turbopack), React `19.3.0`, TypeScript, Tailwind CSS `4.3.3`, `shadcn/ui` (`radix-nova`, `lucide-react`), MySQL `8.4.3` (`pos_umkm` lokal), Drizzle ORM `0.45.4`, Zod `4.6.7`, `jose`, `bcryptjs`, `uuid` (UUID v7), Vitest `5.1.2`.
- **CodeGraph:** Aktif di `.codegraph/` (`155` files, `3.468` nodes, `9.928` edges, `50` routes).

---

## 2. Milestone yang Sudah Selesai

### Milestone 1 (M1): Setup Proyek, Skema Multi-Tenant, Autentikasi & RBAC - SELESAI
- **Database & Migrasi:**
  - `src/db/schema.mysql.ts` (19 tabel multi-tenant: `tenants`, `outlets`, `users`, `user_outlets`, `user_sessions`, `login_attempts`, `units`, `categories`, `items`, `price_history`, `payment_methods`, `shifts`, `sales`, `sale_items`, `payments`, `stock_levels`, `stock_ledger`, `audit_logs`, `analytics_events`).
  - Migrasi `drizzle/0000_slimy_piledriver.sql` dan `drizzle/0001_tiresome_blink.sql` diterapkan ke MySQL `pos_umkm`.
- **Autentikasi, Keamanan & RBAC:**
  - Sesi `pos_session` (`HttpOnly`, `SameSite=Lax`, `Secure` di production) dengan JWT `HS256` (`jti`, `iss`, `aud`) yang diverifikasi terhadap `user_sessions` & `users.isActive` di DB (`src/lib/auth/session.ts`).
  - Rate limiter login atomik (`SELECT ... FOR UPDATE`) per `(email, ip)` maks 5x & global per email maks 15x, plus rate limit registrasi (`src/lib/auth/rate-limit.ts`).
  - Proteksi *Same-Origin* & `Content-Type: application/json` (`src/lib/http/api-response.ts`), header keamanan HTTP & `Cache-Control: no-store` (`next.config.ts`), batas password 72 byte UTF-8 (`src/lib/validators/auth.ts`).
  - Isolasi tenant di service (`src/services/tenant-context.ts`), RBAC server (`src/lib/auth/rbac.ts`), dan audit log *append-only* (`src/services/audit.service.ts`).
- **API & UI M1:**
  - Route handlers: `/api/auth/{register,login,logout,me}`, `/api/users`, `/api/users/[id]`, `/api/tenant/settings`.
  - Halaman: `/login`, `/register`, `/dashboard`, `/dashboard/users`, `/dashboard/settings`.

### Milestone 2 (M2): `shadcn/ui`, Katalog, Satuan, Kategori, Riwayat Harga & Impor CSV - SELESAI
- **UI System (`shadcn/ui`):**
  - `components.json` (`radix-nova`), `src/lib/utils.ts`, 16 komponen di `src/components/ui/*` (tema *light-first*, WCAG 2.1 AA, target sentuh minimal `44 × 44 px`), dan `<Toaster />` di `src/app/layout.tsx`.
- **Backend Katalog & CSV:**
  - `src/lib/validators/catalog.ts`, `src/lib/csv/catalog-csv.ts` (CSV parser & anti *formula injection*), dan `src/services/catalog.service.ts` (isolasi tenant, RBAC owner/manager untuk mutasi & cashier baca, `price_history`, `audit_logs`, `analytics_events`, *soft-deactivation*, dan impor CSV atomik + *dry-run*).
  - API Route handlers: `/api/units`, `/api/units/[id]`, `/api/categories`, `/api/categories/[id]`, `/api/items`, `/api/items/[id]`, `/api/items/import`.
- **UI Katalog:**
  - `/dashboard/catalog` (`src/app/dashboard/catalog/page.tsx`) dengan komponen `catalog-management.tsx`, `catalog-item-dialog.tsx`, `catalog-price-history-dialog.tsx`, `catalog-meta-sheet.tsx`, dan `catalog-import-dialog.tsx`, serta menu **Katalog** di `dashboard-shell.tsx`.

---

## 3. Status Verifikasi Terakhir (2 Desember 2026)
- `npm test` (`vitest run`): **33/33 tes lulus** (`tests/m1-auth-rbac-tenant.test.ts` 24 tes + `tests/m2-catalog.test.ts` 9 tes).
- `npx tsc --noEmit`: **Lulus** (0 error).
- `npm run lint`: **Lulus** (0 error/warning).
- `npm run build`: **Lulus** (`next build` Next.js 16.4.6 Turbopack, 13/13 halaman & seluruh route API).
- `codegraph status`: **`[OK] Index is up to date`**.

---

## 3.1 Verifikasi M3.1 (11 Desember 2026)
- `npx vitest run`: **50/50 tes lulus** (M1 24, M2 9, M3.1 17).
- `npx tsc --noEmit`: lulus.
- `npm run lint`: lulus.
- `npm run build`: belum dijalankan pada tahap ini karena M3.1 belum menambah route atau halaman.

---

## 3.2 Verifikasi M3.2 (11 Desember 2026)
- `npx vitest run`: **60/60 tes lulus** (M1 24, M2 9, M3.1 17, M3.2 10).
- `npx tsc --noEmit`: lulus.
- `npm run lint`: lulus.
- `npm run build`: lulus, route `POST /api/sales` terdaftar.

---

## 3.3 Verifikasi M3.3 (11 Desember 2026)
- `npx vitest run`: **65/65 tes lulus** (M1 24, M2 9, M3.1 17, M3.2 dan M3.3 15).
- `npx tsc --noEmit`: lulus.
- `npm run lint`: lulus.
- `npm run build`: lulus, route `POST /api/sales` tetap terdaftar.

---

## 3.4 Verifikasi M3.4 (11 Desember 2026)
- `npx vitest run`: **74/74 tes lulus** (M1 24, M2 9, M3.1 17, M3.2 dan M3.3 15, M3.4 9).
- `npx tsc --noEmit`: lulus.
- `npm run lint`: lulus.
- `npm run build`: lulus, route `/api/shifts/open` dan `/api/shifts/close` terdaftar.

---

## 3.5 Verifikasi M3.5 (15 Desember 2026)
- `npm test` (`vitest run`): **86/86 tes lulus** (`tests/m1-auth-rbac-tenant.test.ts` 24, `tests/m2-catalog.test.ts` 9, `tests/m3-foundation.test.ts` 17, `tests/m3-checkout.test.ts` 15, `tests/m3-shift.test.ts` 9, `tests/m3-void.test.ts` 12).
- `npx tsc --noEmit`: lulus (0 error).
- `npm run lint`: lulus (0 error/warning).
- `npm run build`: lulus, route `POST /api/sales/[id]/void` terdaftar.

---

## 4. Rencana Milestone 3 (M3): Penjualan, Stok, Shift & Void
**Status:** M3.1 sampai M3.5 selesai (15 Desember 2026).

### 4.1 Aturan yang mengikat
- Uang disimpan sebagai integer rupiah (`bigint` mode `number`), tidak ada float di jalur perhitungan.
- Kuantitas `decimal(12,3)`. Total baris = `round(priceSnapshot * quantity)` dan selalu dihitung di server.
- Nama dan harga item disalin ke `sale_items` sebagai snapshot; perubahan katalog tidak mengubah transaksi lama.
- Klien tidak pernah menentukan total. `clientTotal` hanya pembanding untuk menandai `hasPriceDiscrepancy`.
- Satu checkout = satu `db.transaction`. Bila satu langkah gagal, seluruh transaksi batal.
- `idempotencyKey` unik per tenant; request ganda mengembalikan penjualan yang sama, bukan membuat dua penjualan.
- Stok tidak boleh negatif: `UPDATE stock_levels SET quantity = quantity - ? WHERE ... AND quantity >= ?`. `affectedRows = 0` berarti `ConflictError`.
- Penjualan tidak pernah dihapus. Void mengembalikan stok lewat `stock_ledger` bertipe `void_return` dan tercatat di `audit_logs`.

### 4.2 Lapisan baru
`src/repositories/{sale,payment,stock,shift,payment-method}.repository.ts` menjadi satu-satunya jalur query untuk M3. Service memegang aturan bisnis, komponen UI tidak menyentuh DB. M1 dan M2 tidak direfaktor pada tahap ini.

Resolusi outlet ditambahkan sebagai `resolveOutlet(ctx, requestedOutletId)` di `src/services/outlet-context.ts`: memakai outlet satu-satunya bila pengguna hanya punya satu, dan memvalidasi keanggotaan `user_outlets` bila lebih dari satu. `TenantContext` tidak diubah dan `outlet_id` tidak masuk JWT.

### 4.3 Perubahan skema
- Tabel `sale_counters` (`tenant_id`, `outlet_id`, `date_key`, `last_number`) untuk nomor struk berurutan per outlet per hari, dibaca dengan `SELECT ... FOR UPDATE` di dalam transaksi checkout.
- Unique index `(tenant_id, outlet_id, receipt_number)` pada `sales` sebagai pengaman kedua. Harus menyertakan `outlet_id`, karena nomor struk berurutan per outlet: dua outlet boleh memakai `INV-20261211-0001` pada hari yang sama.
- Kolom lain sudah tersedia dari M1: `sales.client_total`, `sales.has_price_discrepancy`, `sale_items.*_snapshot`, `stock_ledger.quantity_after`, `payments.cash_received`, `payments.change_amount`, `sales.idempotency_key`.
- Migrasi dibuat dengan `npm run db:generate` lalu diterapkan dengan `npm run db:migrate`.

### 4.4 Tahapan

**M3.1 Fondasi: SELESAI (11 Desember 2026)**
- `src/lib/money.ts`: aritmetika integer, `multiplyMoney(price, quantity)` dengan pembulatan setengah ke atas, `calculateSaleTotals`, dan `formatRupiah`.
- Repository penjualan, pembayaran, stok, shift, dan metode pembayaran.
- `src/lib/validators/{sale,shift}.ts`.
- Tes: pembulatan kuantitas desimal (0.25 x Rp 1.333 = Rp 333), akumulasi tanpa galat float, payload tidak valid ditolak dengan `ValidationError`.
- File yang dibuat: `src/lib/money.ts`, `src/services/outlet-context.ts`, `src/repositories/{types,payment-method,sale,payment,stock,shift}.repository.ts`, `src/lib/validators/{sale,shift}.ts`, dan `tests/m3-foundation.test.ts` (17 tes).

**M3.2 Checkout tunai: SELESAI (11 Desember 2026)**
- Migrasi `drizzle/0002_panoramic_ben_grimm.sql`: tabel `sale_counters` dan unique index `(tenant_id, outlet_id, receipt_number)`.
- `src/services/checkout.service.ts` dan route `POST /api/sales`.
- `payment.amount` tidak lagi dikirim klien; total, kembalian, dan nominal pembayaran dihitung server dari harga database.
- Lookup idempotency di awal transaksi, row lock item dan stok, perhitungan total di server, insert `sales` + `sale_items`.
- Update stok bersyarat, insert `stock_ledger`, insert `payments` tunai, nomor struk dari `sale_counters`.
- Audit log dan analytics dalam transaksi yang sama.
- Tes: pembayaran kurang ditolak, kembalian benar, stok 1 dengan dua checkout paralel hanya satu yang sukses, dua request dengan `idempotencyKey` sama menghasilkan satu penjualan.
- File pendukung: `src/lib/datetime.ts`, `src/repositories/{sale-counter,item,tenant}.repository.ts`, dan `tests/m3-checkout.test.ts` (10 tes).

**M3.3 Pembayaran non-tunai: SELESAI (11 Desember 2026)**
- `src/services/payment-strategy.ts`: `settleCashPayment`, `settleNonCashPayment`, dan `settlePayment` sebagai fungsi murni, bukan hierarki kelas.
- Non-tunai tidak menghasilkan kembalian dan menolak `cashReceived` agar tidak ada data tunai yang tersimpan diam-diam.
- Nomor referensi wajib bila `payment_methods.requires_reference = true`, minimal 4 karakter, dan disimpan di `payments.reference_number`.
- `createCashSale` diganti `createSale` karena sekarang melayani kedua tipe metode.
- Tes: tunai dengan kembalian, QRIS dengan referensi, referensi kosong atau pendek, `cashReceived` pada non-tunai, dan metode non-tunai yang tidak mewajibkan referensi.

**M3.4 Shift: SELESAI (11 Desember 2026)**
- `src/services/shift.service.ts` dengan `openShift` dan `closeShift`, serta route `POST /api/shifts/open` dan `POST /api/shifts/close`.
- Buka shift mengunci baris outlet (`SELECT ... FOR UPDATE`) sehingga dua request paralel tidak bisa sama-sama membuka shift.
- Tutup shift mengunci baris shift, menghitung `cashSales` dari pembayaran tunai pada penjualan yang tidak dibatalkan, lalu `expectedCash` = saldo awal + penjualan tunai dan `cashDifference` = kas fisik - `expectedCash`.
- Catatan wajib bila selisih tidak nol, disimpan di kolom baru `shifts.closing_note` (migrasi `drizzle/0003_certain_juggernaut.sql`).
- Tes: buka ganda dan buka paralel ditolak, tutup ganda dan tutup paralel ditolak, kas seharusnya hanya menghitung tunai, selisih negatif tersimpan, dan route API mengembalikan 201/200.

**M3.5 Void: SELESAI (15 Desember 2026)**
- `src/services/void.service.ts` dengan `voidSale`, route `POST /api/sales/[id]/void`, serta validator `voidSaleSchema` (`VoidSaleInput`, `VoidSaleParsedInput`) di `src/lib/validators/sale.ts`.
- `createSale` di `src/services/checkout.service.ts` mengunci baris shift terbuka dengan `findOpenShiftByOutletForUpdate` di dalam transaksi sehingga `closeShift` paralel tidak dapat menutup shift saat checkout berlangsung.
- Hanya `owner` dan `manager` (`sales:void`) yang dapat melakukan void; `cashier` ditolak 403 (`ForbiddenError`). Transaksi dikunci dengan `FOR UPDATE`, stok dikembalikan terurut per `itemId` lewat `stock_ledger` bertipe `void_return` (menggunakan `addQuantityDecimal` & `absQuantityDecimal` di `src/lib/money.ts`), audit log `sale.voided` dicatat, dan snapshot shift yang sudah ditutup tetap tidak berubah.
- Tes (`tests/m3-void.test.ts`, 12 tes): helper kuantitas & validator, izin `sales:void`, kasir ditolak 403, void manager/owner dengan `void_return` + audit log, item jasa tanpa stok (0 entri ledger), double-void berurutan & 2x paralel (1 sukses, 1 `ConflictError`), snapshot shift tertutup tetap utuh, isolasi lintas tenant (`NotFoundError`), lock shift paralel `createSale` vs `closeShift`, serta route `POST /api/sales/[id]/void` (200/400/403/404/409).

### 4.5 Tes wajib (uang & stok)
- Total transaksi selalu integer dan sama dengan jumlah baris.
- Pembulatan kuantitas desimal konsisten pada 1, 2, dan 3 angka di belakang koma.
- Snapshot harga tidak berubah setelah katalog diperbarui.
- Dua checkout paralel pada stok 1 menghasilkan satu sukses dan satu `ConflictError`.
- Dua request paralel dengan `idempotencyKey` sama menghasilkan satu penjualan.
- Underpay ditolak; kembalian = uang diterima - total.
- Void hanya sekali, stok kembali tepat satu kali.
- Void oleh kasir ditolak; void oleh manajer/owner tercatat di audit log.
- `cashDifference` shift sesuai rumus dan bertanda benar.

### 4.6 Keputusan yang dikunci (11 Desember 2026)
1. **Diskon dan pajak tidak masuk M3.** `sales` dan `sale_items` belum punya kolom diskon atau pajak, dan `tenants.module_tax` masih `false` untuk semua tenant tanpa aturan tarif maupun inklusif/eksklusif. Konsekuensi: M3 menghitung `subtotal = total` lewat satu fungsi murni `calculateSaleTotals()`, sehingga penambahan diskon atau pajak nanti hanya menyentuh satu tempat ditambah migrasi. UI tidak menampilkan baris diskon atau pajak selama `module_tax = false`. Yang mengubah keputusan ini: tarif pajak resmi dan pilihan inklusif/eksklusif sudah ditetapkan pemilik produk.
2. **Split payment tidak dipakai.** Satu transaksi memakai satu metode pembayaran. Tabel `payments` tetap mendukung banyak baris, jadi split bisa ditambahkan nanti tanpa migrasi besar. Konsekuensi: validasi kurang bayar dan kembalian hanya berlaku untuk metode tunai.
3. **Nomor struk `INV-YYYYMMDD-####` per outlet.** Tanggal mengikuti `tenants.timezone`, bukan UTC server. Urutan harian diambil dari `sale_counters` dengan row lock, padding 4 digit, reset pada tengah malam waktu bisnis. Bila urutan melewati 9999 dalam sehari, nomor bertambah panjang, bukan mengulang.
4. **Kasir tidak boleh mengubah harga.** Harga dari server selalu menang. Bila total kiriman klien berbeda, transaksi tetap dibuat dengan `has_price_discrepancy = true` dan UI memberi tahu bahwa harga berubah. Perubahan harga hanya lewat Katalog yang menulis `price_history`.
5. **Outlet dipilih per request, bukan disimpan di JWT.** Klien mengirim `outletId`; server memvalidasi keanggotaan `user_outlets` dan menolak outlet asing dengan `ForbiddenError`. Bila pengguna hanya punya satu outlet, `outletId` boleh kosong dan server memakai outlet tersebut. Alasan: pengalih outlet jadi instan tanpa login ulang dan tanpa mengubah payload sesi M1.

---

## 5. Rencana UI M4: Layar Kasir Berbasis `shadcn/ui`
**Status:** SELESAI (M4.1–M4.6 + Stok Masuk/Penyesuaian + CRUD Metode Pembayaran, 15 Desember 2026).

- **Ringkasan Implementasi M4:**
  - Persiapan M4: Stok Masuk & Penyesuaian Manual (`FR-STK-03`, `/dashboard/stock`, `GET /api/stock`, `POST /api/stock/adjust`), CRUD Metode Pembayaran (`/api/payment-methods`), serta Read APIs (`GET /api/shifts/current`, `GET /api/sales`, `GET /api/sales/[id]`).
  - M4.1–M4.4: Komponen `shadcn/ui` tambahan (`command`, `scroll-area`, `alert-dialog`, `skeleton`, `tooltip`), layar kasir penuh `/pos` (`src/components/pos/*`), pencarian & scan barcode (`F2`, `/`, `Ctrl+K`), keranjang desktop/tablet + bottom sheet HP, pembayaran tunai & non-tunai (`F4`), pratinjau & cetak struk `window.print()` (58/80mm), dan buka/tutup shift.
  - M4.5–M4.6: Halaman `/dashboard/transactions` (`transactions-management.tsx`) untuk riwayat transaksi, cetak ulang struk (reusing `PosReceiptDialog`), dan Void Manajer; serta `/dashboard/settings` (`payment-methods-management.tsx`) untuk kelola metode pembayaran.
  - **Verifikasi Akhir M4 (15 Desember 2026):** `npm test` (**99/99 tes lulus** di 8 file), `npx tsc --noEmit` lulus, `npm run lint` lulus, `npm run build` lulus (20 route), `codegraph sync` up to date.

### 5.1 Arah desain yang dikunci
- Sumber arah: `docs/PRD-ADDENDUM-UI.md` dan token di `src/app/globals.css` (emerald/slate).
- *Light-first*. Token tetap mendukung tema gelap, tetapi toggle tema belum dipasang. Toggle hanya ditambahkan bersamaan dengan verifikasi kedua mode.
- Target utama tablet lanskap, target wajib HP. Target sentuh minimal 44 px tanpa overflow horizontal.
- Dial antislop: **ENERGY 1 / RHYTHM 1 / MOTION 1**. Alasannya: layar ini dipakai berulang ratusan kali sehari di bawah tekanan antrean, sehingga konsistensi dan kecepatan mengalahkan variasi visual. Gerakan hanya dipakai sebagai umpan balik (toast, sheet, focus).
- Angka uang memakai `tabular-nums`, ukuran besar, dan warna aksen hanya untuk status.

### 5.2 Komponen `shadcn/ui`
Sudah terpasang (16): `alert`, `badge`, `button`, `card`, `dialog`, `dropdown-menu`, `input`, `label`, `select`, `separator`, `sheet`, `sonner`, `switch`, `table`, `tabs`, `textarea`.

Ditambahkan pada M4.1:
```
npx shadcn@latest add command scroll-area alert-dialog skeleton tooltip
```
- `command` (membawa `cmdk`): pencarian produk yang dapat dioperasikan penuh dengan keyboard.
- `scroll-area`: daftar katalog dan keranjang panjang dengan scroll yang konsisten.
- `alert-dialog`: konfirmasi void, hapus baris keranjang, dan tutup shift.
- `skeleton`: loading state grid katalog dan tabel.
- `tooltip`: tombol ikon (cetak, tahan, void) butuh label.

Tidak dipakai beserta alasannya: `vaul` (komponen `Sheet` sudah menangani bottom sheet), `react-hook-form` (field form kasir sedikit), `Table` untuk keranjang (baris keranjang butuh stepper sentuh besar dan tinggi fleksibel).

Detail ukuran, anatomi per bagian, urutan fokus, spesifikasi struk, dan matriks state ada di `docs/WIREFRAME-KASIR.md`.

### 5.3 Peta layar dan komponen
| Bagian | Komponen | Catatan |
|---|---|---|
| Top bar kasir | `Button` ghost, `DropdownMenu`, `Badge`, `Separator` | Tinggi 56 px, status shift sebagai badge |
| Pencarian dan scan | `Input` (scanner, fokus otomatis), `Command` + `Dialog` | Shortcut `/` atau F2 |
| Grid katalog | `Tabs` kategori, `Card`, `Badge`, `Skeleton` | `grid-cols-3 xl:grid-cols-4`, kartu `min-h-28` |
| Keranjang | `ScrollArea`, `Button` stepper, `Separator`, `AlertDialog` | Panel kanan `w-[420px]`, hapus baris lewat `AlertDialog` |
| Ringkasan total | `Card` | Total `text-4xl tabular-nums`, tanpa aksen berlebih |
| Pembayaran | `Dialog` (tablet), `Sheet side="bottom"` (HP), `Tabs`, `Input` | Tombol BAYAR 64 px, kembalian ditampilkan besar |
| Shift | `Dialog`, `Table`, `AlertDialog`, `Badge` | Saldo awal, ringkasan, selisih kas |
| Void | `AlertDialog`, `Textarea` | Alasan wajib, hanya owner/manager |
| Struk | `Dialog` pratinjau | Cetak lewat `window.print()` dan CSS print |
| Notifikasi | `sonner` | Sudah terpasang, tidak membuat alert kustom |

### 5.4 State wajib per layar
- **Empty:** katalog kosong menampilkan ajakan membuka menu Katalog; keranjang kosong menampilkan petunjuk scan atau pilih produk.
- **Loading:** `Skeleton` pada grid katalog dan tabel riwayat, bukan spinner satu layar penuh.
- **Error:** pesan spesifik (misalnya stok tidak cukup atau shift belum dibuka) beserta aksi lanjutan, bukan teks "Terjadi kesalahan" saja.

### 5.5 Aturan pemakaian komponen
- Varian `Button` dibatasi: `default` untuk aksi utama, `outline` untuk sekunder, `ghost` untuk ikon di bar.
- Warna hanya dari token `globals.css`, tanpa override kelas palet langsung di komponen.
- Radius mengikuti token; tidak semua elemen dibuat pill.
- `focus-visible` bawaan tidak dimatikan. Tombol ikon wajib `aria-label` dan `Tooltip`.
- Komponen kasir diletakkan di `src/components/pos/` dengan pola `"use client"`, data lewat route handler atau server action, tidak pernah memanggil `db`.

### 5.6 Urutan pekerjaan
- **M4.1 Fondasi UI:** pasang komponen tambahan, layout kasir (top bar, grid katalog, panel keranjang), shortcut keyboard, dan state kosong/loading.
- **M4.2 Katalog dan keranjang:** data nyata dari API katalog dan M3, stepper kuantitas, validasi stok di klien sebagai petunjuk awal.
- **M4.3 Pembayaran dan struk:** dialog tunai dan non-tunai, kembalian, pratinjau struk, cetak browser.
- **M4.4 Shift kasir:** buka dan tutup shift, ringkasan kas, konfirmasi selisih.
- **M4.5 Void:** dari riwayat transaksi, alasan wajib, hanya owner/manager.
- **M4.6 Riwayat dan pengaturan:** riwayat transaksi, cetak ulang, kelola metode pembayaran.

### 5.7 Verifikasi yang diwajibkan
- `npx tsc --noEmit`, `npm run lint`, dan `npm run build` lulus.
- Setiap kontrol diklik satu per satu dan hasilnya dicatat (navigasi, dialog, sheet, stepper, submit, tombol cetak).
- Uji keyboard: Tab, Enter, Esc, serta shortcut F2 dan F4.
- Uji breakpoint 360 px dan 1024 px tanpa overflow horizontal.
- Delivery Gate antislop dilaporkan PASS/FAIL dengan bukti, termasuk kontras AA dan target sentuh 44 px.

### 5.8 Keputusan UI yang dikunci (11 Desember 2026)
1. **Bahasa Indonesia ringkas dan imperatif.** Tanpa kata "Anda" dan tanpa istilah Inggris baru: "Pilih produk", "Masukkan uang diterima", "Tutup kasir", "Batalkan transaksi". Istilah yang sudah dikenal pengguna (QRIS, transfer, struk) tetap dipakai apa adanya. Label tombol memakai kata kerja, bukan "OK" atau "Submit".
2. **Fitur Tahan tidak dibuat di M4.** Belum ada tabel draft, jadi tombol Tahan tidak dipasang (R-26 melarang kontrol tanpa fungsi). Direncanakan ulang di M5 bersama tabel `sale_drafts` dan aturan kedaluwarsa.
3. **Pengalih outlet di top bar.** Hanya muncul bila pengguna terdaftar di lebih dari satu outlet; tenant dengan satu outlet tidak melihat kontrol tambahan. Server memvalidasi `outletId` per request lewat `user_outlets`, dan `outletId` tidak disimpan di JWT.
4. **Cetak struk memakai `window.print()`.** CSS print menyediakan lebar 58 mm dan 80 mm mengikuti `tenants.receipt_width`, dengan tombol cetak di dialog pratinjau dan cetak ulang dari riwayat. Adapter ESC/POS ditunda sampai ada model printer nyata; tidak ada dependensi printer yang ditambahkan sekarang.

---

## 6. Milestone 5 (M5): Laporan, Log Audit, Analitik, Onboarding & Hardening - SELESAI (22 Desember 2026)
- **Laporan Bisnis & Dashboard:**
  - `src/repositories/report.repository.ts`: agregasi ringkasan kondisional (`getSalesSummaryAgg`), metode pembayaran (`getSalesByPaymentMethodAgg`), tren harian langsung di SQL (`getDailyTrendAgg` dengan `DATE_FORMAT(TIMESTAMPADD(MINUTE, offsetMinutes, sold_at), '%Y-%m-%d')`, patuh `ONLY_FULL_GROUP_BY`, maks 366 baris), item & kategori snapshot dengan batas `MAX_REPORT_GROUP_ROWS = 500`, serta laporan shift tanpa N+1.
  - `src/services/report.service.ts`: `getBusinessReport` menggunakan `buildDailyTrend` tanpa loop `Intl.DateTimeFormat`, allowlist `ALLOWED_REPORT_TYPES` (`summary`, `items`, `categories`, `shifts`) + `assertValidReportType`, dan `getTodaySalesSummary` ringan (hanya `getSalesSummaryAgg`) untuk `src/app/dashboard/page.tsx`.
  - `src/app/api/reports/route.ts`: validasi ketat `reportType` terhadap `ALLOWED_REPORT_TYPES` (`ValidationError` HTTP 400).
- **Log Audit & Keamanan (`[SEC-02]`, `[SEC-04]`, `[SEC-05]`):**
  - `src/services/audit.service.ts`: batas halaman `MAX_AUDIT_LOGS_PAGE = 1000`, melewati dua query `selectDistinct` pada `page > 1` (opsi filter dipertahankan di `audit-logs-view.tsx`), dan redaksi rekursif `redactSensitiveAuditFields` di `recordAuditLog` untuk kunci `password`, `passwordHash`, `pin`, `pinHash`, `secret`, `token`, `authorization`, `apiKey` (case-insensitive) menjadi `"[REDACTED]"`.
  - `src/app/api/audit-logs/route.ts`: batas atas `MAX_AUDIT_LOGS_PAGE` pada parameter `page`.
  - `src/lib/datetime.ts`: batas tahun aman MySQL `MIN_MYSQL_YEAR = 1001` dan `MAX_MYSQL_YEAR = 9998` agar `1000-01-01` dan `9999-12-31` ditolak dengan `ValidationError` (400).
- **Penyempurnaan Mode Online (22 Desember 2026):**
  - `createSale` (`src/services/checkout.service.ts`) menghormati toggle `moduleShift` (tidak mewajibkan shift terbuka saat modul shift dimatikan) dan `moduleStock` (melewati pemotongan/pengecekan stok saat modul stok dimatikan).
  - Persistensi keranjang `/pos` di `localStorage` per `(tenantId, outletId)` (`pos_cart_v1:...`) dengan rekonsiliasi katalog/stok saat dimuat, tetap bertahan saat sesi habis (`401` -> `/login`), dan dibersihkan saat logout manual (`Keluar`).
  - Tab cepat **`Favorit`** (`FAVORITES_TAB`) di layar kasir (`/pos`).
  - Dukungan penuh **Logo Usaha (`FR-SET-01`)**: validasi URL `https://` / internal `/api/tenant/logo`, penyimpanan lokal aman (`src/lib/storage/tenant-logo.ts`, cek *magic bytes* PNG/JPEG/WebP, maks 512 KB, batas `realpath()`, `CSP: sandbox`), unggah/hapus di `/dashboard/settings`, serta tampilan logo di Top Bar Kasir dan Struk Thermal (`58mm`/`80mm`).
- **Verifikasi Penuh MVP Mode Online (22 Desember 2026):**
  - `npm test` (`vitest run`): **114/114 tes lulus di 10 file tes** (termasuk `tests/m5-online-polish.test.ts` 4 tes) terhadap MySQL 8.4 (`ONLY_FULL_GROUP_BY`).
  - `npx tsc --noEmit`: lulus (0 error).
  - `npm run lint`: lulus (0 error/warning).
  - `npm run build`: lulus bersih tanpa warning (`next build` Next.js 16.4.6 Turbopack, 23/23 halaman & seluruh route API/SSR termasuk `/api/tenant/logo`).
  - `codegraph sync` & `codegraph status`: **`[OK] Index is up to date`** (`155` files, `3.468` nodes, `9.928` edges, `50` routes).

### Status Selanjutnya
- [x] **Milestone 5 (M5):** Laporan harian dan per item/kategori sesuai zona waktu bisnis, penampil log audit untuk pemilik, analitik event, panduan onboarding terpadu, serta hardening keamanan & performa (`[SEC-01]` sampai `[SEC-05]`).

---

## 7. Mode 1 Toko (Opsi A - Entitlement Gate & Single-Store UI) - 27 Desember 2026

Implementasi penyederhanaan operasional UMKM bertoko tunggal di atas arsitektur multi-tenant yang tetap utuh:

- **Fase 1 (Skema & Config):** Migrasi `drizzle/0005_tiny_toad.sql` menambahkan kolom `plan` (`enum('single','multi_outlet') DEFAULT 'single' NOT NULL`) dan `max_outlets` (`int DEFAULT 1 NOT NULL`) pada tabel `tenants` (`src/db/schema.mysql.ts`), serta helper `src/lib/config/app-mode.ts` (`TENANT_PLANS`, `TENANT_PLAN_LABELS`, `isSingleTenantMode()`).
- **Fase 2 (Entitlement Outlet Anti-Race):** Penambahan `src/lib/validators/outlet.ts`, query locking di `src/repositories/outlet.repository.ts` (`lockTenantEntitlementForUpdate`, `countActiveOutletsByTenant`, `findTenantEntitlement`, `listActiveOutletDetailsByTenant`, `hasAnyTenant`), `src/services/outlet.service.ts`, dan route `src/app/api/outlets/route.ts` (`GET` daftar + entitlement, `POST` khusus `owner` dengan `assertSameOriginRequest`, `FOR UPDATE` pada baris `tenants`, audit log `outlet.created`, dan penolakan `403 OUTLET_LIMIT_REACHED`).
- **Fase 3 (Single-Tenant Registration Lock & Anti Mass-Assignment):** Pembaruan `src/services/auth.service.ts` (`isRegistrationOpen()` serta `runSingleTenantRegistrationTransaction()` memakai koneksi pool khusus dengan MySQL `GET_LOCK`/`RELEASE_LOCK` hingga pasca `COMMIT`/`ROLLBACK`, `connection.destroy()` jika release gagal, respons `403 REGISTRATION_CLOSED` / `409 REGISTRATION_BUSY`), serta penguncian allowlist `nextValues` pada `src/services/tenant.service.ts` sehingga `plan` dan `maxOutlets` tidak dapat diubah lewat `PATCH /api/tenant/settings` (status entitlement tetap dikembalikan sebagai field read-only).
- **Fase 4 (Penyederhanaan UI Mode 1 Toko):** Penyembunyian pemilih, badge, dan kolom outlet saat `outlets.length <= 1` pada `/dashboard`, `onboarding-checklist.tsx`, `/pos` & `pos-shift-dialog.tsx`, `/dashboard/stock`, `/dashboard/transactions`, `/dashboard/reports`, dan `/dashboard/users` (auto-assign `outlets[0].id`). Penambahan kartu read-only **Paket & Cabang** dengan tombol `Tambah Cabang` terkunci di `tenant-settings-form.tsx` (`/dashboard/settings`), serta penyesuaian visibilitas pendaftaran pada `/login`, `login-form.tsx`, dan `/register`.
- **Fase 5B (Dokumentasi & Diagram Arsitektur):** Pembaruan `docs/ALGORITMA_SISTEM.md` (termasuk cakupan migrasi `0005`, `GET/POST /api/outlets`, `SINGLE_TENANT_MODE` + `GET_LOCK`, anti mass-assignment, dan UI 1 toko), pencatatan progres di `docs/PROGRESS.md`, serta render ulang diagram `docs/diagrams/01-arsitektur-sistem.png` (`3200x3048 px`) dan `docs/diagrams/02-erd-database.png` (`3840x4352 px`).

---

## 8. Perbaikan Hardcode, White-Label, & Hardening Keamanan - 27 Desember 2026

**Status:** Selesai & Terverifikasi.

- **Env Config & Hardening Keamanan:**
  - `SESSION_COOKIE_SECURE` untuk dukungan LAN HTTP pada skenario deployment Jual Putus.
  - Perluasan blocklist `INSECURE_PLACEHOLDER_SECRETS` pada `src/lib/auth/session.ts`.
  - `APP_ORIGIN` dan parsing *rightmost proxy hop* di `resolveExpectedOrigin()` (`src/lib/http/api-response.ts`).
  - Konfigurasi `DB_POOL_LIMIT` untuk batas pool koneksi MySQL, serta MySQL DB-scoped `GET_LOCK`/`RELEASE_LOCK`.
- **Integrasi Pengaturan Metode Pembayaran:** Pemasangan `PaymentMethodsManagement` di `/dashboard/settings` (`src/app/dashboard/settings/page.tsx`) dengan *parallel server fetch* (`Promise.all`).
- **White-Label, Utilitas Bersama & Tema Semantik:**
  - Sentralisasi brand white-label (`src/lib/constants/brand.ts`) dan batas shared client-safe (`src/lib/constants/limits.ts`).
  - Penambahan helper `escapeLikePattern` (`src/lib/sql-utils.ts`), deduplikasi `src/lib/datetime.ts`, sinkronisasi pesan error validator, dan penggantian inline hex ke token tema CSS (`--dark-panel-*`, `bg-chart-2`, `accent-primary`).
- **Pengujian:** Unit tests baru `tests/m6-hardcode-hardening.test.ts` (38 tes).

---

## 9. Object Storage S3-Compatible (Cloudflare R2 / MinIO / S3) & Upload Foto Menu Katalog - 27 Desember 2026

**Status:** Selesai & Terverifikasi.

- **Abstraksi Object Storage & Validasi Gambar:**
  - Instalasi `@aws-sdk/client-s3` (`^3.1197.0`).
  - Abstraksi unified `src/lib/storage/object-storage.ts` (`STORAGE_DRIVER=local|s3`, *Hybrid Serving Mode*: Private Bucket via API proxy sebagai default atau CDN publik melalui `S3_PUBLIC_BASE_URL`).
  - Validasi gambar bersama di `src/lib/storage/image-validation.ts`.
- **Logo Tenant & Foto Menu Katalog:**
  - Migrasi Logo Tenant (`src/lib/storage/tenant-logo.ts`, `src/app/api/tenant/logo/route.ts`).
  - Penyimpanan Foto Menu Katalog (`src/lib/storage/item-image.ts`, `src/app/api/items/[id]/image/route.ts`) dengan proteksi anti-IDOR lintas tenant, RBAC `owner`/`manager`, serta validator `/api/items/<uuid>/image`.
- **UI Katalog (`CatalogItemDialog`):** Upgrade `src/components/dashboard/catalog-item-dialog.tsx` dengan tombol Unggah/Ganti/Hapus Foto (PNG/JPEG/WebP maks 2 MB, preview `4:3`, dukungan mode Tambah Baru & Edit, plus fallback URL manual).
- **Dokumentasi & Template Env:** Pembaruan `.env.example`, `docs/PANDUAN_JUAL_PUTUS.md` (Bagian 6: Object Storage), dan penambahan `docs/CLOUDFLARE_R2_BEST_PRACTICE.md`.
- **Pengujian:** Unit & integration tests baru `tests/m6-object-storage.test.ts` (14 tes).

### 9.1 Object Storage Operations Phase 2 - 27 Desember 2026
- **Auto-Optimasi Gambar Server-Side (`sharp`):** Penambahan `src/lib/storage/image-optimizer.ts` (`IMAGE_AUTO_OPTIMIZE=true` default; auto-orient + strip EXIF/GPS, batas *pixel-bomb* `16 MP`, logo maks `512px` WebP kualitas `85`, foto menu maks `800px` WebP kualitas `82`, fallback ke buffer tervalidasi bila hasil WebP melebihi batas ukuran).
- **Listing & Diagnostik Storage:** Penambahan `listStorageObjects` untuk enumerasi object lintas driver (`local`/`s3`) serta CLI verifikasi `npm run check:storage` (`Put -> Get -> Delete`).
- **Orphan Cleanup Aman:** Penambahan `npm run cleanup:storage` dengan mode *dry-run* sebagai default dan masa tenggang (*grace period*) minimal `60` menit (`-- --apply --min-age-minutes=60`) sebelum menghapus object yang tidak lagi dirujuk di MySQL.
- **Dokumentasi & Template Env (Phase 3):** Pembaruan `.env.example` (`# IMAGE_AUTO_OPTIMIZE=true`), `docs/CLOUDFLARE_R2_BEST_PRACTICE.md` (Bagian 3, 6, 7), dan `docs/PANDUAN_JUAL_PUTUS.md` (Bagian 6).

---

## 10. Baseline Verifikasi Terbaru (27 Desember 2026)
- `npm run lint`: **PASS** (0 error, 0 warning).
- `npx tsc --noEmit`: **PASS** (exit 0).
- `npm test` (MySQL `8.4.3`): **PASS** (14/14 file tes, 184/184 tes lulus, termasuk `tests/m6-storage-ops.test.ts` 11 tes).
- `npm run build`: **PASS** (exit 0, 24/24 static pages + seluruh route termasuk `/api/outlets` dan `/api/items/[id]/image`).
- `npm run check:storage`: **PASS** (exit 0, round-trip PUT -> GET -> DELETE -> VERIFY sukses, 0 file probe tersisa).
- `npm run cleanup:storage`: **PASS** (exit 0, default dry-run read-only, 0 orphan terdeteksi).

---

## 11. Rencana Langkah Lanjutan (Next Steps)
- [ ] Commit perubahan terbaru (Object Storage + dokumentasi Cloudflare R2 best practice + `docs/PROGRESS.md`).
- [ ] Opsional: aktivasi Cloudflare R2 nyata di `.env` mengikuti `docs/CLOUDFLARE_R2_BEST_PRACTICE.md`.
- [ ] Opsional: peningkatan lanjutan seperti script diagnostik `npm run check:storage`, auto-kompresi WebP (`sharp`), atau eksekusi item audit UI `audit-004` bila dibutuhkan.
