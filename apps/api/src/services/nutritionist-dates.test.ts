import { describe, expect, it } from "vitest";
import {
  NutritionistDateRangeError,
  buildRecentCalendarStrip,
  calculateMealStreaks,
  localDateForTimezone,
  resolveNutritionistDateRange,
  weekdayForIsoDate,
} from "./nutritionist-dates.js";

describe("nutritionist-dates", () => {
  const fixedNow = new Date("2026-03-02T19:30:00.000Z"); // 2026-03-03 01:00 IST (Tuesday)

  it("resolves local date in profile timezone around UTC midnight", () => {
    expect(localDateForTimezone(fixedNow, "Asia/Kolkata")).toBe("2026-03-03");
    expect(localDateForTimezone(fixedNow, "UTC")).toBe("2026-03-02");
    expect(weekdayForIsoDate("2026-03-03")).toBe("Tuesday");
  });

  it("builds a 14-day lookup strip descending from today", () => {
    const strip = buildRecentCalendarStrip("2026-03-03", 14);
    expect(strip).toHaveLength(14);
    expect(strip[0]).toEqual({ date: "2026-03-03", weekday: "Tue" });
    expect(strip[1]).toEqual({ date: "2026-03-02", weekday: "Mon" });
    expect(strip[2]).toEqual({ date: "2026-03-01", weekday: "Sun" });
    expect(strip[3]).toEqual({ date: "2026-02-28", weekday: "Sat" });
    expect(strip[13]).toEqual({ date: "2026-02-18", weekday: "Wed" });
  });

  it("resolves presets across month and year boundaries deterministically", () => {
    expect(resolveNutritionistDateRange({ preset: "yesterday" }, "Asia/Kolkata", fixedNow)).toEqual(
      {
        fromDate: "2026-03-02",
        toDate: "2026-03-02",
        label: "2026-03-02 (Mon)",
        clamped: false,
      },
    );

    expect(resolveNutritionistDateRange({ preset: "this_week" }, "Asia/Kolkata", fixedNow)).toEqual(
      {
        fromDate: "2026-03-02",
        toDate: "2026-03-03",
        label: "2026-03-02 (Mon) to 2026-03-03 (Tue)",
        clamped: false,
      },
    );

    expect(resolveNutritionistDateRange({ preset: "last_week" }, "Asia/Kolkata", fixedNow)).toEqual(
      {
        fromDate: "2026-02-23",
        toDate: "2026-03-01",
        label: "2026-02-23 (Mon) to 2026-03-01 (Sun)",
        clamped: false,
      },
    );

    expect(
      resolveNutritionistDateRange({ preset: "last_month" }, "Asia/Kolkata", fixedNow),
    ).toMatchObject({ fromDate: "2026-02-01", toDate: "2026-02-28", clamped: false });
    expect(
      resolveNutritionistDateRange({ preset: "last_90_days" }, "Asia/Kolkata", fixedNow),
    ).toMatchObject({ fromDate: "2025-12-04", toDate: "2026-03-03", clamped: false });

    const jan1Ist = new Date("2026-01-01T06:00:00.000Z");
    expect(
      resolveNutritionistDateRange({ preset: "last_7_days" }, "Asia/Kolkata", jan1Ist),
    ).toEqual({
      fromDate: "2025-12-26",
      toDate: "2026-01-01",
      label: "2025-12-26 (Fri) to 2026-01-01 (Thu)",
      clamped: false,
    });
  });

  it("resolves integer day offsets and normalizes order", () => {
    expect(
      resolveNutritionistDateRange({ daysAgoStart: 3, daysAgoEnd: 1 }, "Asia/Kolkata", fixedNow),
    ).toEqual({
      fromDate: "2026-02-28",
      toDate: "2026-03-02",
      label: "2026-02-28 (Sat) to 2026-03-02 (Mon)",
      clamped: false,
    });
  });

  it("clamps future dates and ranges exceeding 90 days", () => {
    expect(
      resolveNutritionistDateRange(
        { fromDate: "2025-01-01", toDate: "2026-12-31" },
        "Asia/Kolkata",
        fixedNow,
      ),
    ).toEqual({
      fromDate: "2025-12-04",
      toDate: "2026-03-03",
      label: "2025-12-04 (Thu) to 2026-03-03 (Tue)",
      clamped: true,
    });
  });

  it("rejects malformed, inverted, or negative ranges", () => {
    expect(() =>
      resolveNutritionistDateRange({ fromDate: "2026-02-30" }, "Asia/Kolkata", fixedNow),
    ).toThrow(NutritionistDateRangeError);

    expect(() =>
      resolveNutritionistDateRange(
        { fromDate: "2026-03-02", toDate: "2026-03-01" },
        "Asia/Kolkata",
        fixedNow,
      ),
    ).toThrow(NutritionistDateRangeError);

    expect(() =>
      resolveNutritionistDateRange({ daysAgoStart: -1 }, "Asia/Kolkata", fixedNow),
    ).toThrow(NutritionistDateRangeError);

    expect(() =>
      resolveNutritionistDateRange({ daysAgoStart: 999_999_999 }, "Asia/Kolkata", fixedNow),
    ).toThrow(NutritionistDateRangeError);

    expect(() =>
      resolveNutritionistDateRange({ preset: "last_year" as never }, "Asia/Kolkata", fixedNow),
    ).toThrow(NutritionistDateRangeError);
  });

  it("computes current and longest streaks accurately", () => {
    const streaks = calculateMealStreaks(
      [
        "2026-03-03",
        "2026-03-02",
        "2026-03-01",
        "2026-02-20",
        "2026-02-21",
        "2026-02-22",
        "2026-02-23",
      ],
      "Asia/Kolkata",
      fixedNow,
    );
    expect(streaks).toEqual({ currentDays: 3, longestDays: 4 });
  });
});
