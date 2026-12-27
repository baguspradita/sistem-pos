# Dokumentasi Arsitektur & Algoritma Sistem KasirUMKM

Dokumen ini memaparkan arsitektur, skema basis data 20 tabel, dan spesifikasi deterministik enam algoritma inti pada aplikasi **KasirUMKM** (`pos-umkm`). Seluruh penjelasan, batas validasi, kode status HTTP, nama tabel/kolom, dan alur transaksi diturunkan langsung dari kode sumber terverifikasi pada `src/`.

Daftar diagram teknis pendamping (`docs/diagrams/`):

| Berkas Diagram | Resolusi (2x Retina) | Cakupan |
|---|---|---|
| `01-arsitektur-sistem.png` | `3200 x 3048 px` | 6 lapisan arsitektur, keamanan CSRF/JWT/RBAC, mode 1 toko & `outlet.service`, penyimpanan MySQL & logo lokal |
| `02-erd-database.png` | `3840 x 4352 px` | ERD lengkap 20 tabel MySQL 8.4 (5 domain), termasuk `plan`/`max_outlets` (migrasi `0005`), kebijakan `onDelete` |
| `03-flowchart-kasir-checkout-shift.png` | `3360 x 2950 px` | Flowchart `openShift`, `closeShift`, dan `createSale` atomik |
| `04-flowchart-void-stok-katalog.png` | `3360 x 2324 px` | Flowchart `voidSale`, `adjustStock`, `importItemsFromCsv`, dan catatan `updateItem` |
| `05-sequence-auth-rbac-ratelimit.png` | `3360 x 2686 px` | Sequence UML login dual-scope rate limit, verifikasi sesi/RBAC, dan registrasi atomik |

---

## 1. Ringkasan Arsitektur & Prinsip Rekayasa

KasirUMKM dibangun di atas **Next.js 16.4.6** (App Router, React 19.3.0, Tailwind CSS v4), **Drizzle ORM 0.45.4**, **MySQL 8.4 (InnoDB)** via `mysql2 3.26.0`, **Zod 4.6.7** untuk validasi skema HTTP, **jose 6.2.19** untuk JWT HS256, dan **bcryptjs 3.0.3** untuk hashing kata sandi.

![Arsitektur Sistem](./diagrams/01-arsitektur-sistem.png)

### 1.1 Enam Lapisan Arsitektur

1. **Client Layer (`src/app/*`, `src/components/pos/*`)**
   - Antarmuka kasir (`/pos`) memakai `useSyncExternalStore` untuk menyinkronkan keranjang belanja dan mode tampilan katalog (`Padat` / `Foto`) dengan `localStorage` lintas tab tanpa mismatch hidrasi SSR.
   - Antarmuka menyederhanakan elemen cabang secara otomatis saat `outlets.length <= 1` (mengurangi kebingungan pengguna paket 1 toko) dan menyembunyikan tautan registrasi ketika `SINGLE_TENANT_MODE=true` dan usaha pertama sudah terdaftar.
   - Setiap draft checkout menghasilkan `checkoutIdempotencyKey` berbasis `uuidv7()` di sisi klien (`src/components/pos/pos-workspace.tsx`). Percobaan ulang jaringan mengirim kunci yang sama sehingga server tidak memotong stok ganda.
   - Cetak struk termal menggunakan portal `#thermal-receipt-print` dengan CSS `@media print` (`src/app/globals.css`) yang menyembunyikan seluruh elemen halaman selain struk pada lebar kertas `58mm` atau `80mm`.
2. **HTTP Edge & Security Gate (`src/app/api/*`, `src/lib/http/api-response.ts`)**
   - `assertSameOriginRequest` memeriksa `Sec-Fetch-Site` serta `Origin`/`Referer` terhadap header `Host` (atau `x-forwarded-host`/`x-forwarded-proto` bila `TRUSTED_PROXY_COUNT > 0`). Guard ini terpasang pada seluruh **20 file route mutasi terautentikasi (21 handler mutasi, termasuk `POST /api/outlets`)**. Catatan faktual: endpoint publik `POST /api/auth/login` dan `POST /api/auth/register` tidak memanggil `assertSameOriginRequest`, melainkan dilindungi rate limiter berbasis basis data dan validasi Zod.
   - `parseJsonBody` mewajibkan `Content-Type: application/json` dan memvalidasi JSON dengan skema Zod v4 (termasuk `createOutletSchema` dan allowlist `updateTenantSettingsSchema`) sebelum data masuk ke service.
   - `handleApiError` menerjemahkan hierarki `AppError` menjadi respons JSON terstruktur (`400`, `401`, `403`, `404`, `409`, `429`) lengkap dengan header `Retry-After` pada `RateLimitError` serta menyembunyikan detail kesalahan internal pada status `500`.
   - `extractClientIp` hanya membaca `x-forwarded-for` (berdasarkan jumlah hop `TRUSTED_PROXY_COUNT`) atau `x-real-ip` bila `TRUSTED_PROXY_COUNT === 1` dan memvalidasi format alamat dengan `node:net isIP()`. Jika tanpa proxy tepercaya, nilai fallback adalah `"unverified-direct"`.
3. **Authentication, Session & RBAC Context (`src/lib/auth/*`, `src/lib/config/app-mode.ts`, `src/services/outlet-context.ts`)**
   - Sesi disimpan pada cookie `pos_session` (`HttpOnly`, `SameSite=Lax`, `Secure` pada `NODE_ENV === "production"`, `path: "/"`, `maxAge: 604800` / 7 hari).
   - Token berupa JWT HS256 (`jose`) dengan `AUTH_SECRET` minimal 32 byte UTF-8 (menolak nilai placeholder bawaan), `iss: "kasirumkm"`, `aud: "pos-session"`, serta klaim wajib `jti`, `exp`, dan `iat`.
   - Setiap request terautentikasi memverifikasi keberadaan baris `user_sessions` dengan `revoked_at IS NULL AND expires_at > now` yang di-JOIN ke `users` (`is_active = true`) dan `tenants`. Pencabutan sesi atau penonaktifan akun langsung berlaku tanpa menunggu JWT kedaluwarsa.
   - Otorisasi memakai 15 izin terpusat pada `src/lib/auth/permissions.ts`:
     - **`owner` (Pemilik): 15 izin** (seluruh izin termasuk `audit:view`, `users:view`, `users:manage`, `settings:manage`).
     - **`manager` (Manajer): 11 izin** (`dashboard:view`, `pos:operate`, `shift:manage`, `items:view`, `items:manage`, `stock:manage`, `payment_methods:manage`, `sales:read`, `reports:view`, `sales:void`, `settings:read`).
     - **`cashier` (Kasir): 6 izin** (`dashboard:view`, `pos:operate`, `shift:manage`, `items:view`, `sales:read`, `settings:read`).
   - `outletId` **tidak disimpan di JWT**; `resolveOutlet()` memvalidasi keanggotaan outlet aktif pada tabel `user_outlets` untuk setiap request.
   - `src/lib/config/app-mode.ts` menyediakan konstanta `TENANT_PLANS` (`"single" | "multi_outlet"`), `TENANT_PLAN_LABELS`, dan helper `isSingleTenantMode()` yang membaca `process.env.SINGLE_TENANT_MODE`.
