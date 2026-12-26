import type { MealSummary } from "@logmyplate/domain";
import {
  NUTRITION_MEMORY_MAX_ENTRIES,
  NUTRITION_MEMORY_MAX_ENTRY_LENGTH,
  NUTRITION_MEMORY_MAX_NEW_ENTRIES,
  type NutritionMemoryCategory,
  type NutritionMemoryEntry,
} from "@logmyplate/contracts";
import type {
  AddNutritionMemoryEntriesResult,
  NutritionTrendsSummary,
  UpsertUserNutritionMemoryInput,
  UserNutritionMemory,
} from "../repositories/app-repository.js";

export type DailyMealTypeBucket = {
  localDate: string;
  mealType: MealSummary["mealType"];
  mealCount: number;
  calories: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  fiberG: number;
};

export const emptyNutritionMemory = (): UserNutritionMemory => ({
  enabled: true,
  dietaryPreferences: [],
  allergies: [],
  dislikedFoods: [],
  coachingNotes: [],
});

export const sanitizeMemoryList = (
  values: readonly string[] | undefined,
  maxEntries = NUTRITION_MEMORY_MAX_ENTRIES,
): string[] => {
  if (!values) return [];
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of values) {
    const trimmed = raw.replace(/\s+/g, " ").trim().slice(0, NUTRITION_MEMORY_MAX_ENTRY_LENGTH);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(trimmed);
    if (cleaned.length >= maxEntries) break;
  }
  return cleaned;
};

/**
 * Combines an anonymous profile's memory with the account it is linked to.
 * Uncapped on purpose: dropping an allergy to fit the entry limit is unsafe.
 */
export const mergeNutritionMemory = (
  target: UserNutritionMemory,
  source: UserNutritionMemory,
): Omit<UserNutritionMemory, "updatedAt"> => {
  const union = (a: string[], b: string[]) => sanitizeMemoryList([...a, ...b], Infinity);
  return {
    // Off on either side stays off: linking must not undo a privacy choice.
    enabled: target.enabled && source.enabled,
    dietaryPreferences: union(target.dietaryPreferences, source.dietaryPreferences),
    allergies: union(target.allergies, source.allergies),
    dislikedFoods: union(target.dislikedFoods, source.dislikedFoods),
    coachingNotes: union(target.coachingNotes, source.coachingNotes),
  };
};

export const applyNutritionMemoryUpdate = (
  current: UserNutritionMemory,
  input: UpsertUserNutritionMemoryInput,
): UserNutritionMemory => {
  const list = (next: string[] | undefined, existing: string[]) =>
    next === undefined ? existing : sanitizeMemoryList(next);
  return {
    enabled: input.enabled ?? current.enabled,
    dietaryPreferences: list(input.dietaryPreferences, current.dietaryPreferences),
    allergies: list(input.allergies, current.allergies),
    dislikedFoods: list(input.dislikedFoods, current.dislikedFoods),
    coachingNotes: list(input.coachingNotes, current.coachingNotes),
  };
};

const MEMORY_LIST_BY_CATEGORY = {
  dietary_preference: "dietaryPreferences",
  allergy: "allergies",
  disliked_food: "dislikedFoods",
  coaching_note: "coachingNotes",
} as const satisfies Record<NutritionMemoryCategory, keyof UserNutritionMemory>;

export const isInNutritionMemory = (
  memory: UserNutritionMemory,
  entry: NutritionMemoryEntry,
): boolean => {
  const [value] = sanitizeMemoryList([entry.value]);
  return memory[MEMORY_LIST_BY_CATEGORY[entry.category]].some(
    (existing) => existing.toLowerCase() === value?.toLowerCase(),
  );
};

export const addEntriesToNutritionMemory = (
  current: UserNutritionMemory,
  entries: readonly NutritionMemoryEntry[],
): AddNutritionMemoryEntriesResult => {
  const memory: UserNutritionMemory = {
    ...current,
    dietaryPreferences: [...current.dietaryPreferences],
    allergies: [...current.allergies],
    dislikedFoods: [...current.dislikedFoods],
    coachingNotes: [...current.coachingNotes],
  };
  const added: NutritionMemoryEntry[] = [];
  const rejected: NutritionMemoryEntry[] = [];

  for (const entry of entries) {
    const [value] = sanitizeMemoryList([entry.value]);
    if (!value || isInNutritionMemory(memory, entry)) continue;
    const list = memory[MEMORY_LIST_BY_CATEGORY[entry.category]];
    if (list.length >= NUTRITION_MEMORY_MAX_NEW_ENTRIES) {
      rejected.push(entry);
      continue;
    }
    list.push(value);
    added.push({ category: entry.category, value });
  }
  return { memory, added, rejected };
};

