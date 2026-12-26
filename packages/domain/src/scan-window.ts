export type MonthlyScanWindow = {
  /** First date counted, as YYYY-MM-DD. */
  start: string;
  /** First date of the next window, so not counted in this one. */
  end: string;
};

const addMonths = (date: string, months: number): string => {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, lastDay)))
    .toISOString()
    .slice(0, 10);
};

/**
 * The month that `today` falls in for the premium scan limit.
 *
 * The limit is monthly on every plan, but a billing period can be a quarter, a
 * year or longer, so it cannot be the window. Months run from the day the
 * billing period started (the 31st becomes the last day of a shorter month), or
 * are calendar months for grants without a start date.
 *
 * Both dates are the user's local dates, the same as recorded scans.
 */
export const monthlyScanWindow = (
  periodStart: string | undefined,
  today: string,
): MonthlyScanWindow => {
  const anchor = periodStart ?? `${today.slice(0, 7)}-01`;
  const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
  let months = monthIndex(today) - monthIndex(anchor);
  // Always counted from the anchor, so a short month does not shift later ones.
  if (addMonths(anchor, months) > today) months -= 1;
  return { start: addMonths(anchor, months), end: addMonths(anchor, months + 1) };
};