4. **Service & Transaction Layer (`src/services/*`, `src/lib/money.ts`, `src/lib/datetime.ts`)**
   - Memegang seluruh aturan bisnis, batas transaksi `db.transaction(async (tx) => ...)`, strategi pembayaran (`payment-strategy.ts`), kalkulasi milli-unit integer, konversi zona waktu UTC setengah terbuka, serta pencatatan log audit dan event analitik.
   - Layanan inti: `auth.service`, `outlet.service`, `tenant.service`, `shift.service`, `checkout.service`, `void.service`, `stock.service`, `catalog.service`, `report.service`, dan `audit.service`, didukung `sale.service`, `payment-method.service`, `user.service`, `analytics.service`, `outlet-context.ts`, dan `actor.ts`.
5. **Repository Layer (`src/repositories/*`)**
   - Berisi 10 repositori Drizzle ORM bertipe `DbExecutor` (`db` atau `tx`) ditambah `types.ts`.
   - Mengenkapsulasi locking baris `FOR UPDATE`, pembaruan stok kondisional `WHERE quantity >= ?`, upsert atomik `sale_counters`, dan kueri agregasi yang patuh pada mode MySQL `ONLY_FULL_GROUP_BY`.
6. **Storage Layer (`src/db/*`, `src/lib/storage/tenant-logo.ts`)**
   - **MySQL 8.4 (InnoDB)**: Pool koneksi `connectionLimit: 10`, `maxIdle: 10`, `idleTimeout: 60000`, `timezone: "Z"`, dan `supportBigNumbers: true`. Seluruh kolom waktu bertipe `datetime(3)` dengan default `UTC_TIMESTAMP(3)`.
   - **Penyimpanan Logo Lokal (`storage/logos/` atau `TENANT_LOGO_DIR`)**: Batas `512 KB`, verifikasi magic-byte untuk PNG/JPEG/WebP (`detectLogoFormat`), penulisan atomik temp file (`flag: "wx"`, `mode: 0o600`) diikuti `fs.rename()`, verifikasi batas direktori `realpath()` terhadap path traversal/symlink, serta header respons `X-Content-Type-Options: nosniff` dan `Content-Security-Policy: sandbox` (`Cache-Control: private, max-age=3600`).

### 1.2 Prinsip Rekayasa Inti

| Prinsip | Implementasi Teknis |
|---|---|
| **Multi-tenant Isolation** | 19 dari 20 tabel membawa kolom `tenant_id` wajib; seluruh kueri repository menyertakan predikat `eq(table.tenantId, ctx.tenantId)`. `assertSameTenant()` menjadi guard tambahan pada pembaruan katalog. |
| **Atomic ACID Transactions** | Registrasi tenant, buka/tutup shift, checkout, void, penyesuaian stok, dan impor CSV dijalankan dalam satu `db.transaction()`. Kegagalan di tengah proses memicu `ROLLBACK` penuh. |
| **Anti-Deadlock Lock Ordering** | `consumeLoginAttemptSlot` mengurutkan scope `[ip, "__global__"].sort()`; `createSale` mengurutkan `itemIds` menaik sebelum penguncian item dan stok; `voidSale` mengurutkan pemulihan ledger per `itemId` menaik agar selaras dengan checkout. |
| **Integer Milli-Unit Arithmetic** | Nilai Rupiah disimpan sebagai `bigint` bulat (batas `MAX_MONEY_AMOUNT = 1_000_000_000_000`). Kuantitas `decimal(12,3)` dikonversi ke integer per seribu (`QUANTITY_SCALE = 1_000`) pada `src/lib/money.ts` dengan pembulatan setengah ke atas (`Math.floor((scaled + 500) / 1000)`), sehingga tidak ada galat floating-point. |
| **Immutable Historical Snapshots** | `sale_items` membekukan `item_name_snapshot`, `unit_name_snapshot`, `unit_allow_decimal_snapshot`, dan `price_snapshot`. `payments` membekukan `method_name_snapshot`. `audit_logs` membekukan `actor_name_snapshot`. Perubahan master katalog atau nama staf tidak mengubah struk dan laporan masa lalu. |
| **Sargable UTC Timezone Queries** | Rentang tanggal bisnis `WIB` (`+07:00`), `WITA` (`+08:00`), atau `WIT` (`+09:00`) diubah ke interval setengah terbuka `[startUtc, endExclusiveUtc)` sehingga MySQL dapat memanfaatkan indeks B-Tree `sold_at` tanpa membungkus kolom dengan `DATE()`. |

---

## 2. Desain Database & Penjelasan 20 Tabel

Skema MySQL 8.4 didefinisikan secara penuh pada `src/db/schema.mysql.ts`. Hampir seluruh kunci utama menggunakan **UUIDv7** (`char(36)`) yang terurut secara waktu agar penyisipan B-Tree InnoDB tetap berurutan dan meminimalkan fragmentasi halaman.

![ERD Database](./diagrams/02-erd-database.png)

### 2.1 Domain A: Tenant, Outlet & Autentikasi (6 Tabel)

1. **`tenants`** (Root entitas untuk 19 tabel lain): menyimpan profil usaha (`name`, `business_type` 6 nilai, `timezone` 3 zona waktu Indonesia, `currency` default `"IDR"`, `phone`, `address`, `logo_url`), entitlement paket cabang dari migrasi `0005_tiny_toad.sql` (`plan` enum `'single' | 'multi_outlet'` default `'single'`, `max_outlets` integer default `1`), preferensi struk (`receipt_width` `58 | 80`, `receipt_header`, `receipt_footer`), feature flag modul (`module_stock`, `module_shift`, `module_customer`, `module_tax`), dan `onboarding_completed`.
2. **`outlets`**: daftar cabang usaha milik tenant (`is_active`). Indeks: `(tenant_id, is_active)`.
3. **`users`**: akun pemilik, manajer, atau kasir (`role` enum `owner | manager | cashier`, `email` unik global `users_email_unique`, `password_hash`, `pin_hash` opsional, `is_active`). Indeks: `(tenant_id, is_active)` dan `(tenant_id, role)`.
4. **`user_outlets`**: tabel pivot relasi M:N antara `users` dan `outlets` dalam satu tenant. Constraint unik: `(tenant_id, user_id, outlet_id)`. Menjadi dasar otorisasi `resolveOutlet()`.
5. **`user_sessions`**: menyimpan sesi aktif berbasis server dengan PK `id` = klaim `jti` JWT, `expires_at`, dan `revoked_at`. Relasi `tenant_id` dan `user_id` memakai `onDelete: "cascade"`.
6. **`login_attempts`** (*standalone*, tanpa `tenant_id`): pencatat percobaan rate limit login dan registrasi dengan constraint unik `(email, ip_address)` dan indeks `(email)`. Menyimpan `attempts`, `locked_until`, dan `last_attempt_at`.

