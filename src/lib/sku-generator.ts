/**
 * Generator kode SKU (Stock Keeping Unit) otomatis berbasis nama kategori.
 *
 * Cara kerja pembuatan prefiks 3 huruf:
 * - Tanpa kategori / kosong: memakai prefiks bawaan "ITM".
 * - 3 kata atau lebih: ambil huruf pertama dari 3 kata pertama.
 * - 2 kata: inisial kata 1 + inisial kata 2 + konsonan pertama (atau huruf
 *   kedua) dari kata 2.
 * - 1 kata: huruf pertama + 2 konsonan berikutnya (jika cukup), atau 3 huruf
 *   pertama, atau di-padding huruf "X" bila kurang dari 3 huruf.
 *
 * Setelah prefiks terbentuk, nomor urut ditambahkan dengan padding nol,
 * misalnya "MKN-001", "MKN-002", dan seterusnya.
 */

/** Prefiks SKU bawaan saat item belum memiliki kategori. */
export const DEFAULT_SKU_PREFIX = "ITM";

const SKU_PREFIX_LENGTH = 3;
const DEFAULT_PAD_LENGTH = 3;
const PAD_CHAR = "X";

// Rentang Unicode untuk tanda diakritik/aksen hasil dekomposisi NFKD.
const COMBINING_MARKS_PATTERN = /[\u0300-\u036f]/g;
// Mengganti seluruh karakter selain huruf/angka menjadi spasi agar mudah di-split.
const NON_ALPHANUMERIC_PATTERN = /[^A-Za-z0-9]+/g;
const VOWEL_PATTERN = /[AEIOU]/;
// Karakter khusus regex yang wajib di-escape sebelum dipakai di new RegExp().
const REGEX_SPECIAL_CHARS_PATTERN = /[.*+?^${}()|[\]\\]/g;

/**
 * Membersihkan nama kategori menjadi daftar kata huruf besar ASCII alfanumerik.
 *
 * @param categoryName Nama kategori mentah dari database atau input pengguna.
 * @returns Array kata yang sudah dibersihkan; kosong bila input tidak berisi kata.
 */
function normalizeCategoryWords(categoryName?: string | null): string[] {
  if (!categoryName) {
    return [];
  }

  const normalized = categoryName
    .trim()
    // NFKD memisahkan huruf beraksen (mis. "e" + tanda aksen) supaya aksennya bisa dihapus.
    .normalize("NFKD")
    .replace(COMBINING_MARKS_PATTERN, "")
    .replace(NON_ALPHANUMERIC_PATTERN, " ")
    .toUpperCase()
    .trim();

  return normalized ? normalized.split(" ") : [];
}

/**
 * Membentuk prefiks 3 huruf dari kategori satu kata.
 *
 * @param word Satu kata kategori yang sudah huruf besar dan alfanumerik.
 * @returns Kode prefiks tepat 3 karakter.
 */
function deriveSingleWordPrefix(word: string): string {
  if (word.length <= SKU_PREFIX_LENGTH) {
    return word.padEnd(SKU_PREFIX_LENGTH, PAD_CHAR);
  }

  const consonants = Array.from(word.slice(1)).filter(
    (char) => !VOWEL_PATTERN.test(char),
  );
  const consonantCode = `${word[0]}${consonants.join("")}`;

  if (consonantCode.length >= SKU_PREFIX_LENGTH) {
    return consonantCode.slice(0, SKU_PREFIX_LENGTH);
  }

  return word.slice(0, SKU_PREFIX_LENGTH);
}

/**
 * Membentuk prefiks 3 huruf dari kategori dua kata.
 *
 * @param firstWord Kata pertama yang sudah dinormalisasi.
 * @param secondWord Kata kedua yang sudah dinormalisasi.
 * @returns Kode prefiks tepat 3 karakter.
 */
function deriveTwoWordPrefix(firstWord: string, secondWord: string): string {
  const firstInitial = firstWord[0]!;
  const secondInitial = secondWord[0]!;

  if (secondWord.length === 1) {
    return `${firstInitial}${secondInitial}${firstWord[1] ?? PAD_CHAR}`;
  }

  const secondConsonant = Array.from(secondWord.slice(1)).find(
    (char) => !VOWEL_PATTERN.test(char),
  );
  const thirdChar = secondConsonant ?? secondWord[1]!;

  return `${firstInitial}${secondInitial}${thirdChar}`;
}

/**
 * Menurunkan prefiks SKU 3 karakter dari nama kategori produk.
 *
 * @param categoryName Nama kategori opsional.
 * @returns Prefiks 3 huruf/angka huruf besar, atau DEFAULT_SKU_PREFIX bila kosong.
 */
export function deriveCategorySkuPrefix(
  categoryName?: string | null,
): string {
  const words = normalizeCategoryWords(categoryName);

  if (words.length === 0) {
    return DEFAULT_SKU_PREFIX;
  }

  if (words.length >= SKU_PREFIX_LENGTH) {
    return `${words[0]![0]}${words[1]![0]}${words[2]![0]}`;
  }

  if (words.length === 2) {
    return deriveTwoWordPrefix(words[0]!, words[1]!);
  }

  return deriveSingleWordPrefix(words[0]!);
}

/**
 * Menggabungkan prefiks dan nomor urut menjadi kode SKU ber-padding nol.
 *
 * @param prefix Prefiks SKU (mis. "MKN").
 * @param sequence Nomor urut item.
 * @param padLength Jumlah digit minimum nomor urut (bawaan 3).
 * @returns Kode SKU terformat, misalnya "MKN-007".
 */
export function formatSequentialSku(
  prefix: string,
  sequence: number,
  padLength = DEFAULT_PAD_LENGTH,
): string {
  return `${prefix}-${String(sequence).padStart(padLength, "0")}`;
}

/**
 * Mengekstrak angka urutan dari kode SKU bila cocok dengan prefiks yang diminta.
 *
 * @param sku Kode SKU yang akan dibaca (mis. "MKN-012").
 * @param prefix Prefiks target (mis. "MKN").
 * @returns Angka urutan >= 0 jika cocok, atau null bila format/prefiks berbeda.
 */
export function extractSkuSequence(
  sku: string | null | undefined,
  prefix: string,
): number | null {
  if (!sku || !prefix) {
    return null;
  }

  // "\\$&" menyisipkan backslash sebelum karakter khusus regex agar prefiks dicocokkan literal.
  const escapedPrefix = prefix.replace(REGEX_SPECIAL_CHARS_PATTERN, "\\$&");
  // Flag "i" membuat pencocokan prefiks tidak peka huruf besar/kecil.
  const pattern = new RegExp(`^${escapedPrefix}-(\\d+)$`, "i");
  const match = pattern.exec(sku.trim());

  if (!match) {
    return null;
  }

  const parsed = Number.parseInt(match[1]!, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * Mencari nomor urut SKU berikutnya dari kumpulan SKU yang sudah ada.
 *
 * @param skus Daftar SKU yang ada (mis. dari hasil query database).
 * @param prefix Prefiks kategori yang sedang dipakai.
 * @returns Nomor urut tertinggi + 1 (dimulai dari 1 bila belum ada yang cocok).
 */
export function getNextSkuSequenceFromList(
  skus: Iterable<string | null | undefined>,
  prefix: string,
): number {
  let maxSeq = 0;

  for (const sku of skus) {
    const seq = extractSkuSequence(sku, prefix);
    if (seq !== null && seq > maxSeq) {
      maxSeq = seq;
    }
  }

  return maxSeq + 1;
}
