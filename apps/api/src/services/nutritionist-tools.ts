import type { AppRepository } from "../repositories/app-repository.js";
import type { ChatToolDeclaration } from "./chat-ai-provider.js";
import {
  DATE_RANGE_PRESETS,
  NutritionistDateRangeError,
  addIsoDays,
  localDateForTimezone,
  resolveNutritionistDateRange,
  weekdayForIsoDate,
  type DateRangePreset,
  type ResolveDateRangeInput,
} from "./nutritionist-dates.js";

export const NUTRITIONIST_READ_TOOLS: ChatToolDeclaration[] = [
  {
    name: "get_meals_by_date_range",
    description:
      "Fetch detailed logged meals and food items for a date range in the user's local timezone. Prefer preset or daysAgoStart/daysAgoEnd for relative dates.",
    parameters: {
      type: "OBJECT",
      properties: {
        preset: {
          type: "STRING",
          description: "Named relative date window resolved in the user's timezone.",
          enum: [...DATE_RANGE_PRESETS],
        },
        daysAgoStart: {
          type: "INTEGER",
          description: "Start offset in days ago (0 = today, 1 = yesterday).",
        },
        daysAgoEnd: {
          type: "INTEGER",
          description: "End offset in days ago (0 = today, 1 = yesterday).",
        },
        fromDate: {
          type: "STRING",
          description: "Explicit start date in YYYY-MM-DD format.",
        },
        toDate: {
          type: "STRING",
          description: "Explicit end date in YYYY-MM-DD format.",
        },
        limit: {
          type: "INTEGER",
          description: "Maximum number of meals to return (1-30, default 20).",
        },
      },
    },
  },
  {
    name: "get_nutrition_summary",
    description:
      "Fetch daily calorie/macro totals and trend analytics (averages, target adherence %, weekday vs weekend split, meal-type breakdown) for a local date range. For multi-day ranges that reach today, trends cover completed days only; dailyBreakdown still includes today.",
    parameters: {
      type: "OBJECT",
      properties: {
        preset: {
          type: "STRING",
          description: "Named relative date window resolved in the user's timezone.",
          enum: [...DATE_RANGE_PRESETS],
        },
        daysAgoStart: { type: "INTEGER" },
        daysAgoEnd: { type: "INTEGER" },
        fromDate: { type: "STRING" },
        toDate: { type: "STRING" },
      },
    },
  },
  {
    name: "search_food_history",
    description:
      "Search the user's logged meal titles and food items by keyword within a bounded local date range (defaults to last_90_days, max 90 days per search). If nothing matches, say which dates were searched rather than that the food was never logged.",
    parameters: {
      type: "OBJECT",
      properties: {
        query: {
          type: "STRING",
          description: "Food or meal keyword to search (e.g. 'paneer', 'oats', 'biryani').",
        },
        preset: {
          type: "STRING",
          enum: [...DATE_RANGE_PRESETS],
        },
        daysAgoStart: { type: "INTEGER" },
        daysAgoEnd: { type: "INTEGER" },
        fromDate: { type: "STRING" },
        toDate: { type: "STRING" },
        limit: {
          type: "INTEGER",
          description: "Maximum matching meals to return (1-20, default 10).",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "get_today_meals",
    description:
      "Fetch a live refresh of all meals logged today in the user's timezone (use if the user logged/edited meals mid-session or if chat started from a single focusMealId).",
    // No `parameters`: Gemini can reject an OBJECT schema with empty properties,
    // and the declarations go out with every chat message.
  },
];

const optionalString = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;

const optionalInt = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined;

/**
 * Day offsets arrive from the model. Accept whole numbers sent as text, and
 * reject anything else instead of dropping it: a dropped offset would silently
 * answer about today.
 */
const optionalDayOffset = (value: unknown): number | undefined => {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = typeof value === "string" && /^\s*\d+\s*$/.test(value) ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isInteger(parsed)) {
    throw new NutritionistDateRangeError("daysAgoStart and daysAgoEnd must be whole numbers.");
  }
  return parsed;
};

/** Callers fetch one row past `limit`, so a cut-off list is reported as such. */
const takePage = <T>(rows: T[], limit: number): { page: T[]; hasMore: boolean } => ({
  page: rows.slice(0, limit),
  hasMore: rows.length > limit,
});

const clampInt = (
  value: number | undefined,
  min: number,
  max: number,
  fallback: number,
): number => {
  if (value === undefined) return fallback;
  return Math.max(min, Math.min(max, value));
};

const extractRangeInput = (args: Record<string, unknown>): ResolveDateRangeInput => ({
  preset: optionalString(args.preset) as DateRangePreset | undefined,
  daysAgoStart: optionalDayOffset(args.daysAgoStart),
  daysAgoEnd: optionalDayOffset(args.daysAgoEnd),
  fromDate: optionalString(args.fromDate),
  toDate: optionalString(args.toDate),
});

const compactMeal = (
  meal: Awaited<ReturnType<AppRepository["listMeals"]>>[number],
  timezone: string,
) => ({
  date: localDateForTimezone(new Date(meal.loggedAt), timezone),
  mealType: meal.mealType,
  title: meal.title,
  loggedAt: meal.loggedAt,
  totals: {
    calories: Math.round(meal.totals.calories ?? 0),
    proteinG: Number((meal.totals.proteinG ?? 0).toFixed(1)),
    carbsG: Number((meal.totals.carbsG ?? 0).toFixed(1)),
    fatG: Number((meal.totals.fatG ?? 0).toFixed(1)),
  },
  items: (meal.items ?? []).map((item) => ({
    name: item.displayName,
    quantity: item.portion.quantity,
    unit: item.portion.unit,
    calories: Math.round(item.nutrition.calories ?? 0),
    proteinG: Number((item.nutrition.proteinG ?? 0).toFixed(1)),
  })),
});

export type ExecuteNutritionistToolInput = {
  name: string;
  args: Record<string, unknown>;
  repository: AppRepository;
  timezone: string;
  dailyCalorieTarget?: number;
  now?: Date;
};

export const executeNutritionistTool = async (
  input: ExecuteNutritionistToolInput,
): Promise<Record<string, unknown>> => {
  const now = input.now ?? new Date();
  const timezone = input.timezone || "Asia/Kolkata";

  try {
    switch (input.name) {
      case "get_meals_by_date_range": {
        const range = resolveNutritionistDateRange(extractRangeInput(input.args), timezone, now);
        const limit = clampInt(optionalInt(input.args.limit), 1, 30, 20);
        const { page: meals, hasMore } = takePage(
          await input.repository.listMeals({
            fromDate: range.fromDate,
            toDate: range.toDate,
            limit: limit + 1,
          }),
          limit,
        );
        return {
          resolvedRange: range.label,
          fromDate: range.fromDate,
          toDate: range.toDate,
          clamped: range.clamped,
          count: meals.length,
          hasMore,
          meals: meals.map((meal) => compactMeal(meal, timezone)),
        };
      }

      case "get_nutrition_summary": {
        const range = resolveNutritionistDateRange(extractRangeInput(input.args), timezone, now);
        const today = localDateForTimezone(now, timezone);
        // A part-logged today would drag averages and target adherence down.
        const excludeToday = range.toDate === today && range.fromDate < today;
        const [dailyBreakdown, trends] = await Promise.all([
          input.repository.summarizeMealsByDate({
            fromDate: range.fromDate,
            toDate: range.toDate,
          }),
          input.repository.getNutritionTrends({
            fromDate: range.fromDate,
            toDate: excludeToday ? addIsoDays(today, -1) : range.toDate,
            dailyCalorieTarget: input.dailyCalorieTarget,
          }),
        ]);
        return {
          resolvedRange: range.label,
          fromDate: range.fromDate,
          toDate: range.toDate,
          clamped: range.clamped,
          trendsExcludeToday: excludeToday,
          trends,
          dailyBreakdown,
        };
      }

      case "search_food_history": {
        const query = optionalString(input.args.query);
        if (!query) {
          return { error: "query must be a non-empty food or meal keyword." };
        }
        const rawRange = extractRangeInput(input.args);
        const hasAnyDateBound =
          rawRange.preset !== undefined ||
          rawRange.daysAgoStart !== undefined ||
          rawRange.daysAgoEnd !== undefined ||
          rawRange.fromDate !== undefined ||
          rawRange.toDate !== undefined;
        const range = resolveNutritionistDateRange(
          hasAnyDateBound ? rawRange : { preset: "last_90_days" },
          timezone,
          now,
        );
        const limit = clampInt(optionalInt(input.args.limit), 1, 20, 10);
        const { page: matches, hasMore } = takePage(
          await input.repository.searchMealHistory({
            query,
            fromDate: range.fromDate,
            toDate: range.toDate,
            limit: limit + 1,
          }),
          limit,
        );
        return {
          query,
          resolvedRange: range.label,
          fromDate: range.fromDate,
          toDate: range.toDate,
          clamped: range.clamped,
          count: matches.length,
          hasMore,
          matches: matches.map((meal) => compactMeal(meal, timezone)),
        };
      }

      case "get_today_meals": {
        const today = localDateForTimezone(now, timezone);
        const meals = await input.repository.listMeals({
          fromDate: today,
          toDate: today,
          limit: 50,
        });
        const totals = meals.reduce(
          (acc, meal) => ({
            calories: acc.calories + Math.round(meal.totals.calories ?? 0),
            proteinG: Number((acc.proteinG + (meal.totals.proteinG ?? 0)).toFixed(1)),
            carbsG: Number((acc.carbsG + (meal.totals.carbsG ?? 0)).toFixed(1)),
            fatG: Number((acc.fatG + (meal.totals.fatG ?? 0)).toFixed(1)),
          }),
          { calories: 0, proteinG: 0, carbsG: 0, fatG: 0 },
        );
        return {
          date: today,
          dayOfWeek: weekdayForIsoDate(today),
          mealsLogged: meals.length,
          totals,
          meals: meals.map((meal) => compactMeal(meal, timezone)),
        };
      }

      default:
        return { error: `Unknown tool: ${input.name}` };
    }
  } catch (error) {
    if (error instanceof NutritionistDateRangeError) {
      return { error: error.message };
    }
    throw error;
  }
};
