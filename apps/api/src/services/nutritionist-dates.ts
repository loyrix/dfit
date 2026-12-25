const DAY_MS = 24 * 60 * 60 * 1000;

export const MAX_NUTRITIONIST_RANGE_DAYS = 90;

const MAX_DAYS_AGO = 3_650;

export const DATE_RANGE_PRESETS = [
  "today",
  "yesterday",
  "this_week",
  "last_week",
  "last_7_days",
  "last_30_days",
  "last_90_days",
  "this_month",
  "last_month",
] as const;

export type DateRangePreset = (typeof DATE_RANGE_PRESETS)[number];

export type ResolveDateRangeInput = {
  preset?: DateRangePreset;
  daysAgoStart?: number;
  daysAgoEnd?: number;
  fromDate?: string;
  toDate?: string;
};

export type ResolvedDateRange = {
  fromDate: string;
  toDate: string;
  label: string;
  clamped: boolean;
};

export class NutritionistDateRangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NutritionistDateRangeError";
  }
}

export const localDateForTimezone = (date: Date, timezone?: string): string => {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const year = parts.find((part) => part.type === "year")?.value;
    const month = parts.find((part) => part.type === "month")?.value;
    const day = parts.find((part) => part.type === "day")?.value;
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    // Fall back to UTC when a legacy client sends an invalid timezone string.
  }
  return date.toISOString().slice(0, 10);
};

export const isValidIsoDate = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

export const addIsoDays = (date: string, days: number): string => {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Date(parsed.getTime() + days * DAY_MS).toISOString().slice(0, 10);
};

export const weekdayForIsoDate = (isoDate: string): string => {
  const parsed = new Date(`${isoDate}T00:00:00.000Z`);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "long",
  }).format(parsed);
};

export const shortWeekdayForIsoDate = (isoDate: string): string => {
  const parsed = new Date(`${isoDate}T00:00:00.000Z`);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    weekday: "short",
  }).format(parsed);
};

/**
 * Returns `[today, yesterday, ...]` for the past `days` local calendar dates
 * so the model can look up recent day names without counting on its fingers.
 */
export const buildRecentCalendarStrip = (
  todayIso: string,
  days = 14,
): Array<{ date: string; weekday: string }> => {
  const strip: Array<{ date: string; weekday: string }> = [];
  for (let offset = 0; offset < days; offset += 1) {
    const date = addIsoDays(todayIso, -offset);
    strip.push({ date, weekday: shortWeekdayForIsoDate(date) });
  }
  return strip;
};

export const countCurrentStreak = (
  mealDates: Set<string>,
  today: string,
  todayLogged: boolean,
): number => {
  let cursor = todayLogged ? today : addIsoDays(today, -1);
  let streak = 0;

  while (mealDates.has(cursor)) {
    streak += 1;
    cursor = addIsoDays(cursor, -1);
  }

  return streak;
};

export const countLongestStreak = (sortedUniqueMealDates: string[]): number => {
  let longest = 0;
  let current = 0;
  let previous: string | undefined;

  for (const mealDate of sortedUniqueMealDates) {
    if (!previous || mealDate === addIsoDays(previous, 1)) {
      current += 1;
    } else {
      current = 1;
    }
    longest = Math.max(longest, current);
    previous = mealDate;
  }

  return longest;
};

export const calculateMealStreaks = (
  mealDates: string[],
  timezone: string,
  now = new Date(),
): { currentDays: number; longestDays: number } => {
  const uniqueDates = new Set(mealDates);
  const sortedDates = [...uniqueDates].sort();
  const today = localDateForTimezone(now, timezone);
  return {
    currentDays: countCurrentStreak(uniqueDates, today, uniqueDates.has(today)),
    longestDays: countLongestStreak(sortedDates),
  };
};

const isoDayOfWeek = (isoDate: string): number => {
  const day = new Date(`${isoDate}T00:00:00.000Z`).getUTCDay();
  return day === 0 ? 7 : day; // Monday = 1 .. Sunday = 7
};

const diffDaysInclusive = (fromDate: string, toDate: string): number => {
  const fromMs = Date.parse(`${fromDate}T00:00:00.000Z`);
  const toMs = Date.parse(`${toDate}T00:00:00.000Z`);
  return Math.floor((toMs - fromMs) / DAY_MS) + 1;
};

