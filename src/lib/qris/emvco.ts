/**
 * @file emvco.ts
 * Utilitas murni EMVCo QRIS untuk parsing TLV, validasi checksum CRC-16,
 * ekstraksi info merchant, dan pembuatan payload QRIS dinamis dengan nominal.
 *
 * Modul ini sengaja tidak mengimpor modul Node.js atau database agar aman
 * dijalankan baik di server (API route / service) maupun di komponen klien React.
 */

/** Batas panjang maksimum payload string QRIS EMVCo yang disimpan di database. */
export const MAX_QRIS_PAYLOAD_LENGTH = 1024;

// Parameter standar CRC-16/CCITT-FALSE sesuai spesifikasi EMVCo MPM.
const CRC16_POLY = 0x1021;
const CRC16_INIT = 0xffff;
const CRC16_MSB_MASK = 0x8000;
const CRC16_MASK = 0xffff;
const CRC16_BYTE_SHIFT = 8;
const CRC16_BITS_PER_BYTE = 8;
const CRC16_HEX_LENGTH = 4;

const EMVCO_HEADER_PREFIX = "000201";
const EMVCO_CRC_TAG_HEADER = "6304";
const TWO_DIGIT_PATTERN = /^[0-9]{2}$/;
const CRC_TAIL_PATTERN = /6304([0-9A-Fa-f]{4})$/;
const POSITIVE_AMOUNT_PATTERN = /^[0-9]+(\.[0-9]+)?$/;
const MAX_TLV_VALUE_LENGTH = 99;

/** Pasangan tag-value hasil pembacaan struktur TLV EMVCo (Tag-Length-Value). */
export interface EmvcoTlvTag {
  tag: string;
  value: string;
}

/** Informasi ringkas merchant dan metadata yang diekstrak dari payload QRIS valid. */
export interface QrisMerchantInfo {
  merchantName: string | null;
  merchantCity: string | null;
  currencyCode: string | null;
  countryCode: string | null;
  initiationMethod: "static" | "dynamic" | null;
  originalAmount: number | null;
}

/** Hasil validasi payload QRIS EMVCo beserta pesan error Bahasa Indonesia bila gagal. */
export interface QrisValidationResult {
  valid: boolean;
  error?: string;
  info?: QrisMerchantInfo;
}

/**
 * Menghitung checksum CRC-16/CCITT-FALSE (poly 0x1021, init 0xffff, tanpa refleksi,
 * xorout 0x0000) dan mengembalikannya sebagai 4 karakter heksadesimal huruf besar.
 *
 * @param input String payload sampai dengan awalan tag checksum "6304".
 * @returns Checksum 4 karakter hex huruf besar (misalnya "A1B2").
 */
export function computeCrc16CcittFalse(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let crc = CRC16_INIT;

  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i] << CRC16_BYTE_SHIFT;

    for (let bit = 0; bit < CRC16_BITS_PER_BYTE; bit++) {
      if ((crc & CRC16_MSB_MASK) !== 0) {
        crc = ((crc << 1) ^ CRC16_POLY) & CRC16_MASK;
      } else {
        crc = (crc << 1) & CRC16_MASK;
      }
    }
  }

  return crc.toString(16).toUpperCase().padStart(CRC16_HEX_LENGTH, "0");
}

/**
 * Mengurai string EMVCo TLV secara ketat menjadi daftar pasangan `{ tag, value }`.
 * Setiap segmen terdiri dari 2 digit tag, 2 digit panjang nilai, dan isi nilai
 * dengan panjang tepat sesuai angka tersebut.
 *
 * @param payload String payload EMVCo TLV yang akan diurai.
 * @returns Daftar objek tag dan nilainya sesuai urutan kemunculan asli.
 * @throws {Error} Jika terdapat tag/panjang bukan 2 digit angka, isi terpotong, atau karakter sisa.
 */
export function parseEmvcoTlv(payload: string): Array<{ tag: string; value: string }> {
  const tags: Array<{ tag: string; value: string }> = [];
  let offset = 0;

  while (offset < payload.length) {
    if (offset + 4 > payload.length) {
      throw new Error("Format TLV QRIS terpotong atau memiliki karakter sisa.");
    }

    const tag = payload.slice(offset, offset + 2);
    const lengthStr = payload.slice(offset + 2, offset + 4);

    if (!TWO_DIGIT_PATTERN.test(tag)) {
      throw new Error(`Tag TLV QRIS tidak valid: "${tag}".`);
    }

    if (!TWO_DIGIT_PATTERN.test(lengthStr)) {
      throw new Error(`Panjang nilai untuk tag "${tag}" tidak valid: "${lengthStr}".`);
    }

    const length = Number(lengthStr);
    const valueStart = offset + 4;
    const valueEnd = valueStart + length;

    if (valueEnd > payload.length) {
      throw new Error(`Nilai untuk tag "${tag}" terpotong dari panjang yang tertulis.`);
    }

    tags.push({
      tag,
      value: payload.slice(valueStart, valueEnd),
    });
    offset = valueEnd;
  }

  return tags;
}

