import { describe, expect, it } from "vitest";
import type {
  PosTenantInfo,
  SerializedCheckoutSale,
} from "@/components/pos/pos-types";
import {
  buildThermalReceiptEscPos,
  buildThermalTestPageEscPos,
  encodeMonochromeBitmapToEscPos,
  formatKeyValueLine,
  sanitizeEscPosText,
  THERMAL_COLUMNS,
  wrapTextLines,
  type MonochromeBitmap,
} from "@/lib/thermal/escpos";
import {
  DEFAULT_THERMAL_PRINTER_SETTINGS,
  parseThermalPrinterSettings,
} from "@/lib/thermal/printer-settings";

function findSequence(haystack: Uint8Array, needle: number[]): number {
  outer: for (let index = 0; index <= haystack.length - needle.length; index += 1) {
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[index + offset] !== needle[offset]) {
        continue outer;
      }
    }
    return index;
  }
  return -1;
}

function extractPrintableText(bytes: Uint8Array): string {
  let result = "";
  let index = 0;

  while (index < bytes.length) {
    const byte = bytes[index];

    if (byte === 0x1b) {
      const next = bytes[index + 1];
      // Commands with 1 parameter byte: ESC t, ESC a, ESC E, ESC d.
      if (next === 0x74 || next === 0x61 || next === 0x45 || next === 0x64) {
        index += 3;
        continue;
      }
      // ESC @ (init) or unknown 2-byte ESC sequence.
      index += 2;
      continue;
    }

    if (byte === 0x1d) {
      const next = bytes[index + 1];
      // GS v 0 m xL xH yL yH d1...dk (raster bitmap).
      if (next === 0x76 && bytes[index + 2] === 0x30) {
        const widthBytes = bytes[index + 4] | (bytes[index + 5] << 8);
        const height = bytes[index + 6] | (bytes[index + 7] << 8);
        index += 8 + widthBytes * height;
        continue;
      }
      // GS V B n (partial cut with feed).
      if (next === 0x56 && bytes[index + 2] === 0x42) {
        index += 4;
        continue;
      }
      // GS ! n (character size).
      if (next === 0x21) {
        index += 3;
        continue;
      }
      index += 2;
      continue;
    }

    if (byte === 0x0a) {
      result += "\n";
    } else if (byte >= 0x20 && byte <= 0x7e) {
      result += String.fromCharCode(byte);
    }
    index += 1;
  }

  return result;
}

function makeTenant(overrides: Partial<PosTenantInfo> = {}): PosTenantInfo {
  return {
    id: "tenant-1",
    name: "Warung Nusantara",
    address: "Jl. Malioboro No. 12\nYogyakarta",
    phone: "081234567890",
    logoUrl: null,
    qrisImageUrl: null,
    timezone: "Asia/Jakarta",
    receiptWidth: 58,
    receiptHeader: "Warung Nusantara Demo - Masakan Rumahan & Kopi",
    receiptFooter: "Terima kasih atas kunjungan Anda",
    moduleStock: true,
    moduleShift: true,
    ...overrides,
  };
}

function makeSale(
  overrides: Partial<SerializedCheckoutSale> = {},
): SerializedCheckoutSale {
  return {
    id: "sale-1",
    receiptNumber: "INV-20261231-0001",
    status: "completed",
    outletId: "outlet-1",
    shiftId: "shift-1",
    subtotal: 45000,
    total: 45000,
    clientTotal: 45000,
    hasPriceDiscrepancy: false,
    cashReceived: 50000,
    changeAmount: 5000,
    referenceNumber: null,
    paymentMethod: {
      name: "Tunai",
      type: "cash",
    },
    soldAt: "2026-12-31T07:30:00.000Z",
    items: [
      {
        itemId: "item-1",
        name: "Nasi Goreng Kampung Spesial",
        unitName: "porsi",
        unitAllowDecimal: false,
        unitPrice: 25000,
        quantity: "1.000",
        subtotal: 25000,
      },
      {
        itemId: "item-2",
        name: "Es Kopi Susu Gula Aren",
        unitName: "gelas",
        unitAllowDecimal: false,
        unitPrice: 10000,
        quantity: "2.000",
        subtotal: 20000,
      },
    ],
    ...overrides,
  };
}

