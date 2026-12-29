/**
 * @file brand.ts
 * Konstanta identitas merek aplikasi yang dapat disesuaikan lewat env publik Next.js.
 *
 * Awalan `NEXT_PUBLIC_` diperlukan agar nilai env dapat dibaca baik di server component
 * maupun di browser (client component), dengan nilai cadangan default bila env kosong.
 */

/** Nama aplikasi yang ditampilkan di header, halaman auth, dan metadata browser. */
export const APP_NAME =
  process.env.NEXT_PUBLIC_APP_NAME?.trim() || "bagitaPOS";

/** Slogan singkat aplikasi yang mendampingi nama merek. */
export const APP_TAGLINE =
  process.env.NEXT_PUBLIC_APP_TAGLINE?.trim() ||
  "Sistem Kasir & Operasional UMKM";

/** Judul halaman default untuk tag `<title>` HTML. */
export const APP_PAGE_TITLE = `${APP_NAME} - ${APP_TAGLINE}`;