### 2.2 Domain B: Katalog & Harga (4 Tabel)

7. **`units`**: satuan produk per tenant (`name`, `symbol`, `allow_decimal`). Unik: `(tenant_id, name)`.
8. **`categories`**: pengelompokan katalog (`name`, `sort_order`). Unik: `(tenant_id, name)`. Indeks: `(tenant_id, sort_order)`.
9. **`items`**: master barang dan jasa (`type` enum `barang | jasa`, `category_id` opsional dengan `onDelete: "set null"`, `unit_id` restrict, `name`, `sku`, `barcode`, `image_url`, `price` bigint, `track_stock`, `is_favorite`, `is_active`). Indeks: `(tenant_id, is_active)`, `(tenant_id, sku)`, `(tenant_id, barcode)`, `(tenant_id, category_id)`, dan `(tenant_id, name)`.
10. **`price_history`** (*append-only*): merekam perubahan harga item (`old_price`, `new_price`, `changed_by` dengan `onDelete: "set null"`). Indeks: `(tenant_id, item_id, created_at)`.

### 2.3 Domain C: Shift & Penjualan POS (6 Tabel)

11. **`payment_methods`**: master metode pembayaran tenant (`name`, `type` enum `cash | non_cash`, `is_active`, `requires_reference`, `sort_order`). Unik: `(tenant_id, name)`.
12. **`shifts`**: siklus buka/tutup laci kasir per outlet (`status` enum `open | closed`, `opening_cash`, `expected_cash`, `actual_cash`, `cash_difference`, `closing_note`, `opened_at`, `closed_at`). Indeks: `(tenant_id, cashier_id, status)` dan `(tenant_id, outlet_id, opened_at)`.
13. **`sale_counters`**: penghitung urutan struk harian atomik per outlet dan tanggal bisnis zona waktu tenant (`date_key` `char(8)` format `YYYYMMDD`, `last_number`). Unik: `(tenant_id, outlet_id, date_key)`.
14. **`sales`**: header struk dengan PK `id` UUIDv7 (dapat berasal dari retry klien), `shift_id` (`onDelete: "set null"`), `cashier_id` (restrict), `idempotency_key`, `receipt_number`, `subtotal`, `total`, `client_total`, `has_price_discrepancy`, `status` (`completed | voided`), `void_reason`, `voided_by` (`onDelete: "set null"`), `voided_at`, dan `sold_at`. Constraint unik: `(tenant_id, idempotency_key)` dan `(tenant_id, outlet_id, receipt_number)`. Indeks: `(tenant_id, sold_at)`, `(tenant_id, outlet_id, sold_at)`, `(tenant_id, shift_id)`, dan `(tenant_id, status)`.
15. **`sale_items`**: detail baris penjualan berisi snapshot imutabel (`item_name_snapshot`, `unit_name_snapshot`, `unit_allow_decimal_snapshot`, `price_snapshot`), `item_id` (`onDelete: "set null"`), `quantity` (`decimal(12,3)`), dan `subtotal` (`bigint`). Indeks: `(tenant_id, sale_id)` dan `(tenant_id, item_id)`.
16. **`payments`**: pencatatan pembayaran struk (`payment_method_id` `onDelete: "set null"`, `method_name_snapshot`, `method_type`, `amount`, `cash_received`, `change_amount`, `reference_number`). Indeks: `(tenant_id, sale_id)` dan `(tenant_id, method_type)`.

### 2.4 Domain D: Inventori & Mutasi Stok (2 Tabel)

17. **`stock_levels`**: saldo stok terkini per `(tenant_id, outlet_id, item_id)` unik bertipe `decimal(12,3)` default `"0.000"` untuk pembacaan cepat saat checkout.
18. **`stock_ledger`** (*append-only*): jurnal setiap mutasi stok dengan `type` enum (`sale | purchase_in | adjustment | void_return`), `quantity_delta`, `quantity_after`, `reason`, `reference_type` (`sale | manual | void`), `reference_id`, dan `created_by` (`onDelete: "set null"`). Indeks: `(tenant_id, outlet_id, item_id, created_at)` dan `(tenant_id, reference_type, reference_id)`.

### 2.5 Domain E: Audit & Analitik (2 Tabel)

19. **`audit_logs`** (*read-only*, hanya untuk `owner`): mencatat `actor_id` (`onDelete: "set null"`), `actor_name_snapshot`, `action`, `entity_type`, `entity_id`, `before_value` (JSON ter-redaksi), dan `after_value` (JSON ter-redaksi). Indeks: `(tenant_id, created_at)`, `(tenant_id, entity_type, entity_id)`, dan `(tenant_id, actor_id)`.
20. **`analytics_events`**: pencatat event telemetri produk (`signup_completed`, `shift_closed`, `sale_completed`, `first_transaction_by_new_cashier`, `item_created`, `report_viewed`) dengan `properties` JSON. Indeks: `(tenant_id, event_name, created_at)`.

### 2.6 Ringkasan Kebijakan Foreign Key (`onDelete`)

- **`cascade`**: hanya `user_sessions.tenant_id` dan `user_sessions.user_id` agar sesi langsung lenyap bila akun/tenant dihapus.
- **`set null`**: kolom riwayat opsional (`items.category_id`, `price_history.changed_by`, `sales.shift_id`, `sales.voided_by`, `sale_items.item_id`, `payments.payment_method_id`, `stock_ledger.created_by`, `audit_logs.actor_id`) sehingga penghapusan referensi master tidak merusak catatan transaksi atau audit.
- **`restrict` (default InnoDB)**: seluruh referensi inti lainnya agar data historis tidak menjadi yatim tanpa sengaja.

---

## 3. Spesifikasi Detail 6 Algoritma Inti

### Algoritma 1: Registrasi Tenant Atomik & Dual-Scope Anti-Brute-Force Login

Sumber: `src/app/api/auth/login/route.ts`, `src/app/api/auth/register/route.ts`, `src/lib/auth/rate-limit.ts`, `src/lib/auth/session.ts`, `src/services/auth.service.ts`.

![Sequence Auth & RBAC](./diagrams/05-sequence-auth-rbac-ratelimit.png)