describe("M6 thermal ESC/POS text helpers", () => {
  it("membersihkan teks menjadi ASCII cetak PC437 yang aman", () => {
    expect(sanitizeEscPosText("Nasi Goreng Rp 25.000")).toBe(
      "Nasi Goreng Rp 25.000",
    );
    expect(sanitizeEscPosText("Rp\u00A025.000\u2022Lunas")).toBe(
      "Rp 25.000*Lunas",
    );
    expect(sanitizeEscPosText("Senin\u2013Sabtu \u2014 Buka")).toBe(
      "Senin-Sabtu - Buka",
    );
    expect(
      sanitizeEscPosText("\u201CHalo\u201D \u2018UMKM\u2019 2\u00D73"),
    ).toBe('"Halo" \'UMKM\' 2x3');
    expect(sanitizeEscPosText("A\x00B\x07C\x1bD\x7f\r\nE\rF")).toBe("ABCD\nE\nF");
    expect(sanitizeEscPosText("Caf\u00E9 Cr\u00E8me br\u00FBl\u00E9e na\u00EFve")).toBe(
      "Cafe Creme brulee naive",
    );
  });

  it("membungkus teks sesuai batas kolom 58mm (32) dan 80mm (48)", () => {
    const header = "Warung Nusantara Demo - Masakan Rumahan & Kopi";
    const lines58 = wrapTextLines(header, THERMAL_COLUMNS[58]);
    expect(lines58.length).toBeGreaterThan(1);
    for (const line of lines58) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
    expect(lines58.join(" ")).toBe(header);

    const lines80 = wrapTextLines(header, THERMAL_COLUMNS[80]);
    expect(lines80).toEqual([header]);
    expect(lines80[0].length).toBeLessThanOrEqual(48);

    const multiline = wrapTextLines("Baris satu\n\nBaris tiga", 32);
    expect(multiline).toEqual(["Baris satu", "", "Baris tiga"]);

    const longToken = "A".repeat(32) + "BCDEFGH";
    const wrappedLong = wrapTextLines(`No ${longToken}`, 32);
    expect(wrappedLong).toEqual(["No", "A".repeat(32), "BCDEFGH"]);
    for (const line of wrappedLong) {
      expect(line.length).toBeLessThanOrEqual(32);
    }

    expect(() => wrapTextLines("Uji", 0)).toThrow(RangeError);
    expect(() => wrapTextLines("Uji", -5)).toThrow(RangeError);
    expect(() => wrapTextLines("Uji", 32.5)).toThrow(RangeError);
  });

  it("meratakan pasangan label kiri dan nilai kanan dengan aman", () => {
    const normal = formatKeyValueLine("TOTAL", "Rp 45.000", 32);
    expect(normal).toHaveLength(1);
    expect(normal[0]).toHaveLength(32);
    expect(normal[0].startsWith("TOTAL")).toBe(true);
    expect(normal[0].endsWith("Rp 45.000")).toBe(true);

    const exact = formatKeyValueLine("A".repeat(20), "B".repeat(11), 32);
    expect(exact).toEqual([`${"A".repeat(20)} ${"B".repeat(11)}`]);

    const leftOverflow = formatKeyValueLine(
      "Label Sangat Panjang Melebihi Kolom",
      "Rp 10.000",
      32,
    );
    expect(leftOverflow.length).toBeGreaterThanOrEqual(2);
    for (const line of leftOverflow) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
    expect(leftOverflow[leftOverflow.length - 1]).toHaveLength(32);
    expect(leftOverflow[leftOverflow.length - 1].endsWith("Rp 10.000")).toBe(
      true,
    );

    const rightOverflow = formatKeyValueLine("Ref", "X".repeat(38), 32);
    expect(rightOverflow).toHaveLength(3);
    expect(rightOverflow[0]).toBe("Ref");
    expect(rightOverflow[1]).toBe("X".repeat(32));
    expect(rightOverflow[2]).toBe(`${" ".repeat(26)}${"X".repeat(6)}`);
    for (const line of rightOverflow) {
      expect(line.length).toBeLessThanOrEqual(32);
    }

    expect(() => formatKeyValueLine("A", "B", 0)).toThrow(RangeError);
  });
});

