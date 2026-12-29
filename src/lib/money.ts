/**
 * Utilitas aritmetika uang Rupiah dan kuantitas desimal untuk POS UMKM.
 *
 * Mengapa modul ini memakai bilangan bulat (integer):
 * Di JavaScript, perhitungan floating point rentan meleset (contoh:
 * 0.1 + 0.2 === 0.30000000000000004). Karena itu diterapkan dua aturan:
 * 1. Uang selalu berupa integer Rupiah tanpa pecahan sen.
 * 2. Kuantitas disimpan di database sebagai decimal(12,3), lalu dihitung
 *    dalam skala "millis" (dikali 1.000), sehingga 2,250 kg dihitung
 *    sebagai integer 2250 tanpa pembulatan floating point.
 */

/** Batas atas nominal uang Rupiah yang didukung (Rp 1 triliun). */
export const MAX_MONEY_AMOUNT = 1_000_000_000_000;
/** Faktor skala kuantitas: 1 unit = 1.000 millis (presisi 3 angka desimal). */
export const QUANTITY_SCALE = 1_000;
// Batas kolom decimal(12,3): maksimum 999.999.999,999 atau 999.999.999.999 millis.
const MAX_QUANTITY_MILLIS = 999_999_999_999;

// Angka 0 atau 1-9 digit tanpa nol di depan (maks. 9 digit bulat) + opsional 1-3 angka desimal.
const QUANTITY_PATTERN = /^(0|[1-9]\d{0,8})(\.\d{1,3})?$/;
// Sama untuk mutasi stok, tetapi mengizinkan tanda +/- opsional di depan.
const SIGNED_QUANTITY_PATTERN = /^[+-]?\d+(\.\d{1,3})?$/;
const MAX_SAFE = Number.MAX_SAFE_INTEGER;

/** Masukan satu baris item penjualan untuk perhitungan subtotal. */
export interface SaleLineAmountInput {
  unitPrice: number;
  quantity: string | number;
}

/** Ringkasan subtotal dan total akhir transaksi penjualan dalam Rupiah. */
export interface SaleTotals {
  subtotal: number;
  total: number;
}

/**
 * Memastikan nilai uang berupa bilangan bulat aman, tidak negatif, dan tidak
 * melebihi batas nominal MAX_MONEY_AMOUNT.
 *
 * @param value Nilai Rupiah yang akan diperiksa.
 * @param label Nama kolom untuk pesan error.
 */
