import { describe, expect, it } from "vitest";
import { monthlyScanWindow } from "./scan-window.js";

describe("monthly scan window", () => {
  it.each([
    ["first day", "2026-12-26", "2026-12-26", "2026-12-26", "2027-01-26"],
    ["last day of a month", "2026-12-26", "2027-01-25", "2026-12-26", "2027-01-26"],
    ["next month of a yearly plan", "2026-12-26", "2027-01-26", "2027-01-26", "2027-02-26"],
    ["last month of a yearly plan", "2026-12-26", "2027-12-25", "2027-11-26", "2027-12-26"],
    ["ten-year grant", "2026-06-14", "2036-06-13", "2036-05-14", "2036-06-14"],
    ["31st, before a short month ends", "2027-01-31", "2027-02-27", "2027-01-31", "2027-02-28"],
    ["31st, in a short month", "2027-01-31", "2027-02-28", "2027-02-28", "2027-03-31"],
    ["31st, back to a long month", "2027-01-31", "2027-03-31", "2027-03-31", "2027-04-30"],
    ["leap day", "2028-02-29", "2029-02-28", "2029-02-28", "2029-03-29"],
    ["start a day ahead of the user", "2026-12-26", "2026-12-25", "2026-11-26", "2026-12-26"],
    ["no start date", undefined, "2026-12-26", "2026-12-01", "2027-01-01"],
  ])("%s", (_name, periodStart, today, start, end) => {
    expect(monthlyScanWindow(periodStart, today)).toEqual({ start, end });
  });

  it("puts every day in exactly one window", () => {
    let previous = monthlyScanWindow("2027-01-31", "2027-01-31");
    for (let day = 1; day <= 1500; day += 1) {
      const today = new Date(Date.UTC(2027, 0, 31 + day)).toISOString().slice(0, 10);
      const window = monthlyScanWindow("2027-01-31", today);
      expect(window.start <= today && today < window.end).toBe(true);
      if (window.start !== previous.start) expect(window.start).toBe(previous.end);
      previous = window;
    }
  });
});
