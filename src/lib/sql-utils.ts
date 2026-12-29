/**
 * Utilitas bantu untuk mengamankan pola pencarian SQL LIKE.
 *
 * Pada operator SQL LIKE, karakter "%" berarti "teks apa saja", "_" berarti
 * "satu karakter apa saja", dan "\" adalah karakter escape. Tanpa fungsi
 * ini, pengguna yang mencari teks "100%" atau "kopi_susu" bisa memicu hasil
 * pencarian yang terlalu luas.
 */

/**
 * Meng-escape karakter khusus pola SQL LIKE (\, %, dan _) agar diperlakukan
 * sebagai karakter teks biasa (literal).
 *
 * @param value Kata kunci pencarian mentah dari pengguna.
 * @returns String yang aman disisipkan ke pola SQL LIKE.
 */
export function escapeLikePattern(value: string): string {
  // Urutan penting: "\\" ikut di-escape agar tidak mengubah escape karakter berikutnya.
  return value.replace(/[\\%_]/g, (character) => `\\${character}`);
}