function assertMoney(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} harus berupa bilangan bulat Rupiah`);
  }
  if (value < 0) {
    throw new RangeError(`${label} tidak boleh negatif`);
  }
  if (value > MAX_MONEY_AMOUNT) {
    throw new RangeError(`${label} melebihi batas nominal yang didukung`);
  }
}

/**
 * Memvalidasi hasil perhitungan uang lalu mengembalikan nilainya kembali.
 *
 * @param value Hasil perhitungan nominal Rupiah.
 * @param label Nama kolom untuk pesan error.
 * @returns Nilai Rupiah yang sudah tervalidasi.
 */
function assertMoneyResult(value: number, label: string): number {
  assertMoney(value, label);
  return value;
}

/**
 * Mengubah kuantitas menjadi string desimal tiga angka di belakang koma
 * yang aman dikirim ke kolom decimal(12,3). Melempar RangeError bila format
 * atau nilainya tidak valid.
 *
 * @param value Kuantitas non-negatif berupa string atau angka (mis. "2.5" atau 3).
 * @returns String desimal ternormalisasi dengan tepat 3 angka di belakang koma (mis. "2.500").
 */
export function toQuantityDecimal(value: string | number): string {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new RangeError("Kuantitas harus berupa angka yang valid");
  }

  const raw = typeof value === "number" ? String(value) : value.trim();
  const match = QUANTITY_PATTERN.exec(raw);

  if (!match) {
    throw new RangeError(
      "Kuantitas harus angka positif dengan maksimal 3 angka desimal",
    );
  }

  const whole = match[1];
  // Buang karakter titik di awal grup desimal, lalu lengkapi nol di kanan hingga 3 digit.
  const fraction = (match[2]?.slice(1) ?? "").padEnd(3, "0");
  return `${whole}.${fraction}`;
}

/**
 * Kuantitas dalam satuan per seribu, misalnya "2.250" menjadi 2250.
 *
 * @param value Kuantitas non-negatif berupa string atau angka.
 * @returns Integer kuantitas pada skala QUANTITY_SCALE (1.000).
 */
export function quantityToMillis(value: string | number): number {
  const decimal = toQuantityDecimal(value);
  const [whole, fraction] = decimal.split(".");
  const millis = Number(whole) * QUANTITY_SCALE + Number(fraction);

  if (!Number.isSafeInteger(millis)) {
    throw new RangeError("Kuantitas melebihi batas yang didukung");
  }

  return millis;
}

/**
 * Harga satuan dikali kuantitas, dibulatkan setengah ke atas pada pecahan
 * Rupiah terkecil. Contoh: Rp 1.333 x 0,25 = Rp 333,25 menjadi Rp 333.
 *
 * @param unitPrice Harga satuan dalam bilangan bulat Rupiah.
 * @param quantity Kuantitas positif (> 0) maksimal 3 angka desimal.
 * @returns Subtotal baris dalam bilangan bulat Rupiah.
 */
export function multiplyMoney(
  unitPrice: number,
  quantity: string | number,
): number {
  assertMoney(unitPrice, "Harga satuan");

  const millis = quantityToMillis(quantity);
  if (millis === 0) {
    throw new RangeError("Kuantitas harus lebih dari nol");
  }

  // Jaga agar perkalian tetap di bawah batas integer aman sebelum dibulatkan.
  if (unitPrice > 0 && millis > Math.floor(MAX_SAFE / unitPrice)) {
    throw new RangeError("Subtotal baris melebihi batas angka aman");
  }

  const scaled = unitPrice * millis;
  // Pembulatan half-up murni memakai integer: sisa >= 500 (0,5) dibulatkan ke atas.
  const rounded = Math.floor((scaled + QUANTITY_SCALE / 2) / QUANTITY_SCALE);
  return assertMoneyResult(rounded, "Subtotal baris");
}

/**
 * Menjumlahkan satu atau lebih nominal Rupiah dengan pengecekan batas aman
 * sebelum setiap penjumlahan agar tidak terjadi overflow integer.
 *
 * @param amounts Daftar nominal Rupiah non-negatif.
 * @returns Total penjumlahan dalam bilangan bulat Rupiah.
 */
export function addMoney(...amounts: number[]): number {
  let total = 0;

  for (const amount of amounts) {
    assertMoney(amount, "Nominal");
    // Cek dengan pengurangan supaya ekspresi tidak overflow sebelum dibandingkan.
    if (amount > MAX_MONEY_AMOUNT - total) {
      throw new RangeError("Total melebihi batas nominal yang didukung");
    }
    total += amount;
  }

  return total;
}

/**
 * Mengurangi dua nominal Rupiah. Boleh menghasilkan nilai negatif, dipakai
 * misalnya untuk selisih kas shift (kurang/lebih).
 *
 * @param minuend Nilai awal (yang dikurangi) dalam Rupiah.
 * @param subtrahend Nilai pengurang dalam Rupiah.
 * @returns Selisih (minuend - subtrahend) dalam bilangan bulat Rupiah.
 */
export function subtractMoney(minuend: number, subtrahend: number): number {
  assertMoney(minuend, "Nominal");
  assertMoney(subtrahend, "Nominal");

  const difference = minuend - subtrahend;
  if (!Number.isSafeInteger(difference)) {
    throw new RangeError("Selisih melebihi batas angka aman");
  }

  return difference;
}

/**
 * Subtotal dan total transaksi. Diskon dan pajak belum ada di skema, jadi
 * total selalu sama dengan subtotal. Semua penambahan diskon atau pajak nanti
 * cukup diubah di fungsi ini.
 *
 * @param lines Daftar baris item berisi harga satuan dan kuantitas.
 * @returns Objek berisi subtotal dan total transaksi dalam Rupiah.
 */
export function calculateSaleTotals(lines: SaleLineAmountInput[]): SaleTotals {
  const subtotal = addMoney(
    ...lines.map((line) => multiplyMoney(line.unitPrice, line.quantity)),
  );

  return { subtotal, total: subtotal };
}

const rupiahFormatter = new Intl.NumberFormat("id-ID", {
  maximumFractionDigits: 0,
});

/**
 * Memformat bilangan bulat Rupiah menjadi teks tampilan Indonesia,
 * misalnya 15000 menjadi "Rp 15.000" atau -5000 menjadi "-Rp 5.000".
 *
 * @param amount Nominal bilangan bulat Rupiah (boleh negatif untuk selisih).
 * @returns String Rupiah terformat.
 */
export function formatRupiah(amount: number): string {
  if (!Number.isSafeInteger(amount)) {
    throw new RangeError("Nominal harus berupa bilangan bulat Rupiah");
  }

  const negative = amount < 0;
  const formatted = rupiahFormatter.format(Math.abs(amount));
  return `${negative ? "-" : ""}Rp ${formatted}`;
}

/**
 * True bila kuantitas tidak punya pecahan, misalnya "2.000".
 *
 * @param value Kuantitas non-negatif berupa string atau angka.
 * @returns True jika habis dibagi QUANTITY_SCALE (angka bulat).
 */
export function isWholeQuantity(value: string | number): boolean {
  return quantityToMillis(value) % QUANTITY_SCALE === 0;
}

/**
 * Mengembalikan integer skala millis menjadi string desimal tepat 3 angka
 * di belakang koma (mis. 2050 menjadi "2.050").
 *
 * @param millis Kuantitas integer non-negatif dalam satuan per seribu.
 * @returns String desimal berformat decimal(12,3).
 */
function millisToQuantityDecimal(millis: number): string {
  const whole = Math.floor(millis / QUANTITY_SCALE);
  const fraction = millis % QUANTITY_SCALE;
  return `${whole}.${String(fraction).padStart(3, "0")}`;
}

/**
 * Menambahkan dua kuantitas positif dan mengembalikan string decimal(12,3).
 *
 * @param leftValue Kuantitas pertama.
 * @param rightValue Kuantitas kedua.
 * @returns Hasil penjumlahan dalam format string 3 desimal.
 */
export function addQuantityDecimal(
  leftValue: string | number,
  rightValue: string | number,
): string {
  const left = quantityToMillis(leftValue);
  const right = quantityToMillis(rightValue);
  const sum = left + right;

  if (!Number.isSafeInteger(sum) || sum > MAX_QUANTITY_MILLIS) {
    throw new RangeError("Kuantitas melebihi batas yang didukung");
  }

  return millisToQuantityDecimal(sum);
}

/**
 * Mengurangi kuantitas dan mengembalikan string decimal(12,3).
 *
 * @param minuend Kuantitas awal.
 * @param subtrahend Kuantitas pengurang (tidak boleh melebihi minuend).
 * @returns Selisih non-negatif dalam format string 3 desimal.
 */
export function subtractQuantityDecimal(
  minuend: string | number,
  subtrahend: string | number,
): string {
  const left = quantityToMillis(minuend);
  const right = quantityToMillis(subtrahend);

  if (right > left) {
    throw new RangeError("Kuantitas tidak boleh negatif");
  }

  return millisToQuantityDecimal(left - right);
}

/**
 * Nilai negatif dari kuantitas, dipakai sebagai quantity_delta di ledger.
 *
 * @param value Kuantitas non-negatif berupa string atau angka.
 * @returns String negatif 3 desimal, kecuali nol tetap "0.000".
 */
export function negateQuantityDecimal(value: string | number): string {
  const decimal = toQuantityDecimal(value);
  // Hindari menghasilkan "-0.000" yang membingungkan di riwayat stok.
  return decimal === "0.000" ? decimal : `-${decimal}`;
}

/**
 * Mengambil nilai positif dari quantity_delta (misalnya "-2.000" -> "2.000").
 *
 * @param value Kuantitas bertanda atau tidak bertanda.
 * @returns Nilai mutlak kuantitas dalam format string 3 desimal.
 */
export function absQuantityDecimal(value: string | number): string {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new RangeError("Kuantitas harus berupa angka yang valid");
  }

  const raw = typeof value === "number" ? String(value) : value.trim();
  const unsigned =
    raw.startsWith("-") || raw.startsWith("+") ? raw.slice(1) : raw;
  return toQuantityDecimal(unsigned);
}

/**
 * Mengubah delta kuantitas bertanda (+ / -) menjadi bilangan bulat per seribu unit
 * tanpa aritmetika floating point.
 *
 * @param value String desimal bertanda opsional (mis. "+5", "-1.25", "0").
 * @returns Integer millis bertanda (nilai nol dinormalkan ke 0 positif).
 */
export function signedQuantityToMillis(value: string): number {
  const raw = value.trim();
  if (!SIGNED_QUANTITY_PATTERN.test(raw)) {
    throw new RangeError(
      "Jumlah mutasi harus angka desimal valid dengan maksimal 3 angka di belakang koma",
    );
  }

  const isNegative = raw.startsWith("-");
  const unsigned =
    isNegative || raw.startsWith("+") ? raw.slice(1) : raw;
  const millis = quantityToMillis(unsigned);

  // Hindari nilai -0 di JavaScript saat inputnya "-0" atau "-0.000".
  if (millis === 0) {
    return 0;
  }

  return isNegative ? -millis : millis;
}

/**
 * Menormalkan delta kuantitas bertanda menjadi string decimal(12,3).
 *
 * @param value String angka desimal bertanda (+ / - opsional).
 * @returns String desimal bertanda 3 angka di belakang koma (mis. "-1.500", "2.000", "0.000").
 */
export function toSignedQuantityDecimal(value: string): string {
  const millis = signedQuantityToMillis(value);
  if (millis === 0) {
    return "0.000";
  }
  const absDecimal = millisToQuantityDecimal(Math.abs(millis));
  return millis < 0 ? `-${absDecimal}` : absDecimal;
}

/**
 * True bila delta bertanda adalah bilangan bulat tanpa pecahan desimal.
 *
 * @param value String angka desimal bertanda.
 * @returns True jika nilai millis habis dibagi QUANTITY_SCALE.
 */
export function isSignedWholeQuantity(value: string): boolean {
  return signedQuantityToMillis(value) % QUANTITY_SCALE === 0;
}

/**
 * Menghitung stok setelah penyesuaian menggunakan integer per seribu unit.
 * Mengembalikan afterMillis agar layanan bisa memetakan hasil negatif ke ConflictError.
 *
 * @param currentQuantity Stok saat ini (non-negatif).
 * @param deltaQuantity Perubahan stok bertanda (+ masuk, - keluar/koreksi).
 * @returns Rincian kuantitas dalam skala millis, delta ternormalisasi, serta quantityAfter (null bila negatif).
 */
export function computeStockAfterDelta(
  currentQuantity: string | number,
  deltaQuantity: string,
): {
  currentMillis: number;
  deltaMillis: number;
  afterMillis: number;
  deltaDecimal: string;
  quantityAfter: string | null;
} {
  const currentMillis = quantityToMillis(currentQuantity);
  const deltaMillis = signedQuantityToMillis(deltaQuantity);
  const deltaDecimal = toSignedQuantityDecimal(deltaQuantity);
  const afterMillis = currentMillis + deltaMillis;

  if (!Number.isSafeInteger(afterMillis) || afterMillis > MAX_QUANTITY_MILLIS) {
    throw new RangeError("Kuantitas stok melebihi batas yang didukung");
  }

  return {
    currentMillis,
    deltaMillis,
    afterMillis,
    deltaDecimal,
    quantityAfter: afterMillis >= 0 ? millisToQuantityDecimal(afterMillis) : null,
  };
}