#### 1A. Login & Dual-Scope Rate Limit (`authenticateUser`)
- **Input**: `{ email, password }` (tervalidasi `loginSchema`), `ipAddress` dari `extractClientIp()`.
- **Konstanta**: `MAX_LOGIN_ATTEMPTS = 5`, `MAX_GLOBAL_LOGIN_ATTEMPTS = 15`, `GLOBAL_IP_SCOPE = "__global__"`, `RATE_LIMIT_WINDOW_MS = 15 menit`, `LOCKOUT_DURATION_MS = 15 menit`, `MAX_DEADLOCK_RETRIES = 6`, `BCRYPT_SALT_ROUNDS = 10`.
- **Langkah deterministik**:
  1. Normalisasi `email` (`trim().toLowerCase().slice(0, 255)`) dan `ip` (bila kosong atau sama dengan `"__global__"`, diganti `"unknown"`).
  2. Panggil `consumeLoginAttemptSlot(email, ip)` **sebelum** menjalankan `bcrypt.compare` agar banjir request paralel tidak bisa melewati kuota:
     - Urutkan dua scope secara leksikografis: `scopes = [normalizedIp, "__global__"].sort()`.
     - Jalankan `ensureScopeRowsExist()` dengan `INSERT IGNORE` (berulang otomatis bila `ER_LOCK_DEADLOCK` / `errno 1213`, maks 6 kali dengan jitter 5..19 ms).
     - Di dalam `db.transaction()`, kunci kedua baris dengan `SELECT ... ORDER BY ip_address ASC FOR UPDATE`. Bila salah satu baris baru saja dihapus oleh reset konkuren, sisipkan ulang dan kunci kembali.
     - Jika ada baris dengan `locked_until > now`, kembalikan `{ allowed: false, retryAfterSeconds }` (nilai terbesar) -> HTTP **`429 Too Many Requests`** dengan header `Retry-After`.
     - Jika tidak terkunci, naikkan `attempts` (reset ke `1` bila jendela 15 menit atau kunci telah kedaluwarsa). Bila `attempts >= maxAttempts` (5 untuk IP, 15 untuk global), set `locked_until = now + 15 menit`.
  3. Query `users INNER JOIN tenants` berdasarkan `email` (`LIMIT 1`).
  4. Jika pengguna tidak ditemukan, tetap jalankan `bcrypt.compare(password, DUMMY_PASSWORD_HASH)` untuk menyamakan durasi respons (mitigasi timing enumeration), lalu lempar `AuthError` (`401`).
  5. Verifikasi `bcrypt.compare(password, account.passwordHash)`. Gagal -> `401`. Akun `isActive === false` -> `ForbiddenError` (`403`).
  6. Pada login sukses, panggil `resetLoginRateLimit()` yang menghapus baris `(email, ip)` dan `(email, "__global__")` dari `login_attempts`.
  7. `createSessionCookie()` membuat UUIDv7 `jti`, menyimpan `user_sessions` (TTL 7 hari), menandatangani JWT HS256 via `jose`, dan memasang cookie `pos_session`.
- **Kompleksitas**: `O(1)` operasi DB terindeks (maks 2 baris rate limit terkunci + 1 query akun + 1 delete + 1 insert sesi) + 1 komputasi `bcrypt` konstan.

#### 1B. Registrasi Usaha Baru Atomik (`registerOwnerAndTenant`)
- **Input**: `{ businessName, businessType, timezone, ownerName, email, password }` (`registerSchema`).
- **Rate limit**: `checkRegisterRateLimit(ip)` memakai baris `email = "__register__"` pada `login_attempts` dengan batas `MAX_REGISTER_ATTEMPTS = 5` per `60 menit` per IP -> `429 Retry-After`.
- **Langkah deterministik**:
  1. Jika `isSingleTenantMode()` bernilai `true` dan `hasAnyTenant(db)` sudah `true`, tolak segera dengan `403 REGISTRATION_CLOSED`.
  2. Cek awal apakah `email` sudah terdaftar di `users` (`LIMIT 1`). Jika ada -> `409 Conflict`.
  3. Hash kata sandi di luar transaksi (`bcrypt.hash(password, 10)`) agar tidak menahan lock DB selama komputasi CPU berat.
  4. Di dalam satu `db.transaction()` (khusus mode 1 toko dibungkus `runSingleTenantRegistrationTransaction()` dengan advisory lock MySQL `GET_LOCK("pos_single_tenant_register", 5)` pada koneksi khusus hingga `COMMIT`/`ROLLBACK` selesai, lalu `RELEASE_LOCK` pada `finally`), sisipkan 7 kelompok entitas secara atomik:
     - `tenants` (default `currency: "IDR"`, `plan: "single"`, `maxOutlets: 1`, `receiptWidth: 58`, `moduleStock: true`, `moduleShift: true`, `moduleCustomer: false`, `moduleTax: false`, `onboardingCompleted: false`).
     - `outlets` (`"Outlet Utama"`, `isActive: true`).
     - `users` (`role: "owner"`, `isActive: true`).
     - `user_outlets` (pemetaan pemilik ke Outlet Utama).
     - `units` default (4 satuan): `pcs` (`allowDecimal: false`), `porsi` (`false`), `kg` (`true`), `liter` (`true`).
     - `payment_methods` default (3 metode): `Tunai` (`cash`, `requiresReference: false`), `QRIS` (`non_cash`, `true`), `Transfer Bank` (`non_cash`, `true`).
     - `analytics_events` (`eventName: "signup_completed"`).
  5. Tangkap `ER_DUP_ENTRY` (`errno 1062`) sebagai `409 Conflict` bila terjadi race condition email kembar.
  6. Setelah commit, panggil `createSessionCookie()` dan kembalikan `201 Created`.
- **Kompleksitas**: `O(1)` jumlah statement batch tetap dalam satu transaksi atomik.
---

### Algoritma 2: Manajemen Siklus Shift & Rekonsiliasi Kas

Sumber: `src/services/shift.service.ts`, `src/repositories/shift.repository.ts`, `src/repositories/outlet.repository.ts`, `src/repositories/payment.repository.ts`, `src/lib/validators/shift.ts`.

#### 2A. Buka Shift (`openShift` / `POST /api/shifts/open`)
- **Input**: `outletId?` (UUID), `openingCash` (integer Rupiah `0 .. 1_000_000_000_000`).
- **Langkah deterministik**:
  1. Verifikasi `assertSameOriginRequest`, `requireAuth()`, izin `shift:manage` (`403` bila ditolak), dan `resolveOutlet()`.
  2. Di dalam `db.transaction()`:
     - Kunci baris outlet via `lockOutletForUpdate()` (`SELECT outlets ... FOR UPDATE`). Langkah ini menyerialisasi dua request buka shift paralel pada outlet yang sama; jika tidak ada/nonaktif -> `404 NotFoundError`.
     - Periksa `findOpenShiftByOutlet()`. Jika masih ada shift `status = 'open'` -> **`409 Conflict`**.
     - Sisipkan baris baru `shifts` dengan `status = 'open'`, `opening_cash`, dan `opened_at`.
     - Catat `audit_logs` (`action: "shift.opened"`, `entityType: "shift"`).
  3. Kembalikan DTO shift (`201 Created`).