export const hasNutritionMemory = (memory: UserNutritionMemory | undefined): boolean =>
  Boolean(
    memory &&
    (memory.dietaryPreferences.length > 0 ||
      memory.allergies.length > 0 ||
      memory.dislikedFoods.length > 0 ||
      memory.coachingNotes.length > 0),
  );

export const buildNutritionTrendsFromBuckets = (input: {
  fromDate: string;
  toDate: string;
  dailyCalorieTarget?: number;
  buckets: DailyMealTypeBucket[];
}): NutritionTrendsSummary => {
  if (input.buckets.length === 0) {
    return {
      fromDate: input.fromDate,
      toDate: input.toDate,
      activeDays: 0,
      totalMeals: 0,
      averagesPerTrackedDay: { calories: 0, proteinG: 0, carbsG: 0, fatG: 0, fiberG: 0 },
      weekdayVsWeekend: {
        weekdayTrackedDays: 0,
        weekdayAvgCalories: 0,
        weekendTrackedDays: 0,
        weekendAvgCalories: 0,
      },
      mealTypeBreakdown: [],
    };
  }

  const dailyTotals = new Map<
    string,
    { calories: number; proteinG: number; carbsG: number; fatG: number; fiberG: number }
  >();
  const byMealType = new Map<
    MealSummary["mealType"],
    { mealCount: number; totalCalories: number }
  >();

  let totalMeals = 0;
  let grandTotalCalories = 0;

  for (const bucket of input.buckets) {
    totalMeals += bucket.mealCount;
    grandTotalCalories += bucket.calories;

    const day = dailyTotals.get(bucket.localDate) ?? {
      calories: 0,
      proteinG: 0,
      carbsG: 0,
      fatG: 0,
      fiberG: 0,
    };
    day.calories += bucket.calories;
    day.proteinG += bucket.proteinG;
    day.carbsG += bucket.carbsG;
    day.fatG += bucket.fatG;
    day.fiberG += bucket.fiberG;
    dailyTotals.set(bucket.localDate, day);

    const mt = byMealType.get(bucket.mealType) ?? { mealCount: 0, totalCalories: 0 };
    mt.mealCount += bucket.mealCount;
    mt.totalCalories += bucket.calories;
    byMealType.set(bucket.mealType, mt);
  }

  const activeDays = dailyTotals.size;
  let totalCalories = 0;
  let totalProteinG = 0;
  let totalCarbsG = 0;
  let totalFatG = 0;
  let totalFiberG = 0;
  let weekdayTrackedDays = 0;
  let weekdayCalories = 0;
  let weekendTrackedDays = 0;
  let weekendCalories = 0;
  let adherentDays = 0;

  const target = input.dailyCalorieTarget;
  for (const [date, totals] of dailyTotals) {
    totalCalories += totals.calories;
    totalProteinG += totals.proteinG;
    totalCarbsG += totals.carbsG;
    totalFatG += totals.fatG;
    totalFiberG += totals.fiberG;

    const utcDay = new Date(`${date}T00:00:00.000Z`).getUTCDay();
    if (utcDay === 0 || utcDay === 6) {
      weekendTrackedDays += 1;
      weekendCalories += totals.calories;
    } else {
      weekdayTrackedDays += 1;
      weekdayCalories += totals.calories;
    }

    if (
      target &&
      target > 0 &&
      totals.calories >= target * 0.85 &&
      totals.calories <= target * 1.15
    ) {
      adherentDays += 1;
    }
  }

  return {
    fromDate: input.fromDate,
    toDate: input.toDate,
    activeDays,
    totalMeals,
    averagesPerTrackedDay: {
      calories: Math.round(totalCalories / activeDays),
      proteinG: Number((totalProteinG / activeDays).toFixed(1)),
      carbsG: Number((totalCarbsG / activeDays).toFixed(1)),
      fatG: Number((totalFatG / activeDays).toFixed(1)),
      fiberG: Number((totalFiberG / activeDays).toFixed(1)),
    },
    calorieTargetAdherencePct:
      target && target > 0 ? Math.round((adherentDays / activeDays) * 100) : undefined,
    weekdayVsWeekend: {
      weekdayTrackedDays,
      weekdayAvgCalories:
        weekdayTrackedDays > 0 ? Math.round(weekdayCalories / weekdayTrackedDays) : 0,
      weekendTrackedDays,
      weekendAvgCalories:
        weekendTrackedDays > 0 ? Math.round(weekendCalories / weekendTrackedDays) : 0,
    },
    mealTypeBreakdown: [...byMealType.entries()]
      .sort(([, a], [, b]) => b.totalCalories - a.totalCalories)
      .map(([mealType, stats]) => ({
        mealType,
        mealCount: stats.mealCount,
        avgCalories: Math.round(stats.totalCalories / stats.mealCount),
        calorieSharePct:
          grandTotalCalories > 0 ? Math.round((stats.totalCalories / grandTotalCalories) * 100) : 0,
      })),
  };
};