/**
 * Membentuk satu segmen TLV EMVCo (`<tag><2-digit length><value>`).
 *
 * @param tag ID tag 2 digit angka (misalnya "54").
 * @param value Isi nilai tag dengan panjang maksimal 99 karakter.
 * @returns Segmen TLV yang siap digabung ke string payload QRIS.
 * @throws {Error} Jika tag bukan 2 digit angka atau panjang nilai melebihi batas TLV.
 */
function formatTlvTag(tag: string, value: string): string {
  if (!TWO_DIGIT_PATTERN.test(tag)) {
    throw new Error(`Tag TLV tidak valid: "${tag}".`);
  }

  if (value.length > MAX_TLV_VALUE_LENGTH) {
    throw new Error(
      `Nilai untuk tag "${tag}" melebihi batas ${MAX_TLV_VALUE_LENGTH} karakter.`,
    );
  }

  return `${tag}${String(value.length).padStart(2, "0")}${value}`;
}

/**
 * Mengubah nilai string tag "54" (nominal transaksi) menjadi angka positif.
 * Mengembalikan `null` bila tag kosong atau bukan angka yang valid.
 *
 * @param rawAmount Nilai mentah dari tag "54".
 * @returns Nominal positif bila valid, selain itu `null`.
 */
function parseOriginalAmount(rawAmount: string | undefined): number | null {
  if (!rawAmount || !POSITIVE_AMOUNT_PATTERN.test(rawAmount)) {
    return null;
  }

  const parsed = Number(rawAmount);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }

  return parsed;
}

/**
 * Memvalidasi string payload QRIS EMVCo Indonesia secara menyeluruh:
 * panjang, header "000201", akhiran checksum CRC-16 ("6304XXXX"), struktur TLV,
 * kecocokan CRC-16, versi format ("01"), kode negara ("ID"), dan mata uang ("360").
 *
 * @param rawPayload String hasil scan QR atau input pengguna.
 * @returns Hasil validasi beserta ringkasan info merchant bila valid.
 */
export function validateQrisPayload(rawPayload: string): QrisValidationResult {
  if (typeof rawPayload !== "string") {
    return { valid: false, error: "Payload QRIS harus berupa teks." };
  }

  // Hanya pangkas spasi di tepi; spasi di dalam nama/kota merchant harus dipertahankan.
  const payload = rawPayload.trim();

  if (payload.length === 0) {
    return { valid: false, error: "Payload QRIS tidak boleh kosong." };
  }

  if (payload.length > MAX_QRIS_PAYLOAD_LENGTH) {
    return {
      valid: false,
      error: `Panjang payload QRIS melebihi batas ${MAX_QRIS_PAYLOAD_LENGTH} karakter.`,
    };
  }

  if (!payload.startsWith(EMVCO_HEADER_PREFIX)) {
    return {
      valid: false,
      error: "Format QRIS tidak valid: harus diawali header EMVCo '000201'.",
    };
  }

  if (!CRC_TAIL_PATTERN.test(payload)) {
    return {
      valid: false,
      error: "Format QRIS tidak valid: akhiran checksum harus berupa '6304' diikuti 4 karakter hex.",
    };
  }

  let tags: Array<{ tag: string; value: string }>;
  try {
    tags = parseEmvcoTlv(payload);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Struktur TLV QRIS tidak valid.";
    return { valid: false, error: message };
  }

  const lastTag = tags[tags.length - 1];
  if (!lastTag || lastTag.tag !== "63" || lastTag.value.length !== CRC16_HEX_LENGTH) {
    return {
      valid: false,
      error: "Tag checksum CRC-16 (63) harus berada di posisi terakhir dengan panjang 4 karakter.",
    };
  }

  const bodyWithoutCrc = payload.slice(0, -CRC16_HEX_LENGTH);
  const expectedCrc = computeCrc16CcittFalse(bodyWithoutCrc);
  if (expectedCrc !== lastTag.value.toUpperCase()) {
    return {
      valid: false,
      error: "Checksum CRC-16 QRIS tidak cocok. Pastikan kode QR tidak rusak atau terpotong.",
    };
  }

  const tagMap = new Map<string, string>();
  for (const entry of tags) {
    if (!tagMap.has(entry.tag)) {
      tagMap.set(entry.tag, entry.value);
    }
  }

  if (tagMap.get("00") !== "01") {
    return {
      valid: false,
      error: "Versi format payload QRIS (tag 00) tidak didukung. Harus bernilai '01'.",
    };
  }

  const countryCode = tagMap.get("58") ?? null;
  if (countryCode !== "ID") {
    return {
      valid: false,
      error: "Kode negara QRIS (tag 58) bukan Indonesia ('ID').",
    };
  }

  const currencyCode = tagMap.get("53") ?? null;
  if (currencyCode !== "360") {
    return {
      valid: false,
      error: "Kode mata uang QRIS (tag 53) bukan Rupiah ('360').",
    };
  }

  const rawMerchantName = tagMap.get("59");
  const rawMerchantCity = tagMap.get("60");
  const rawInitiationMethod = tagMap.get("01");
  let initiationMethod: "static" | "dynamic" | null = null;
  if (rawInitiationMethod === "11") {
    initiationMethod = "static";
  } else if (rawInitiationMethod === "12") {
    initiationMethod = "dynamic";
  }

  return {
    valid: true,
    info: {
      merchantName:
        rawMerchantName !== undefined && rawMerchantName.length > 0
          ? rawMerchantName
          : null,
      merchantCity:
        rawMerchantCity !== undefined && rawMerchantCity.length > 0
          ? rawMerchantCity
          : null,
      currencyCode,
      countryCode,
      initiationMethod,
      originalAmount: parseOriginalAmount(tagMap.get("54")),
    },
  };
}