#### 2B. Tutup Shift & Rekonsiliasi (`closeShift` / `POST /api/shifts/close`)
- **Input**: `outletId?`, `actualCash` (integer Rupiah), `note?` (maks 500 karakter).
- **Rumus rekonsiliasi**:
  - `cashSales = COALESCE(SUM(payments.amount), 0)` dengan filter `sales.shift_id = shift.id`, `sales.status = 'completed'`, dan `payments.method_type = 'cash'`. Transaksi `non_cash` dan `voided` sengaja dikecualikan.
  - `expectedCash = addMoney(shift.openingCash, cashSales)`
  - `cashDifference = subtractMoney(actualCash, expectedCash)` (boleh bernilai negatif bila kas kurang).
- **Langkah deterministik**:
  1. Verifikasi `shift:manage` dan `resolveOutlet()`.
  2. Di dalam `db.transaction()`:
     - Kunci shift terbuka via `findOpenShiftByOutletForUpdate()`. Tidak ada -> **`409 Conflict`**.
     - Hitung `cashSales`, `expectedCash`, dan `cashDifference`.
     - Bila `cashDifference !== 0` dan `note.trim()` kosong -> `ROLLBACK` dan **`400 ValidationError`** (`note: ["Catatan wajib diisi bila ada selisih kas"]`).
     - Jalankan update kondisional `WHERE tenant_id = ? AND id = ? AND status = 'open'` untuk menutup shift (`affectedRows === 0` -> `409 Conflict`).
     - Catat `audit_logs` (`action: "shift.closed"`, `beforeValue: { openingCash }`, `afterValue: { cashSales, expectedCash, actualCash, cashDifference, closingNote }`).
     - Catat `analytics_events` (`eventName: "shift_closed"`, `differenceBucket`: `"exact" | "over" | "short"`).
- **Kompleksitas**: `O(1)` lock baris + `O(S)` agregasi SQL terindeks pada `sales_tenant_shift_idx` dan `payments_tenant_sale_idx` (dimana `S` adalah jumlah transaksi pada shift tersebut).

---

### Algoritma 3: Atomic POS Checkout, Idempotency & Anti-Deadlock Stock Deduction

Sumber: `src/services/checkout.service.ts`, `src/services/payment-strategy.ts`, `src/repositories/item.repository.ts`, `src/repositories/sale-counter.repository.ts`, `src/repositories/sale.repository.ts`, `src/repositories/stock.repository.ts`, `src/lib/validators/sale.ts`.

![Flowchart Shift & Checkout](./diagrams/03-flowchart-kasir-checkout-shift.png)

- **Input**: `outletId?`, `idempotencyKey` (`16..64` char `/^[A-Za-z0-9_-]+$/`), `clientTotal` (integer Rupiah), `items` (`1..100` baris unik per `itemId`, kuantitas desimal positif maks 3 angka di belakang koma), `payment` (`methodId`, `cashReceived?`, `referenceNumber?`).
- **Langkah deterministik**:
  1. **HTTP Gate & RBAC**: `assertSameOriginRequest`, `requireAuth()`, `parseJsonBody(createSaleSchema)`, cek izin `pos:operate`, dan `resolveOutlet()`.
  2. **Pre-check Idempotency (di luar transaksi)**: cari `sales` berdasarkan `(tenant_id, idempotency_key)`. Jika ditemukan, kembalikan `loadSaleResult()` tanpa memotong stok ulang atau membuat nomor struk baru.
  3. **Pre-check Tenant & Metode Bayar**: muat pengaturan tenant (`moduleShift`, `moduleStock`, `timezone`). Bila `moduleShift = true`, pastikan ada shift terbuka (`409` bila tutup). Muat `paymentMethod` dan pastikan `isActive = true` (`400`).
  4. **Batas Transaksi Atomik (`db.transaction`)**:
     - **Re-check Idempotency** (menutup celah race condition sebelum insert).
     - **Kunci Shift Terbuka**: `findOpenShiftByOutletForUpdate()`. Mencegah `closeShift()` paralel menutup shift di tengah proses checkout (`moduleShift && !shift` -> `409 Kasir Tutup`).
     - **Pengurutan `itemIds` Anti-Deadlock**: deduplikasi dan urutkan `itemIds` secara ascending (`Array.from(new Set(...)).sort()`), lalu panggil `findCheckoutItemsForUpdate()` (`items INNER JOIN units FOR UPDATE`) untuk mengambil harga dan status asli dari database (bukan kiriman klien). Catatan implementasi: kueri `findCheckoutItemsForUpdate` belum menambahkan `.orderBy(asc(items.id))` eksplisit di SQL; pengurutan kunci baris dilakukan secara eksplisit per item pada loop `stock_levels` setelah `sortedLines`.
     - **Validasi Item & Kalkulasi Milli-Unit**: pastikan seluruh item ditemukan (`404`), `isActive === true` (`400`), dan kuantitas berupa bilangan bulat bila `unitAllowDecimal === false` (`400`). Hitung ulang subtotal per baris (`multiplyMoney`) dan total (`calculateSaleTotals`). Tandai `hasPriceDiscrepancy = (input.clientTotal !== totals.total)`.
     - **Penyelesaian Pembayaran (`settlePayment`)**:
       - `cash`: wajib `cashReceived >= total`, hitung `changeAmount = subtractMoney(cashReceived, total)`.
       - `non_cash`: tolak bila `cashReceived` dikirim; bila `requiresReference = true`, wajib `referenceNumber` minimal 4 karakter (`400`).
     - **Nomor Struk Atomik (`nextSaleNumber`)**: hitung `dateKey = businessDateKey(soldAt, tenant.timezone)` (`YYYYMMDD`). Jalankan `INSERT INTO sale_counters ... VALUES (..., 1) ON DUPLICATE KEY UPDATE last_number = last_number + 1`, lalu baca `last_number` dan format menjadi `INV-YYYYMMDD-XXXX` (`padStart(4, "0")`; melebihi 9999 nomor bertambah digit tanpa mengulang).
     - **Insert `sales`** dan event `first_transaction_by_new_cashier` bila `ctx.role === "cashier"` dan jumlah transaksi selesai kasir tepat `1`.
     - **Potong Stok Deterministik (`sortedLines` urut `item.id` ascending)**: untuk tiap item bila `tenant.moduleStock && item.trackStock`:
       - Kunci `stock_levels` via `getStockLevelForUpdate()`. Belum ada baris -> `409 Conflict`.
       - Bandingkan integer milli-unit `beforeMillis < lineMillis` -> `409 Conflict`.
       - Jalankan pembaruan kondisional `UPDATE stock_levels SET quantity = quantity - ? WHERE ... AND quantity >= ?`. Jika `affectedRows === 0` -> `409 Conflict`.
       - Sisipkan baris append-only ke `stock_ledger` (`type: "sale"`, `quantityDelta` negatif, `quantityAfter`, `referenceType: "sale"`, `referenceId: saleId`).
     - **Batch Write & Commit**: batch `INSERT sale_items` (snapshot nama/satuan/allowDecimal/harga), `INSERT payments`, `recordAuditLog("sale.created")`, dan `INSERT analytics_events("sale_completed")`.
  5. **Race Fallback**: bila dua tab mengirim `idempotencyKey` identik secara bersamaan dan menembus pre-check, indeks unik `sales_tenant_idempotency_unique` memicu `ER_DUP_ENTRY` (`1062`). Blok `catch` memuat ulang transaksi pemenang melalui `findSaleByIdempotencyKey()` dan mengembalikan hasil yang sama.