describe("M6 thermal ESC/POS raster encoder", () => {
  it("meng-encode bitmap monokrom menjadi header GS v 0 dan bit MSB-first", () => {
    const bitmap: MonochromeBitmap = {
      width: 10,
      height: 2,
      pixels: new Uint8Array([
        // Baris 0: 10000001 10(000000 pad) -> 0x81, 0x80
        1, 0, 0, 0, 0, 0, 0, 1, 1, 0,
        // Baris 1: 01010101 01(000000 pad) -> 0x55, 0x40
        0, 1, 0, 1, 0, 1, 0, 1, 0, 1,
      ]),
    };

    const encoded = encodeMonochromeBitmapToEscPos(bitmap);
    expect(Array.from(encoded)).toEqual([
      0x1d, 0x76, 0x30, 0x00,
      0x02, 0x00,
      0x02, 0x00,
      0x81, 0x80,
      0x55, 0x40,
    ]);
  });

  it("membagi bitmap tinggi (16x50) menjadi band GS v 0 berurutan 24+24+2 tanpa LF di antara band", () => {
    const width = 16;
    const height = 50;
    const widthBytes = 2;
    const pixels = new Uint8Array(width * height);

    // Pola bit unik per baris agar verifikasi data piksel tiap band akurat.
    for (let y = 0; y < height; y += 1) {
      const rowByte0 = (y * 5 + 1) & 0xff;
      const rowByte1 = (0xff - y) & 0xff;
      for (let bit = 0; bit < 8; bit += 1) {
        pixels[y * width + bit] = (rowByte0 >> (7 - bit)) & 1;
        pixels[y * width + 8 + bit] = (rowByte1 >> (7 - bit)) & 1;
      }
    }

    const encoded = encodeMonochromeBitmapToEscPos({ width, height, pixels });
    const bandHeights: number[] = [];
    let offset = 0;
    let decodedRow = 0;

    while (offset < encoded.length) {
      expect(Array.from(encoded.slice(offset, offset + 4))).toEqual([
        0x1d, 0x76, 0x30, 0x00,
      ]);
      const encodedWidthBytes = encoded[offset + 4] | (encoded[offset + 5] << 8);
      const bandHeight = encoded[offset + 6] | (encoded[offset + 7] << 8);
      expect(encodedWidthBytes).toBe(widthBytes);
      bandHeights.push(bandHeight);
      offset += 8;

      for (let localY = 0; localY < bandHeight; localY += 1) {
        expect(encoded[offset]).toBe((decodedRow * 5 + 1) & 0xff);
        expect(encoded[offset + 1]).toBe((0xff - decodedRow) & 0xff);
        offset += widthBytes;
        decodedRow += 1;
      }
    }

    expect(bandHeights).toEqual([24, 24, 2]);
    expect(decodedRow).toBe(height);
    expect(offset).toBe(encoded.length);
    expect(encoded.length).toBe(3 * 8 + widthBytes * height);

    // Batas tepat 24 baris harus tetap satu band tunggal.
    const exact24 = encodeMonochromeBitmapToEscPos({
      width: 8,
      height: 24,
      pixels: new Uint8Array(8 * 24),
    });
    expect(exact24.length).toBe(8 + 24);
    expect(exact24[6] | (exact24[7] << 8)).toBe(24);

    // Parameter maxBandHeight kustom harus membagi ulang sesuai nilai yang diminta.
    const customBands = encodeMonochromeBitmapToEscPos(
      { width, height, pixels },
      20,
    );
    expect(customBands.length).toBe(3 * 8 + widthBytes * height);
    expect(customBands[6]).toBe(20);
    expect(customBands[8 + widthBytes * 20 + 6]).toBe(20);
    expect(customBands[2 * (8 + widthBytes * 20) + 6]).toBe(10);
  });

  it("melempar RangeError untuk dimensi tidak valid atau panjang piksel tidak cocok", () => {
    expect(() =>
      encodeMonochromeBitmapToEscPos({
        width: 0,
        height: 1,
        pixels: new Uint8Array(0),
      }),
    ).toThrow(RangeError);
    expect(() =>
      encodeMonochromeBitmapToEscPos({
        width: 8,
        height: 0,
        pixels: new Uint8Array(0),
      }),
    ).toThrow(RangeError);
    expect(() =>
      encodeMonochromeBitmapToEscPos({
        width: -8,
        height: 1,
        pixels: new Uint8Array(8),
      }),
    ).toThrow(RangeError);
    expect(() =>
      encodeMonochromeBitmapToEscPos({
        width: 8,
        height: 2,
        pixels: new Uint8Array(8),
      }),
    ).toThrow(RangeError);
    expect(() =>
      encodeMonochromeBitmapToEscPos(
        {
          width: 8,
          height: 2,
          pixels: new Uint8Array(16),
        },
        0,
      ),
    ).toThrow(RangeError);
    expect(() =>
      encodeMonochromeBitmapToEscPos(
        {
          width: 8,
          height: 2,
          pixels: new Uint8Array(16),
        },
        -4,
      ),
    ).toThrow(RangeError);
    expect(() =>
      encodeMonochromeBitmapToEscPos(
        {
          width: 8,
          height: 2,
          pixels: new Uint8Array(16),
        },
        1.5,
      ),
    ).toThrow(RangeError);
  });
});

