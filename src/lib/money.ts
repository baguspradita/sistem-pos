/**
 * Uang selalu berupa integer Rupiah. Kuantitas disimpan sebagai decimal(12,3),
 * jadi semua perkalian dilakukan dengan bilangan bulat per seribu unit agar
 * tidak ada pembulatan floating point di jalur perhitungan.
 */

export const MAX_MONEY_AMOUNT = 1_000_000_000_000;
export const QUANTITY_SCALE = 1_000;
const MAX_QUANTITY_MILLIS = 999_999_999_999;

const QUANTITY_PATTERN = /^(0|[1-9]\d{0,8})(\.\d{1,3})?$/;
const SIGNED_QUANTITY_PATTERN = /^[+-]?\d+(\.\d{1,3})?$/;
const MAX_SAFE = Number.MAX_SAFE_INTEGER;

export interface SaleLineAmountInput {
  unitPrice: number;
  quantity: string | number;
}

export interface SaleTotals {
  subtotal: number;
  total: number;
}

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

function assertMoneyResult(value: number, label: string): number {
  assertMoney(value, label);
  return value;
}

/**
 * Mengubah kuantitas menjadi string desimal tiga angka di belakang koma
 * yang aman dikirim ke kolom decimal(12,3). Melempar RangeError bila format
 * atau nilainya tidak valid.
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
  const fraction = (match[2]?.slice(1) ?? "").padEnd(3, "0");
  return `${whole}.${fraction}`;
}

/** Kuantitas dalam satuan per seribu, misalnya "2.250" menjadi 2250. */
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
  const rounded = Math.floor((scaled + QUANTITY_SCALE / 2) / QUANTITY_SCALE);
  return assertMoneyResult(rounded, "Subtotal baris");
}

export function addMoney(...amounts: number[]): number {
  let total = 0;

  for (const amount of amounts) {
    assertMoney(amount, "Nominal");
    if (amount > MAX_MONEY_AMOUNT - total) {
      throw new RangeError("Total melebihi batas nominal yang didukung");
    }
    total += amount;
  }

  return total;
}

/** Boleh menghasilkan nilai negatif, dipakai untuk selisih kas shift. */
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

export function formatRupiah(amount: number): string {
  if (!Number.isSafeInteger(amount)) {
    throw new RangeError("Nominal harus berupa bilangan bulat Rupiah");
  }

  const negative = amount < 0;
  const formatted = rupiahFormatter.format(Math.abs(amount));
  return `${negative ? "-" : ""}Rp ${formatted}`;
}

/** True bila kuantitas tidak punya pecahan, misalnya "2.000". */
export function isWholeQuantity(value: string | number): boolean {
  return quantityToMillis(value) % QUANTITY_SCALE === 0;
}

function millisToQuantityDecimal(millis: number): string {
  const whole = Math.floor(millis / QUANTITY_SCALE);
  const fraction = millis % QUANTITY_SCALE;
  return `${whole}.${String(fraction).padStart(3, "0")}`;
}

/** Menambahkan dua kuantitas positif dan mengembalikan string decimal(12,3). */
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

/** Mengurangi kuantitas dan mengembalikan string decimal(12,3). */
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

/** Nilai negatif dari kuantitas, dipakai sebagai quantity_delta di ledger. */
export function negateQuantityDecimal(value: string | number): string {
  const decimal = toQuantityDecimal(value);
  return decimal === "0.000" ? decimal : `-${decimal}`;
}

/** Mengambil nilai positif dari quantity_delta (misalnya "-2.000" -> "2.000"). */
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

  if (millis === 0) {
    return 0;
  }

  return isNegative ? -millis : millis;
}

/** Menormalkan delta kuantitas bertanda menjadi string decimal(12,3). */
export function toSignedQuantityDecimal(value: string): string {
  const millis = signedQuantityToMillis(value);
  if (millis === 0) {
    return "0.000";
  }
  const absDecimal = millisToQuantityDecimal(Math.abs(millis));
  return millis < 0 ? `-${absDecimal}` : absDecimal;
}

/** True bila delta bertanda adalah bilangan bulat tanpa pecahan desimal. */
export function isSignedWholeQuantity(value: string): boolean {
  return signedQuantityToMillis(value) % QUANTITY_SCALE === 0;
}

/**
 * Menghitung stok setelah penyesuaian menggunakan integer per seribu unit.
 * Mengembalikan afterMillis agar layanan bisa memetakan hasil negatif ke ConflictError.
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