- **Kompleksitas**: `O(k log k)` untuk pengurutan `k` baris item (`k <= 100`), `O(k)` lock stok berurutan, dan `O(1)` batch insert `sale_items`.

---

### Algoritma 4: Pembatalan Transaksi (Void) & Pemulihan Stok (`void_return`)

Sumber: `src/services/void.service.ts`, `src/repositories/sale.repository.ts`, `src/repositories/stock.repository.ts`, `src/lib/validators/sale.ts`.

- **Input**: `saleId` (UUID), `reason` (`3..500` karakter wajib).
- **Langkah deterministik**:
  1. Verifikasi `assertSameOriginRequest`, `requireAuth()`, dan RBAC `sales:void` (Kasir ditolak dengan **`403 Forbidden`**; hanya `owner` dan `manager` yang diizinkan).
  2. Di dalam `db.transaction()`:
     - Kunci baris transaksi via `findSaleByIdForUpdate()`. Tidak ada -> `404`. Sudah `status === "voided"` -> **`409 Conflict`**.
     - Jalankan pembaruan kondisional `markSaleVoided()` (`WHERE status = 'completed'`) untuk mengisi `status = 'voided'`, `void_reason`, `voided_by`, dan `voided_at`. **Snapshot shift yang sudah `closed` sengaja TIDAK diubah** agar histori rekonsiliasi laci kas tetap sesuai fisik saat penutupan.
     - Ambil seluruh entri `stock_ledger` dengan `reference_type = 'sale'` dan `reference_id = saleId`. Saring `type === 'sale'` dan `quantityDelta` diawali `"-"`, lalu urutkan `itemId` ascending agar urutan penguncian identik dengan `createSale` (anti-deadlock).
     - Untuk tiap entri (dengan `absQuantityDecimal(delta) > 0`): kunci `stock_levels FOR UPDATE` -> `incrementStock()` -> sisipkan entri append-only `stock_ledger` (`type: "void_return"`, `quantityDelta` positif, `quantityAfter`, `referenceType: "void"`, `referenceId: saleId`, `reason`).
     - Catat `audit_logs` (`action: "sale.voided"`, `beforeValue: { status: "completed", total, receiptNumber }`, `afterValue: { status: "voided", voidReason }`).
  3. Kembalikan ringkasan pembatalan beserta `restoredItemsCount` (`200 OK`).
- **Kompleksitas**: `O(k log k)` untuk pengurutan `k` item terpotong dan `O(k)` pemulihan stok terindeks.

---

### Algoritma 5: Mutasi Stok Manual Append-Only & Impor CSV Katalog + Riwayat Harga

Sumber: `src/services/stock.service.ts`, `src/services/catalog.service.ts`, `src/lib/csv/catalog-csv.ts`, `src/lib/validators/stock.ts`, `src/lib/validators/catalog.ts`.

![Flowchart Void, Stok & CSV](./diagrams/04-flowchart-void-stok-katalog.png)

#### 5A. Penyesuaian Stok Manual (`adjustStock` / `POST /api/stock/adjust`)
- **Input**: `outletId?`, `itemId`, `type` (`purchase_in | adjustment`), `quantityDelta` (teks angka desimal bertanda maks 3 desimal), `reason` (`3..255` karakter).
- **Aturan tipe**: `purchase_in` wajib `delta > 0`; `adjustment` wajib `delta !== 0`.
- **Langkah deterministik**:
  1. Verifikasi RBAC `stock:manage`, parsing `signedQuantityToMillis()`, dan `resolveOutlet()`.
  2. Di dalam `db.transaction()`:
     - Kunci item (`findCheckoutItemsForUpdate`): wajib ditemukan (`404`), `type === "barang"` dan `trackStock === true` (`400`), serta bulat bila `unitAllowDecimal === false` (`400`).
     - Kunci baris `stock_levels` (`getStockLevelForUpdate`). Bila belum ada baris, saldo awal dianggap `"0.000"`.
     - Hitung saldo baru dengan `computeStockAfterDelta()` (integer milli-unit tanpa floating-point). Bila `afterMillis < 0` -> `ROLLBACK` dan **`409 Conflict`**.
     - Jika baris belum ada: `INSERT stock_levels`. Jika delta positif: `incrementStock()`. Jika delta negatif: `decrementStockIfAvailable()` (`WHERE quantity >= ?`).
     - Tambahkan baris *append-only* `stock_ledger` (`referenceType: "manual"`, `referenceId: null`, `reason`) dan `audit_logs` (`action: "stock.adjusted"`).
- **Kompleksitas**: `O(1)` per penyesuaian item.

#### 5B. Impor CSV Katalog & Riwayat Harga (`importItemsFromCsv` & `updateItem`)
- **Batas**: `MAX_CSV_TEXT_LENGTH = 2_000_000` karakter, `MAX_IMPORT_ROWS = 5_000` baris, `IMPORT_BATCH_SIZE = 500` baris per batch SQL, `MAX_PREVIEW_ROWS = 100` baris pratinjau, harga bulat `0 .. 1_000_000_000`.
- **Langkah `importItemsFromCsv` (`POST /api/items/import`)**:
  1. `assertSameOriginRequest` + RBAC `owner | manager` (`items:manage`).
  2. `parseCsvRows()` menghapus UTF-8 BOM (`\uFEFF`), mengurai tanda kutip ganda RFC-4180 (`""`), mendukung CRLF/LF, dan menolak tanda kutip yang tidak tertutup atau karakter liar setelah kutip penutup. (Catatan keamanan: `sanitizeCsvCell()` menambahkan prefix `'` untuk sel yang diawali `= + - @ \t \r` atau spasi diikuti `= + - @` saat membangkitkan template ekspor CSV `buildCatalogCsvTemplate()`).
  3. Periksa header wajib (`nama`, `tipe`, `satuan`, `harga_jual`) dan batas `5.000` baris data non-kosong.
  4. Validasi seluruh baris menggunakan lookup terindeks `Map` & `Set` (`O(1)` per sel, bebas scan `O(N^2)`): kecocokan satuan (nama/simbol), harga bulat non-negatif, tipe `barang | jasa` (`jasa` memaksa `trackStock = false`), serta duplikasi SKU/Barcode antar baris CSV maupun terhadap DB eksisting.
  5. Bila `dryRun === true`: kembalikan `{ validCount, errorCount, preview (maks 100), errors }` dengan status `200` tanpa menulis ke DB.
  6. Bila `errorCount > 0` pada mode commit: lempar `CsvImportValidationError` (`400`).
  7. Di dalam `db.transaction()`:
     - **Re-check SKU/Barcode** terhadap DB terkini untuk mencegah duplikasi konkuren.
     - Auto-buat kategori baru yang belum ada dengan `sortOrder` melanjutkan nilai maksimum.
     - **Batch INSERT `items` + `price_history` awal** (`oldPrice = newPrice = harga`) per `500` baris.
     - Catat `audit_logs` (`action: "items_imported"`) dan `analytics_events` (`eventName: "item_created"`, `source: "import"`).