describe("M6 buildThermalReceiptEscPos", () => {
  it("membangun struk 58mm lengkap dengan logo, tanpa cutter, dan tanpa perintah TSPL", () => {
    const logoBitmap: MonochromeBitmap = {
      width: 8,
      height: 1,
      pixels: new Uint8Array([1, 1, 0, 0, 0, 0, 1, 1]),
    };
    const bytes = buildThermalReceiptEscPos({
      sale: makeSale(),
      tenant: makeTenant({ receiptWidth: 58 }),
      cashierName: "Budi",
      outletName: "Cabang Utama",
      logoBitmap,
    });

    // Dimulai dengan ESC @ lalu ESC t 0.
    expect(Array.from(bytes.slice(0, 5))).toEqual([0x1b, 0x40, 0x1b, 0x74, 0x00]);
    // Mengandung header raster GS v 0 m=0.
    expect(findSequence(bytes, [0x1d, 0x76, 0x30, 0x00, 0x01, 0x00, 0x01, 0x00, 0xc3])).toBeGreaterThan(0);
    // Diakhiri ESC d 4 tanpa perintah auto-cutter GS V.
    expect(Array.from(bytes.slice(-3))).toEqual([0x1b, 0x64, 0x04]);
    expect(findSequence(bytes, [0x1d, 0x56])).toBe(-1);

    const text = extractPrintableText(bytes);
    const headerLines = wrapTextLines(
      "Warung Nusantara Demo - Masakan Rumahan & Kopi",
      32,
    );
    for (const line of headerLines) {
      expect(text).toContain(line);
    }
    expect(text).toContain("Warung Nusantara");
    expect(text).toContain("Cabang Utama");
    expect(text).toContain("Jl. Malioboro No. 12");
    expect(text).toContain("Telp: 081234567890");
    expect(text).toContain("Nasi Goreng Kampung Spesial");
    expect(text).toContain("Es Kopi Susu Gula Aren");
    expect(text).toContain("TOTAL");
    expect(text).toContain("Kembali");
    expect(text).toContain("Terima kasih atas kunjungan Anda");

    for (const tsplCommand of ["SIZE ", "DIRECTION", "SET PEEL", "CLS"]) {
      expect(text).not.toContain(tsplCommand);
    }
  });

  it("membangun struk 80mm voided non-tunai dengan referensi, fallback footer, dan partial cut", () => {
    const bytes = buildThermalReceiptEscPos({
      sale: makeSale({
        status: "voided",
        cashReceived: null,
        changeAmount: null,
        referenceNumber: "QRIS-99887766",
        paymentMethod: {
          name: "QRIS",
          type: "non_cash",
        },
      }),
      tenant: makeTenant({
        receiptWidth: 80,
        receiptFooter: "   ",
      }),
      cashierName: "Sari",
      outletName: null,
      logoBitmap: null,
    });

    // Tanpa logo bitmap tidak boleh ada perintah GS v 0.
    expect(findSequence(bytes, [0x1d, 0x76, 0x30, 0x00])).toBe(-1);
    // Diakhiri ESC d 4 diikuti GS V B 3.
    expect(Array.from(bytes.slice(-7))).toEqual([
      0x1b, 0x64, 0x04,
      0x1d, 0x56, 0x42, 0x03,
    ]);

    const text = extractPrintableText(bytes);
    expect(text).toContain("TRANSAKSI DIBATALKAN");
    expect(text).toContain("Ref");
    expect(text).toContain("QRIS-99887766");
    expect(text).toContain("Terima kasih");
    expect(text).not.toContain("Kembali");

    for (const tsplCommand of ["SIZE ", "DIRECTION", "SET PEEL", "CLS"]) {
      expect(text).not.toContain(tsplCommand);
    }
  });

  it("menghormati opsi autoCut dan feedLines kustom per perangkat", () => {
    const cutOn58 = buildThermalReceiptEscPos({
      sale: makeSale(),
      tenant: makeTenant({ receiptWidth: 58 }),
      cashierName: "Budi",
      options: { autoCut: "on" },
    });
    expect(Array.from(cutOn58.slice(-7))).toEqual([
      0x1b, 0x64, 0x04,
      0x1d, 0x56, 0x42, 0x03,
    ]);

    const cutOff80 = buildThermalReceiptEscPos({
      sale: makeSale(),
      tenant: makeTenant({ receiptWidth: 80 }),
      cashierName: "Sari",
      options: { autoCut: "off" },
    });
    expect(Array.from(cutOff80.slice(-3))).toEqual([0x1b, 0x64, 0x04]);
    expect(findSequence(cutOff80, [0x1d, 0x56])).toBe(-1);

    const zeroFeedNoCut = buildThermalReceiptEscPos({
      sale: makeSale(),
      tenant: makeTenant({ receiptWidth: 58 }),
      cashierName: "Budi",
      options: { autoCut: "off", feedLines: 0 },
    });
    expect(findSequence(zeroFeedNoCut, [0x1b, 0x64])).toBe(-1);
    expect(findSequence(zeroFeedNoCut, [0x1d, 0x56])).toBe(-1);

    const sixFeedWithCut = buildThermalReceiptEscPos({
      sale: makeSale(),
      tenant: makeTenant({ receiptWidth: 80 }),
      cashierName: "Sari",
      options: { autoCut: "auto", feedLines: 6 },
    });
    expect(Array.from(sixFeedWithCut.slice(-7))).toEqual([
      0x1b, 0x64, 0x06,
      0x1d, 0x56, 0x42, 0x03,
    ]);
  });
});

