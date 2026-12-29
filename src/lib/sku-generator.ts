export const DEFAULT_SKU_PREFIX = "ITM";

const SKU_PREFIX_LENGTH = 3;
const DEFAULT_PAD_LENGTH = 3;
const PAD_CHAR = "X";

const COMBINING_MARKS_PATTERN = /[\u0300-\u036f]/g;
const NON_ALPHANUMERIC_PATTERN = /[^A-Za-z0-9]+/g;
const VOWEL_PATTERN = /[AEIOU]/;
const REGEX_SPECIAL_CHARS_PATTERN = /[.*+?^${}()|[\]\\]/g;

function normalizeCategoryWords(categoryName?: string | null): string[] {
  if (!categoryName) {
    return [];
  }

  const normalized = categoryName
    .trim()
    .normalize("NFKD")
    .replace(COMBINING_MARKS_PATTERN, "")
    .replace(NON_ALPHANUMERIC_PATTERN, " ")
    .toUpperCase()
    .trim();

  return normalized ? normalized.split(" ") : [];
}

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

export function formatSequentialSku(
  prefix: string,
  sequence: number,
  padLength = DEFAULT_PAD_LENGTH,
): string {
  return `${prefix}-${String(sequence).padStart(padLength, "0")}`;
}

export function extractSkuSequence(
  sku: string | null | undefined,
  prefix: string,
): number | null {
  if (!sku || !prefix) {
    return null;
  }

  const escapedPrefix = prefix.replace(REGEX_SPECIAL_CHARS_PATTERN, "\\$&");
  const pattern = new RegExp(`^${escapedPrefix}-(\\d+)$`, "i");
  const match = pattern.exec(sku.trim());

  if (!match) {
    return null;
  }

  const parsed = Number.parseInt(match[1]!, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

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