- **Perilaku `updateItem` (`PATCH /api/items/[id]`)**: mengunci baris `items FOR UPDATE`. Bila `nextPrice !== existing.price`, otomatis menyisipkan baris *append-only* ke `price_history` (`old_price`, `new_price`, `changed_by`) dan `audit_logs` (`item_price_changed`). Nilai `sale_items.price_snapshot` pada transaksi lama tidak pernah berubah.
- **Kompleksitas**: `O(R + C)` untuk validasi `R` baris CSV terhadap `C` kode eksisting berkat pra-indeks `Map`/`Set`, serta `O(ceil(R / 500))` round-trip batch SQL.

---

### Algoritma 6: Agregasi Laporan Sargable Lintas Zona Waktu & Redaksi Log Audit

Sumber: `src/services/report.service.ts`, `src/repositories/report.repository.ts`, `src/lib/datetime.ts`, `src/services/audit.service.ts`.

#### 6A. Laporan Bisnis Lintas Zona Waktu (WIB/WITA/WIT)
- **Batas rentang**: `MAX_BUSINESS_DATE_RANGE_DAYS = 366` hari kalender tervalidasi ketat (`parseStrictDateOnly`, menolak tanggal invalid seperti `2026-02-30`).
- **Konversi sargable setengah terbuka (`parseBusinessDateRangeToUtc`)**:
  - `Asia/Jakarta` -> `+07:00` (`420` menit)
  - `Asia/Makassar` -> `+08:00` (`480` menit)
  - `Asia/Jayapura` -> `+09:00` (`540` menit)
  - Contoh untuk tanggal bisnis `2026-12-11` WIB:
    - `startUtc = 2026-12-10T17:00:00.000Z`
    - `endExclusiveUtc = 2026-12-11T17:00:00.000Z`
  - Predikat SQL selalu menggunakan `sold_at >= startUtc AND sold_at < endExclusiveUtc` (tanpa fungsi `DATE(sold_at)`), sehingga indeks komposit `sales_tenant_outlet_sold_at_idx` dapat digunakan penuh.
- **Enam kueri agregasi paralel (`Promise.all`) patuh `ONLY_FULL_GROUP_BY`**:
  1. `getSalesSummaryAgg`: satu kueri kondisional `SUM(CASE WHEN status = 'completed' ...)` untuk omzet selesai, jumlah selesai, jumlah void, dan total void sekaligus (menghindari `COUNT` berulang). Halaman dashboard memakai `getTodaySalesSummary()` khusus agar tidak menjalankan 5 agregasi tambahan.
  2. `getSalesByPaymentMethodAgg`: `GROUP BY method_name_snapshot, method_type` dengan `COUNT(DISTINCT sale_id)`.
  3. `getDailyTrendAgg`: mengelompokkan di SQL memakai `DATE_FORMAT(TIMESTAMPADD(MINUTE, offsetMinutes, sold_at), '%Y-%m-%d')` (tidak bergantung pada tabel zona waktu internal MySQL), lalu di-*zero-fill* pada memori menggunakan `Map` untuk setiap tanggal pada rentang.
  4. `getSalesByItemAgg`: memakai snapshot `item_name_snapshot`, `unit_name_snapshot`, dan `price_snapshot` (maks `500` grup).
  5. `getSalesByCategoryAgg`: `LEFT JOIN items` dan `categories` dengan fallback `"Tanpa Kategori"` (maks `500` grup).
  6. `listShiftsReport`: mengambil maks `100` shift lalu melakukan **1 batch query tambahan** `IN (shiftIds)` untuk rincian pembayaran seluruh shift dan mengelompokkannya via `Map` (nol masalah N+1).
- **Kompleksitas**: `O(M + D)` untuk penggabungan hasil agregasi di aplikasi (`M` baris metode/shift, `D <= 366` hari), seluruh agregasi berat berjalan di MySQL menggunakan indeks rentang UTC.

#### 6B. Redaksi Rekursif & Akses Read-Only Log Audit (`audit.service.ts`)
- **Pola kunci sensitif (`SENSITIVE_AUDIT_KEY_PATTERN`)**: `/^(password|passwordhash|pin|pinhash|secret|token|authorization|apikey)$/i`.
- **Langkah `redactSensitiveAuditFields(value)`**:
  1. Melakukan traversal rekursif pada `beforeValue` dan `afterValue` sebelum `INSERT INTO audit_logs`.
  2. Melacak referensi objek dengan `WeakSet<object>` untuk mencegah rekursi tak hingga (mengembalikan `"[CIRCULAR]"` bila ditemukan siklus).
  3. Objek `Date` dipertahankan utuh; setiap properti yang namanya cocok pola sensitif diganti menjadi `"[REDACTED]"`.
- **Kontrol akses `listAuditLogs()`**:
  - Hanya izin `audit:view` (**khusus `owner`**; `manager` dan `cashier` menerima `403`).
  - Tidak ada endpoint `UPDATE` maupun `DELETE` untuk `audit_logs` demi keutuhan jejak forensik.
  - Paginasi dibatasi `page: 1..1000`, `limit: 1..100` (default `25`). Filter tanggal juga memakai `parseBusinessDateRangeToUtc()` sargable. Daftar opsi filter `SELECT DISTINCT action/entity_type` hanya diambil pada `page === 1`.
- **Kompleksitas**: `O(K)` terhadap jumlah node JSON pada payload audit (`WeakSet` mencegah kunjungan ulang dan stack overflow).

---

## 4. Mode 1 Toko, Entitlement Outlet & Anti Mass-Assignment

Mekanisme Mode 1 Toko (Opsi A) mempertahankan kesiapan arsitektur multi-tenant di lapisan database sambil mengunci kuota cabang di server dan menyederhanakan antarmuka pengguna untuk UMKM bertoko tunggal.

### 4.1 Skema Entitlement pada `tenants` (Migrasi `0005_tiny_toad.sql`)

Migrasi `drizzle/0005_tiny_toad.sql` menambahkan dua kolom `NOT NULL` pada tabel `tenants`:

- `plan` `enum('single', 'multi_outlet') DEFAULT 'single' NOT NULL`
- `max_outlets` `int DEFAULT 1 NOT NULL`

Skema Drizzle terkait berada di `src/db/schema.mysql.ts`, sedangkan tipe dan label UI terpusat di `src/lib/config/app-mode.ts` (`TENANT_PLANS`, `TENANT_PLAN_LABELS`, `isSingleTenantMode()`).

### 4.2 API `GET/POST /api/outlets` & Kunci Anti-Race (`FOR UPDATE`)