describe("M6 parseThermalPrinterSettings", () => {
  it("memvalidasi objek, string JSON, gabungan parsial, dan input tidak valid", () => {
    expect(
      parseThermalPrinterSettings({
        baudRate: 115200,
        autoCut: "on",
        printLogo: false,
        feedLines: 6,
      }),
    ).toEqual({
      baudRate: 115200,
      autoCut: "on",
      printLogo: false,
      feedLines: 6,
    });

    expect(
      parseThermalPrinterSettings(
        JSON.stringify({
          baudRate: 19200,
          autoCut: "off",
          printLogo: true,
          feedLines: 2,
        }),
      ),
    ).toEqual({
      baudRate: 19200,
      autoCut: "off",
      printLogo: true,
      feedLines: 2,
    });

    expect(parseThermalPrinterSettings("{not-valid-json")).toEqual(
      DEFAULT_THERMAL_PRINTER_SETTINGS,
    );

    expect(parseThermalPrinterSettings({ baudRate: 38400 })).toEqual({
      ...DEFAULT_THERMAL_PRINTER_SETTINGS,
      baudRate: 38400,
    });

    expect(
      parseThermalPrinterSettings({
        baudRate: 4800,
        autoCut: "always",
        printLogo: "yes",
        feedLines: 3.5,
      }),
    ).toEqual(DEFAULT_THERMAL_PRINTER_SETTINGS);

    expect(parseThermalPrinterSettings({ feedLines: -5 }).feedLines).toBe(0);
    expect(parseThermalPrinterSettings({ feedLines: 25 }).feedLines).toBe(10);
  });
});

