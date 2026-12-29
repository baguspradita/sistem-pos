# Audit #009 Follow-Up: Perbaikan Notifikasi, Toast, dan Alert

- **Tanggal:** 2026-12-29
- **Referensi Audit:** `anti-slop/audit-009-2026-12-29.md`
- **Cakupan Disetujui:** Semua temuan (`#1` sampai `#8`)

## Status Penyelesaian Temuan

| No | Prioritas | Ringkasan Perbaikan | Status |
|---|---|---|---|
| 1 | HIGH | Posisi `<Toaster>` dipindah dari `top-center` ke `top-right` dengan `offset={{ top: 76, right: 20 }}` (desktop) dan `mobileOffset={{ top: 72, left: 16, right: 16 }}` (mobile) serta perbaikan `width: auto` pada `@media (max-width: 600px)` agar tidak menutupi topbar `64px` dan nol overflow di `375px` (`src/components/ui/sonner.tsx`, `src/app/globals.css`). | DONE |
| 2 | HIGH | Tombol tutup dipindah rapi ke sisi dalam kanan toast dengan target sentuh `44x44px` (`min-width/min-height: 44px`), tombol aksi/batal minimal `44px`, ikon tutup Lucide `XIcon` (`strokeWidth={1.75}`, `aria-hidden="true"`), serta lokalisasi `containerAriaLabel="Notifikasi"` dan `closeButtonAriaLabel="Tutup notifikasi"` (`src/components/ui/sonner.tsx`, `src/app/globals.css`). | DONE |
| 3 | HIGH | Ditambahkan `pointer-events: auto` pada `[data-sonner-toaster]` dan `[data-sonner-toast]:not([data-visible="false"])`, serta guard `onPointerDownOutside`/`onInteractOutside` pada `DialogContent` dan `SheetContent` agar tombol toast tetap interaktif saat modal/drawer terbuka tanpa menutup modal di belakangnya (`src/components/ui/sonner.tsx`, `src/components/ui/dialog.tsx`, `src/components/ui/sheet.tsx`, `src/app/globals.css`). | DONE |
| 4 | HIGH | `Alert` di `src/components/ui/alert.tsx` kini memilih `role="alert"` hanya untuk varian `destructive` dan `warning`, serta `role="status"` untuk `default`, `info`, dan `success` (tetap mendukung override prop `role`). | DONE |
| 5 | HIGH | Duplikasi live region `sr-only` keranjang POS dihapus di `src/components/pos/pos-cart-panel.tsx`, menyisakan satu sumber kanonik di `src/components/pos/pos-workspace.tsx`. | DONE |
| 6 | MEDIUM | Ditambahkan chip ikon semantik `28x28px` + border `1px` terukur per tipe (`success`, `error`, `warning`, `info`), `visibleToasts={4}`, `gap={10}`, `duration={3800}`, `swipeDirections={["right", "top"]}`, serta pengurangan gerak di `@media (prefers-reduced-motion: reduce)` (`src/components/ui/sonner.tsx`, `src/app/globals.css`). | DONE |
| 7 | MEDIUM | Dihapus duplikasi `toast.error` untuk error upload/hapus foto di `src/components/dashboard/catalog-item-dialog.tsx` (cukup tampil di inline alert dekat input foto) dan dihapus duplikasi banner `actionError` di `src/components/dashboard/payment-methods-management.tsx` (error toggle switch cukup via `toast.error`). | DONE |
| 8 | LOW | Pola feedback diseragamkan: simpan profil/logo Pengaturan (`src/components/dashboard/tenant-settings-form.tsx`) dan buat/ubah status Pengguna (`src/components/dashboard/users-management.tsx`) memakai `toast.success`; banner error HTML kustom di Pengaturan, Login (`src/components/auth/login-form.tsx`), dan Register (`src/components/auth/register-form.tsx`) diganti ke `<Alert variant="destructive">` standar. | DONE |

## Delivery Gate (PASS/FAIL)

- **R-02 (Copywriting, nol em dash):** PASS - Pemindaian UTF-8 `[char]0x2014` dan entitas HTML pada seluruh 12 file yang diubah menghasilkan `0` temuan.
- **R-03 (Mobile & target sentuh `>= 44px`):** PASS - Offset mobile `top: 72px, left: 16px, right: 16px` dengan `width: auto` mencegah overflow di `375px`; tombol close dan action/cancel toast memenuhi `44px`.
- **R-12 & R-19 (Elevasi & gerak terukur):** PASS - Bayangan `shadow-lg` khusus untuk lapisan melayang toast; nol animasi loop dekoratif (`animate-ping`/`animate-pulse`); seluruh transisi Sonner dinonaktifkan di `@media (prefers-reduced-motion: reduce)`.
- **R-25 (Kontras WCAG AA):** PASS - Dihitung langsung dari token `src/app/globals.css`: judul `17.70:1`, deskripsi `8.64:1`, tombol aksi `11.08:1`, ring fokus `11.08:1`, ikon semantik `5.72:1` s.d. `9.99:1`, border semantik `3.08:1` s.d. `3.51:1`.
- **R-26 & R-32 (Interaktivitas & keyboard):** PASS - Toast tetap dapat diklik (`pointer-events: auto`) saat `Dialog`/`Sheet` terbuka dan guard outside-interaction mencegah modal tertutup tidak sengaja; tombol memiliki `:focus-visible` ring `2px` kontras tinggi.
- **R-35 (Verifikasi build & test):** PASS - `npx tsc --noEmit` (exit 0), `npm run lint` (exit 0, 0 error/warning), `npm test` (17/17 file test, 202/202 test lulus), `npm run build` (exit 0, 25/25 halaman statis, 44 route terkompilasi). Verifikasi klik browser langsung belum dijalankan (diverifikasi melalui inspeksi kode, kompilasi CSS Tailwind v4, typecheck, lint, test, dan build).
- **R-39 (Semantik & affordance aksesibel):** PASS - `Alert` membedakan `role="alert"` vs `role="status"`, duplikasi `sr-only` live region POS dihapus, `containerAriaLabel`/`closeButtonAriaLabel` dilokalkan ke bahasa Indonesia, tombol toast memakai `cursor: pointer`, dan ikon memiliki `aria-hidden="true"`.