Sumber: `src/app/api/outlets/route.ts`, `src/services/outlet.service.ts`, `src/repositories/outlet.repository.ts`, `src/lib/validators/outlet.ts`.

- **`GET /api/outlets`** (`listOutletsWithEntitlement`):
  - Memerlukan `requireAuth()`.
  - Pemilik (`owner`) menerima daftar seluruh outlet aktif tenant (`listActiveOutletDetailsByTenant`); `manager` dan `cashier` hanya menerima outlet yang terhubung di `user_outlets` (`listUserOutlets`).
  - Mengembalikan `{ outlets, plan, maxOutlets, activeOutletCount, canCreateOutlet }` dengan `canCreateOutlet = (role === "owner" && plan === "multi_outlet" && activeOutletCount < maxOutlets)`.
- **`POST /api/outlets`** (`createOutlet`):
  - Dilindungi `assertSameOriginRequest(request)`, `requireRole(["owner"])`, dan `parseJsonBody(request, createOutletSchema)` (`name` 2..160 karakter, `address` opsional maks 500, `phone` opsional maks 32).
  - Di dalam `db.transaction()`:
    1. Mengunci baris tenant dengan `lockTenantEntitlementForUpdate(tx, ctx.tenantId)` (`SELECT id, plan, max_outlets FROM tenants WHERE id = ? LIMIT 1 FOR UPDATE`). Langkah ini menyerialisasi dua permintaan `POST /api/outlets` paralel agar kuota `max_outlets` tidak pernah terlampaui.
    2. Menghitung `countActiveOutletsByTenant(tx, ctx.tenantId)`.
    3. Jika `tenant.plan !== "multi_outlet"` atau `activeOutletCount >= tenant.maxOutlets`, membatalkan transaksi dengan HTTP **`403`** dan kode **`OUTLET_LIMIT_REACHED`**.
    4. Menyisipkan baris baru `outlets`, menautkan pemilik ke `user_outlets`, dan mencatat `audit_logs` (`action: "outlet.created"`, `entityType: "outlet"`).
    5. Mengembalikan HTTP `201 Created` beserta state entitlement terbaru.

### 4.3 `SINGLE_TENANT_MODE` & MySQL Advisory Lock (`GET_LOCK`)

Sumber: `src/lib/config/app-mode.ts`, `src/services/auth.service.ts`, `src/app/login/page.tsx`, `src/app/register/page.tsx`.

- `isSingleTenantMode()` bernilai `true` hanya bila `process.env.SINGLE_TENANT_MODE?.trim().toLowerCase() === "true"`.
- `isRegistrationOpen()` mengembalikan `true` pada mode multi-tenant, atau `!(await hasAnyTenant(db))` saat mode 1 toko aktif. Nilai ini dipakai oleh `/login` (menyembunyikan tautan "Daftar usaha baru") dan `/register` (menampilkan state "Pendaftaran Usaha Ditutup").
- Pada `registerOwnerAndTenant()`, jalur mode 1 toko menjalankan `runSingleTenantRegistrationTransaction()` yang:
  1. Mengambil satu koneksi khusus dari `pool.getConnection()` sehingga advisory lock dan transaksi berada pada sesi MySQL yang sama.
  2. Menjalankan `SELECT GET_LOCK('pos_single_tenant_register', 5)`. Jika timeout/gagal (`acquired !== 1`), mengembalikan HTTP **`409 REGISTRATION_BUSY`**.
  3. Di dalam transaksi `lockedDb.transaction()`, memeriksa ulang `hasAnyTenant(tx)`. Jika sudah ada tenant, melempar HTTP **`403 REGISTRATION_CLOSED`**.
  4. Menjalankan `insertInitialTenantData(tx, params)` hingga `COMMIT` (atau `ROLLBACK`) selesai **sebelum** melepaskan kunci dengan `SELECT RELEASE_LOCK('pos_single_tenant_register')` pada blok `finally`.
  5. Bila `RELEASE_LOCK` gagal, memanggil `connection.destroy()` (bukan `connection.release()`) agar koneksi yang masih memegang lock tidak kembali ke pool.

### 4.4 Anti Mass-Assignment pada `PATCH /api/tenant/settings`

Sumber: `src/lib/validators/auth.ts`, `src/services/tenant.service.ts`.

- `updateTenantSettingsSchema` secara eksplisit hanya menerima kolom profil usaha, struk, feature flag modul (`moduleStock`, `moduleShift`, `moduleCustomer`, `moduleTax`), dan `onboardingCompleted`. Field `plan` dan `maxOutlets` **tidak ada** pada skema validator maupun pada objek `nextValues` di `updateTenantSettings()`.
- Dengan pola allowlist eksplisit tersebut, payload seperti `{ "plan": "multi_outlet", "maxOutlets": 99 }` tidak dapat memodifikasi entitlement tenant lewat API pengaturan; perubahan paket hanya dapat dilakukan melalui mekanisme admin/migrasi database.
- Respons `GET /api/tenant/settings` dan `PATCH /api/tenant/settings` tetap menyertakan field read-only `plan`, `maxOutlets`, `activeOutletCount`, dan `isSingleStorePlan` untuk kebutuhan tampilan UI.

### 4.5 Penyederhanaan UI Mode 1 Toko (`outlets.length <= 1`)

Saat pengguna hanya memiliki satu outlet (`outlets.length <= 1`), antarmuka menyembunyikan kontrol cabang yang tidak relevan tanpa menghapus dukungan multi-cabang:

- **`/dashboard` (`src/app/dashboard/page.tsx`) & `onboarding-checklist.tsx`**: subjudul kartu shift memakai status operasional tunggal (`Kasir siap melayani` / `Buka kasir sebelum transaksi` / `Modul shift nonaktif`) alih-alih hitungan outlet; teks onboarding berfokus pada akun toko tunggal.
- **`/pos` (`pos-workspace.tsx`, `pos-shift-dialog.tsx`)**: nama outlet disembunyikan dari dialog buka/tutup kasir (`Ringkasan kas toko`) saat hanya ada 1 outlet.
- **`/dashboard/stock`, `/dashboard/transactions`, `/dashboard/reports`**: filter dropdown outlet, nama `"Outlet Utama"`, dan kolom tabel `Outlet` hanya dirender saat `outlets.length > 1`.
- **`/dashboard/users`**: pemilih akses outlet pada form tambah staf dan kolom `Outlet` pada tabel pengguna disembunyikan saat `outlets.length <= 1`; staf baru tetap otomatis ditautkan ke `outlets[0].id`.
- **`/dashboard/settings` (`tenant-settings-form.tsx`)**: menampilkan kartu read-only **Paket & Cabang** (badge paket, rasio kuota `activeOutletCount / maxOutlets`, serta tombol `Tambah Cabang` terkunci dengan pesan bantuan saat kuota penuh atau paket `single`).
- **`/login` & `/register`**: tautan pendaftaran disembunyikan dan halaman `/register` menampilkan status tertutup bila `isRegistrationOpen()` bernilai `false`.