describe("M6 buildThermalTestPageEscPos", () => {
  it("membangun struk tes cetak 58mm dengan logo, ruler 32 kolom, tanpa GS V, dan tanpa TSPL", () => {
    const logoBitmap: MonochromeBitmap = {
      width: 8,
      height: 1,
      pixels: new Uint8Array([1, 0, 1, 0, 1, 0, 1, 0]),
    };
    const bytes = buildThermalTestPageEscPos({
      tenantName: "Kedai Kopi Pagi",
      receiptWidth: 58,
      baudRate: 9600,
      autoCut: "auto",
      feedLines: 4,
      logoBitmap,
    });

    expect(Array.from(bytes.slice(0, 5))).toEqual([0x1b, 0x40, 0x1b, 0x74, 0x00]);
    expect(
      findSequence(bytes, [0x1d, 0x76, 0x30, 0x00, 0x01, 0x00, 0x01, 0x00, 0xaa]),
    ).toBeGreaterThan(0);
    expect(Array.from(bytes.slice(-3))).toEqual([0x1b, 0x64, 0x04]);
    expect(findSequence(bytes, [0x1d, 0x56])).toBe(-1);

    const text = extractPrintableText(bytes);
    const lines = text.split("\n");
    expect(text).toContain("TES CETAK THERMAL");
    expect(text).toContain("Kedai Kopi Pagi");
    expect(text).toContain("58 mm");
    expect(text).toContain("9600 bps");
    expect(lines).toContain("12345678901234567890123456789012");

    for (const tsplCommand of ["SIZE", "DIRECTION", "SET PEEL", "CLS"]) {
      expect(text).not.toContain(tsplCommand);
    }
  });

  it("membangun struk tes cetak 80mm dengan ruler 48 kolom, baud rate 115200, feed 5, dan partial cut", () => {
    const bytes = buildThermalTestPageEscPos({
      tenantName: "Toko Maju Jaya",
      receiptWidth: 80,
      baudRate: 115200,
      autoCut: "on",
      feedLines: 5,
    });

    expect(findSequence(bytes, [0x1d, 0x76, 0x30, 0x00])).toBe(-1);
    expect(Array.from(bytes.slice(-7))).toEqual([
      0x1b, 0x64, 0x05,
      0x1d, 0x56, 0x42, 0x03,
    ]);

    const text = extractPrintableText(bytes);
    const lines = text.split("\n");
    expect(text).toContain("TES CETAK THERMAL");
    expect(text).toContain("Toko Maju Jaya");
    expect(text).toContain("80 mm");
    expect(text).toContain("115200 bps");
    expect(lines).toContain("123456789012345678901234567890123456789012345678");
  });
});