const formatRangeLabel = (fromDate: string, toDate: string): string => {
  const fromLabel = `${fromDate} (${shortWeekdayForIsoDate(fromDate)})`;
  if (fromDate === toDate) return fromLabel;
  return `${fromLabel} to ${toDate} (${shortWeekdayForIsoDate(toDate)})`;
};

/**
 * Resolves presets, integer day offsets, or explicit ISO dates deterministically
 * in `timezone`, clamping future dates and spans > 90 days.
 */
export const resolveNutritionistDateRange = (
  input: ResolveDateRangeInput,
  timezone: string,
  now = new Date(),
): ResolvedDateRange => {
  const today = localDateForTimezone(now, timezone);
  let fromDate: string;
  let toDate: string;
  let clamped = false;

  if (input.preset) {
    switch (input.preset) {
      case "today":
        fromDate = today;
        toDate = today;
        break;
      case "yesterday": {
        const yesterday = addIsoDays(today, -1);
        fromDate = yesterday;
        toDate = yesterday;
        break;
      }
      case "this_week":
        fromDate = addIsoDays(today, -(isoDayOfWeek(today) - 1));
        toDate = today;
        break;
      case "last_week": {
        const thisMonday = addIsoDays(today, -(isoDayOfWeek(today) - 1));
        fromDate = addIsoDays(thisMonday, -7);
        toDate = addIsoDays(thisMonday, -1);
        break;
      }
      case "last_7_days":
        fromDate = addIsoDays(today, -6);
        toDate = today;
        break;
      case "last_30_days":
        fromDate = addIsoDays(today, -29);
        toDate = today;
        break;
      case "this_month":
        fromDate = `${today.slice(0, 7)}-01`;
        toDate = today;
        break;
      case "last_90_days":
        fromDate = addIsoDays(today, -89);
        toDate = today;
        break;
      case "last_month":
        toDate = addIsoDays(`${today.slice(0, 7)}-01`, -1);
        fromDate = `${toDate.slice(0, 7)}-01`;
        break;
      default:
        // The preset comes from model output, so the type alone proves nothing.
        throw new NutritionistDateRangeError(
          `Unknown preset. Use one of: ${DATE_RANGE_PRESETS.join(", ")}.`,
        );
    }
  } else if (input.daysAgoStart !== undefined || input.daysAgoEnd !== undefined) {
    const startOffset = input.daysAgoStart ?? input.daysAgoEnd!;
    const endOffset = input.daysAgoEnd ?? input.daysAgoStart!;
    if (
      !Number.isInteger(startOffset) ||
      !Number.isInteger(endOffset) ||
      startOffset < 0 ||
      endOffset < 0 ||
      startOffset > MAX_DAYS_AGO ||
      endOffset > MAX_DAYS_AGO
    ) {
      throw new NutritionistDateRangeError(
        `daysAgoStart and daysAgoEnd must be whole numbers from 0 to ${MAX_DAYS_AGO}.`,
      );
    }
    const olderOffset = Math.max(startOffset, endOffset);
    const newerOffset = Math.min(startOffset, endOffset);
    fromDate = addIsoDays(today, -olderOffset);
    toDate = addIsoDays(today, -newerOffset);
  } else if (input.fromDate || input.toDate) {
    const rawFrom = input.fromDate ?? input.toDate!;
    const rawTo = input.toDate ?? input.fromDate!;
    if (!isValidIsoDate(rawFrom) || !isValidIsoDate(rawTo)) {
      throw new NutritionistDateRangeError(
        "Dates must be valid calendar dates in YYYY-MM-DD format.",
      );
    }
    if (rawFrom > rawTo) {
      throw new NutritionistDateRangeError("fromDate must not be after toDate.");
    }
    fromDate = rawFrom;
    toDate = rawTo;
  } else {
    fromDate = today;
    toDate = today;
  }

  if (toDate > today) {
    toDate = today;
    clamped = true;
  }
  if (fromDate > today) {
    fromDate = today;
    clamped = true;
  }

  if (diffDaysInclusive(fromDate, toDate) > MAX_NUTRITIONIST_RANGE_DAYS) {
    fromDate = addIsoDays(toDate, -(MAX_NUTRITIONIST_RANGE_DAYS - 1));
    clamped = true;
  }

  return {
    fromDate,
    toDate,
    label: formatRangeLabel(fromDate, toDate),
    clamped,
  };
};
