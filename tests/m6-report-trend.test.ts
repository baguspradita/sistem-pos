import { describe, expect, it } from "vitest";
import {
  aggregateSalesTrend,
  getTrendGranularityMeta,
  resolveDefaultTrendGranularity,
  shouldShowXAxisTick,
  type RawDailyTrendPoint,
} from "@/lib/report-trend";

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;
const LEAP_YEAR_DAYS = 366;
const DEFAULT_MAX_TICKS = 12;

function addUtcDays(isoDate: string, daysToAdd: number): string {
  const match = DATE_PATTERN.exec(isoDate);
  if (!match) {
    throw new Error(`Invalid fixture date: ${isoDate}`);
  }
  const baseUtcMs = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
  );
  const target = new Date(baseUtcMs + daysToAdd * MS_PER_DAY);
  const year = String(target.getUTCFullYear()).padStart(4, "0");
  const month = String(target.getUTCMonth() + 1).padStart(2, "0");
  const day = String(target.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function buildDailySeries(
  startDate: string,
  dayCount: number,
  buildMetrics: (date: string, index: number) => {
    revenue: number;
    transactionCount: number;
  } = () => ({ revenue: 0, transactionCount: 0 }),
): RawDailyTrendPoint[] {
  const points: RawDailyTrendPoint[] = [];
  for (let index = 0; index < dayCount; index += 1) {
    const date = addUtcDays(startDate, index);
    const { revenue, transactionCount } = buildMetrics(date, index);
    points.push({ date, revenue, transactionCount });
  }
  return points;
}

describe("M6 Report Trend Utilities", () => {
  describe("resolveDefaultTrendGranularity()", () => {
    it.each([
      [0, "daily"],
      [1, "daily"],
      [31, "daily"],
      [32, "weekly"],
      [120, "weekly"],
      [121, "monthly"],
      [366, "monthly"],
    ] as const)("maps %d days to %j", (dayCount, expected) => {
      expect(resolveDefaultTrendGranularity(dayCount)).toBe(expected);
    });
  });

  describe("getTrendGranularityMeta()", () => {
    it("returns exact Indonesian metadata for daily, weekly, and monthly", () => {
      expect(getTrendGranularityMeta("daily")).toEqual({
        label: "Harian",
        sectionTitle: "Tren Harian",
        chartQuestion: "Bagaimana tren penjualan harian pada periode ini?",
        unitNoun: "hari",
        periodColumnLabel: "Tanggal",
      });

      expect(getTrendGranularityMeta("weekly")).toEqual({
        label: "Mingguan",
        sectionTitle: "Tren Mingguan",
        chartQuestion: "Bagaimana tren penjualan mingguan pada periode ini?",
        unitNoun: "minggu",
        periodColumnLabel: "Minggu",
      });

      expect(getTrendGranularityMeta("monthly")).toEqual({
        label: "Bulanan",
        sectionTitle: "Tren Bulanan",
        chartQuestion: "Bagaimana tren penjualan bulanan pada periode ini?",
        unitNoun: "bulan",
        periodColumnLabel: "Bulan",
      });
    });
  });

  describe("aggregateSalesTrend()", () => {
    it("handles an empty array with no peak bucket", () => {
      const result = aggregateSalesTrend([]);

      expect(result).toEqual({
        granularity: "daily",
        buckets: [],
        totalRevenue: 0,
        totalTransactions: 0,
        activeDaysTotal: 0,
        totalDays: 0,
        maxRevenue: 0,
        peakBucket: null,
        peakTieCount: 0,
      });
    });

    it("handles zero-revenue entries without setting a peak bucket", () => {
      const entries: RawDailyTrendPoint[] = [
        { date: "2026-03-01", revenue: 0, transactionCount: 0 },
        { date: "2026-03-02", revenue: 0, transactionCount: 0 },
        { date: "2026-03-03", revenue: 0, transactionCount: 0 },
      ];

      const result = aggregateSalesTrend(entries);

      expect(result.totalRevenue).toBe(0);
      expect(result.totalTransactions).toBe(0);
      expect(result.activeDaysTotal).toBe(0);
      expect(result.totalDays).toBe(3);
      expect(result.maxRevenue).toBe(0);
      expect(result.peakBucket).toBeNull();
      expect(result.peakTieCount).toBe(0);
      expect(result.buckets).toHaveLength(3);
      expect(result.buckets.every((bucket) => bucket.activeDays === 0)).toBe(
        true,
      );
    });

    it("counts zero-revenue transactions as active without electing a peak", () => {
      const result = aggregateSalesTrend([
        { date: "2026-03-01", revenue: 0, transactionCount: 2 },
        { date: "2026-03-02", revenue: 0, transactionCount: 0 },
      ]);

      expect(result.activeDaysTotal).toBe(1);
      expect(result.totalTransactions).toBe(2);
      expect(result.maxRevenue).toBe(0);
      expect(result.peakBucket).toBeNull();
      expect(result.peakTieCount).toBe(0);
    });

    it("buckets ISO Monday-start weeks clamped across month and year edges", () => {
      const yearBoundaryEntries: RawDailyTrendPoint[] = [
        { date: "2025-12-31", revenue: 10_000, transactionCount: 1 },
        { date: "2026-01-01", revenue: 20_000, transactionCount: 2 },
        { date: "2026-01-02", revenue: 0, transactionCount: 0 },
        { date: "2026-01-03", revenue: 5_000, transactionCount: 1 },
        { date: "2026-01-04", revenue: 15_000, transactionCount: 1 },
        { date: "2026-01-05", revenue: 40_000, transactionCount: 3 },
      ];

      const yearResult = aggregateSalesTrend(yearBoundaryEntries, "weekly");

      expect(yearResult.granularity).toBe("weekly");
      expect(yearResult.buckets).toEqual([
        {
          key: "2025-12-29",
          label: "31 Des",
          fullLabel: "31 Des 2025 - 4 Jan 2026",
          startDate: "2025-12-31",
          endDate: "2026-01-04",
          revenue: 50_000,
          transactionCount: 5,
          activeDays: 4,
          totalDays: 5,
        },
        {
          key: "2026-01-05",
          label: "5 Jan",
          fullLabel: "5 Jan 2026",
          startDate: "2026-01-05",
          endDate: "2026-01-05",
          revenue: 40_000,
          transactionCount: 3,
          activeDays: 1,
          totalDays: 1,
        },
      ]);
      expect(yearResult.peakBucket?.key).toBe("2025-12-29");
      expect(yearResult.peakTieCount).toBe(1);

      const monthBoundaryEntries = buildDailySeries("2026-01-30", 6, (date) =>
        date === "2026-02-02"
          ? { revenue: 12_000, transactionCount: 1 }
          : { revenue: 0, transactionCount: 0 },
      );

      const monthResult = aggregateSalesTrend(monthBoundaryEntries, "weekly");

      expect(monthResult.buckets.map((bucket) => bucket.key)).toEqual([
        "2026-01-26",
        "2026-02-02",
      ]);
      expect(monthResult.buckets[0]?.fullLabel).toBe("30 Jan - 1 Feb 2026");
      expect(monthResult.buckets[0]?.totalDays).toBe(3);
      expect(monthResult.buckets[1]?.fullLabel).toBe("2 - 4 Feb 2026");
      expect(monthResult.buckets[1]?.totalDays).toBe(3);
    });

    it("aggregates a full 366-day leap year into exactly 12 monthly buckets", () => {
      const leapYearEntries = buildDailySeries(
        "2024-01-01",
        LEAP_YEAR_DAYS,
        (date) => {
          const month = Number(date.slice(5, 7));
          const day = Number(date.slice(8, 10));
          if (day === 1) {
            return { revenue: month * 10_000, transactionCount: month };
          }
          if (date === "2024-02-29") {
            return { revenue: 5_000, transactionCount: 2 };
          }
          return { revenue: 0, transactionCount: 0 };
        },
      );

      const result = aggregateSalesTrend(leapYearEntries);

      expect(result.granularity).toBe("monthly");
      expect(result.buckets).toHaveLength(12);
      expect(result.totalDays).toBe(LEAP_YEAR_DAYS);
      // 12 first-of-month active days + 1 leap day (2024-02-29).
      expect(result.activeDaysTotal).toBe(13);
      // Sum(1..12) = 78 -> 780_000 + 5_000 leap day revenue.
      expect(result.totalRevenue).toBe(785_000);
      expect(result.totalTransactions).toBe(80);
      expect(result.buckets[1]).toEqual({
        key: "2024-02",
        label: "Feb 24",
        fullLabel: "Februari 2024",
        startDate: "2024-02-01",
        endDate: "2024-02-29",
        revenue: 25_000,
        transactionCount: 4,
        activeDays: 2,
        totalDays: 29,
      });
      expect(result.peakBucket?.key).toBe("2024-12");
      expect(result.peakBucket?.revenue).toBe(120_000);
      expect(result.peakTieCount).toBe(1);
    });

    it("aggregates 366 days across 13 calendar months into 13 buckets", () => {
      const entries = buildDailySeries("2025-01-15", LEAP_YEAR_DAYS, (date) =>
        date === "2025-01-15" || date === "2026-01-15"
          ? { revenue: 25_000, transactionCount: 1 }
          : { revenue: 0, transactionCount: 0 },
      );

      const result = aggregateSalesTrend(entries);

      expect(result.granularity).toBe("monthly");
      expect(result.buckets).toHaveLength(13);
      expect(result.totalDays).toBe(LEAP_YEAR_DAYS);
      expect(result.activeDaysTotal).toBe(2);
      expect(result.totalRevenue).toBe(50_000);
      expect(result.buckets[0]).toMatchObject({
        key: "2025-01",
        label: "Jan 25",
        fullLabel: "Januari 2025",
        startDate: "2025-01-15",
        endDate: "2025-01-31",
        totalDays: 17,
      });
      expect(result.buckets[12]).toMatchObject({
        key: "2026-01",
        label: "Jan 26",
        fullLabel: "Januari 2026",
        startDate: "2026-01-01",
        endDate: "2026-01-15",
        totalDays: 15,
      });
      expect(result.peakBucket?.key).toBe("2025-01");
      expect(result.peakTieCount).toBe(2);
    });

    it("selects the first max bucket and reports total tied peak count", () => {
      const entries: RawDailyTrendPoint[] = [
        { date: "2026-04-01", revenue: 10_000, transactionCount: 1 },
        { date: "2026-04-02", revenue: 50_000, transactionCount: 2 },
        { date: "2026-04-03", revenue: 30_000, transactionCount: 1 },
        { date: "2026-04-04", revenue: 50_000, transactionCount: 3 },
        { date: "2026-04-05", revenue: 50_000, transactionCount: 1 },
      ];

      const result = aggregateSalesTrend(entries);

      expect(result.maxRevenue).toBe(50_000);
      expect(result.peakBucket?.key).toBe("2026-04-02");
      expect(result.peakTieCount).toBe(3);
    });

    it("respects explicit granularityOverride regardless of day count", () => {
      const sixtyDays = buildDailySeries("2026-01-01", 60);
      const dailyOverride = aggregateSalesTrend(sixtyDays, "daily");
      expect(dailyOverride.granularity).toBe("daily");
      expect(dailyOverride.buckets).toHaveLength(60);

      const sevenDays = buildDailySeries("2026-05-01", 7);
      const monthlyOverride = aggregateSalesTrend(sevenDays, "monthly");
      expect(monthlyOverride.granularity).toBe("monthly");
      expect(monthlyOverride.buckets).toHaveLength(1);
      expect(monthlyOverride.buckets[0]).toMatchObject({
        key: "2026-05",
        startDate: "2026-05-01",
        endDate: "2026-05-07",
        totalDays: 7,
      });
    });

    it("throws RangeError for an invalid calendar date or bad format", () => {
      expect(() =>
        aggregateSalesTrend([
          { date: "2026-02-31", revenue: 10_000, transactionCount: 1 },
        ]),
      ).toThrow(RangeError);

      expect(() =>
        aggregateSalesTrend([
          { date: "31-02-2026", revenue: 10_000, transactionCount: 1 },
        ]),
      ).toThrow(RangeError);
    });
  });

  describe("shouldShowXAxisTick()", () => {
    it("returns true for all indices when total <= maxTicks", () => {
      for (const total of [1, 5, DEFAULT_MAX_TICKS]) {
        for (let index = 0; index < total; index += 1) {
          expect(shouldShowXAxisTick(index, total, DEFAULT_MAX_TICKS)).toBe(
            true,
          );
        }
      }
    });

    it("returns false for empty totals, non-positive maxTicks, or out-of-range indices", () => {
      expect(shouldShowXAxisTick(0, 0)).toBe(false);
      expect(shouldShowXAxisTick(0, 10, 0)).toBe(false);
      expect(shouldShowXAxisTick(-1, 10)).toBe(false);
      expect(shouldShowXAxisTick(10, 10)).toBe(false);
    });

    it("shows only index 0 when maxTicks is 1", () => {
      expect(shouldShowXAxisTick(0, 20, 1)).toBe(true);
      expect(shouldShowXAxisTick(19, 20, 1)).toBe(false);
    });

    it("always includes first and last ticks and thins 366 items without crowding", () => {
      for (const total of [13, 31, 38, 52, LEAP_YEAR_DAYS]) {
        expect(shouldShowXAxisTick(0, total, DEFAULT_MAX_TICKS)).toBe(true);
        expect(shouldShowXAxisTick(total - 1, total, DEFAULT_MAX_TICKS)).toBe(
          true,
        );
      }

      const shownIndices: number[] = [];
      for (let index = 0; index < LEAP_YEAR_DAYS; index += 1) {
        if (shouldShowXAxisTick(index, LEAP_YEAR_DAYS, DEFAULT_MAX_TICKS)) {
          shownIndices.push(index);
        }
      }

      const lastIndex = LEAP_YEAR_DAYS - 1;
      const expectedStep = Math.ceil(lastIndex / (DEFAULT_MAX_TICKS - 1));
      expect(shownIndices[0]).toBe(0);
      expect(shownIndices[shownIndices.length - 1]).toBe(lastIndex);
      expect(shownIndices.length).toBeLessThanOrEqual(DEFAULT_MAX_TICKS);

      const secondLast = shownIndices[shownIndices.length - 2];
      expect(lastIndex - secondLast).toBeGreaterThanOrEqual(expectedStep / 2);

      // For total=38 and maxTicks=12, step=4; index 36 is only 1 slot from 37 (< step/2).
      expect(shouldShowXAxisTick(36, 38, DEFAULT_MAX_TICKS)).toBe(false);
      expect(shouldShowXAxisTick(32, 38, DEFAULT_MAX_TICKS)).toBe(true);
    });
  });
});
