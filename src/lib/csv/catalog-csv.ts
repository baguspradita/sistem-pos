import { ValidationError } from "@/lib/auth/errors";

const UTF8_BOM = "\uFEFF";
const FORMULA_INJECTION_LEADING_PATTERN = /^[=+\-@\t\r]/;
const FORMULA_INJECTION_WHITESPACE_PATTERN = /^\s*[=+\-@]/;
const CSV_NEEDS_QUOTING_PATTERN = /[",\r\n]/;

export const CATALOG_CSV_HEADERS = [
  "nama",
  "tipe",
  "satuan",
  "kategori",
  "sku",
  "barcode",
  "harga_jual",
  "lacak_stok",
  "favorit",
] as const;

const TEMPLATE_EXAMPLE_ROWS: ReadonlyArray<readonly string[]> = [
  [
    "Kopi Susu Gula Aren",
    "barang",
    "pcs",
    "Minuman",
    "KOP-001",
    "8991001000011",
    "18000",
    "ya",
    "ya",
  ],
  [
    "Jasa Bungkus Kado",
    "jasa",
    "pcs",
    "Layanan",
    "JAS-001",
    "",
    "5000",
    "tidak",
    "tidak",
  ],
];

export function parseCsvRows(csvText: string): string[][] {
  const normalizedText = csvText.startsWith(UTF8_BOM)
    ? csvText.slice(1)
    : csvText;

  if (normalizedText.length === 0) {
    return [];
  }

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;
  let atFieldStart = true;
  let justClosedQuote = false;

  const commitRow = () => {
    currentRow.push(currentField);
    rows.push(currentRow);
    currentRow = [];
    currentField = "";
    atFieldStart = true;
    justClosedQuote = false;
  };

  for (let index = 0; index < normalizedText.length; index++) {
    const ch = normalizedText[index];

    if (inQuotes) {
      if (ch === '"') {
        if (normalizedText[index + 1] === '"') {
          currentField += '"';
          index++;
        } else {
          inQuotes = false;
          justClosedQuote = true;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (justClosedQuote) {
      if (ch === ",") {
        currentRow.push(currentField);
        currentField = "";
        atFieldStart = true;
        justClosedQuote = false;
        continue;
      }
      if (ch === "\r") {
        if (normalizedText[index + 1] === "\n") {
          index++;
        }
        commitRow();
        continue;
      }
      if (ch === "\n") {
        commitRow();
        continue;
      }
      throw new ValidationError(
        "Format CSV tidak valid: karakter tidak terduga setelah tanda kutip penutup.",
      );
    }

    if (atFieldStart && ch === '"') {
      inQuotes = true;
      atFieldStart = false;
      continue;
    }

    if (ch === ",") {
      currentRow.push(currentField);
      currentField = "";
      atFieldStart = true;
      continue;
    }

    if (ch === "\r") {
      if (normalizedText[index + 1] === "\n") {
        index++;
      }
      commitRow();
      continue;
    }

    if (ch === "\n") {
      commitRow();
      continue;
    }

    if (ch === '"') {
      throw new ValidationError(
        "Format CSV tidak valid: tanda kutip ganda di dalam kolom yang tidak dikutip.",
      );
    }

    currentField += ch;
    atFieldStart = false;
  }

  if (inQuotes) {
    throw new ValidationError(
      "Format CSV tidak valid: tanda kutip ganda tidak ditutup.",
    );
  }

  if (!atFieldStart || currentRow.length > 0 || justClosedQuote) {
    commitRow();
  }

  return rows;
}

export function sanitizeCsvCell(value: string): string {
  const safeValue =
    FORMULA_INJECTION_LEADING_PATTERN.test(value) ||
    FORMULA_INJECTION_WHITESPACE_PATTERN.test(value)
      ? `'${value}`
      : value;

  if (CSV_NEEDS_QUOTING_PATTERN.test(safeValue)) {
    return `"${safeValue.replace(/"/g, '""')}"`;
  }

  return safeValue;
}

export function buildCatalogCsvTemplate(): string {
  const lines = [
    CATALOG_CSV_HEADERS.map(sanitizeCsvCell).join(","),
    ...TEMPLATE_EXAMPLE_ROWS.map((row) => row.map(sanitizeCsvCell).join(",")),
  ];

  return lines.join("\r\n");
}