/**
 * Pembungkus aman untuk mengambil metadata merchant dari payload QRIS.
 * Tidak pernah melempar error; mengembalikan `null` jika kosong atau tidak valid.
 *
 * @param rawPayload String payload QRIS dari database atau input opsional.
 * @returns Objek `QrisMerchantInfo` jika valid, selain itu `null`.
 */
export function extractQrisMerchantInfo(
  rawPayload: string | null | undefined,
): QrisMerchantInfo | null {
  if (typeof rawPayload !== "string") {
    return null;
  }

  const result = validateQrisPayload(rawPayload);
  return result.valid && result.info ? result.info : null;
}

/**
 * Mengubah payload QRIS statis (atau dinamis lama) menjadi payload QRIS dinamis
 * dengan nominal transaksi Rupiah tetap dan checksum CRC-16 yang dihitung ulang.
 *
 * @param staticPayload String payload QRIS valid milik merchant.
 * @param amountRupiah Nominal transaksi bilangan bulat positif dalam Rupiah.
 * @returns String payload QRIS dinamis siap diubah menjadi gambar QR.
 * @throws {Error} Jika payload asal tidak valid, nominal bukan integer positif, atau hasil melebihi batas panjang.
 */
export function buildDynamicQrisPayload(
  staticPayload: string,
  amountRupiah: number,
): string {
  const validation = validateQrisPayload(staticPayload);
  if (!validation.valid) {
    throw new Error(validation.error ?? "Payload QRIS statis tidak valid.");
  }

  if (!Number.isSafeInteger(amountRupiah) || amountRupiah <= 0) {
    throw new Error(
      "Nominal QRIS dinamis harus berupa bilangan bulat positif dalam Rupiah.",
    );
  }

  const tags = parseEmvcoTlv(staticPayload.trim());
  const amountTag = formatTlvTag("54", String(amountRupiah));
  const rebuiltParts: string[] = [
    formatTlvTag("00", "01"),
    formatTlvTag("01", "12"),
  ];
  let amountInserted = false;

  for (const entry of tags) {
    // Tag "00" dan "01" ditulis di awal, sedangkan "54" dan "63" dibuat ulang dari data baru.
    if (
      entry.tag === "00" ||
      entry.tag === "01" ||
      entry.tag === "54" ||
      entry.tag === "63"
    ) {
      continue;
    }

    // Jika tag "53" kebetulan tidak ada, sisipkan nominal tepat sebelum tag "58".
    if (!amountInserted && entry.tag === "58") {
      rebuiltParts.push(amountTag);
      amountInserted = true;
    }

    rebuiltParts.push(formatTlvTag(entry.tag, entry.value));

    if (!amountInserted && entry.tag === "53") {
      rebuiltParts.push(amountTag);
      amountInserted = true;
    }
  }

  if (!amountInserted) {
    rebuiltParts.push(amountTag);
  }

  const body = `${rebuiltParts.join("")}${EMVCO_CRC_TAG_HEADER}`;
  const crc = computeCrc16CcittFalse(body);
  const dynamicPayload = `${body}${crc}`;

  if (dynamicPayload.length > MAX_QRIS_PAYLOAD_LENGTH) {
    throw new Error(
      `Payload QRIS dinamis melebihi batas ${MAX_QRIS_PAYLOAD_LENGTH} karakter.`,
    );
  }

  return dynamicPayload;
}