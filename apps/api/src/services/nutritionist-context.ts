import type { MealSummary, MealItemNutrition } from "@logmyplate/domain";
import type {
  AppRepository,
  ProfileHealthTarget,
  DailyMealAggregate,
  FrequentFoodSummary,
  NutritionTrendsSummary,
  UserNutritionMemory,
} from "../repositories/app-repository.js";
import { macroTargetsFor } from "./health-targets.js";
import { hasNutritionMemory } from "./nutritionist-analytics.js";
import {
  addIsoDays,
  buildRecentCalendarStrip,
  calculateMealStreaks,
  localDateForTimezone,
  weekdayForIsoDate,
} from "./nutritionist-dates.js";

export type NutritionistContext = {
  timezone?: string;
  recentDays?: Array<{ date: string; weekday: string }>;
  profile: {
    ageYears?: number;
    sex?: string;
    heightCm?: number;
    weightKg?: number;
    bmi?: number;
    bmiCategory?: string;
    activityLevel?: string;
    goal?: string;
    dailyCalorieTarget?: number;
    bmrCalories?: number;
  };
  userMemory?: Omit<UserNutritionMemory, "enabled" | "updatedAt">;
  today: {
    date: string;
    dayOfWeek?: string;
    focusMealId?: string;
    isFocusMealOnly?: boolean;
    mealsLogged: number;
    totals: { calories: number; proteinG: number; carbsG: number; fatG: number };
    remaining?: { calories: number; proteinG: number; carbsG: number; fatG: number };
    meals: Array<{
      type: string;
      title: string;
      loggedAt: string;
      items: Array<{
        name: string;
        quantity: number;
        unit: string;
        calories: number;
        proteinG: number;
      }>;
      totals: { calories: number; proteinG: number; carbsG: number; fatG: number };
    }>;
  };
  weekSummary: {
    activeDays: number;
    mealCount: number;
    trackedDayAverage: { calories: number; proteinG: number; carbsG: number; fatG: number };
    dailyBreakdown: Array<{
      date: string;
      mealCount: number;
      totals: { calories: number; proteinG: number; carbsG: number; fatG: number };
    }>;
  };
  trends?: NutritionTrendsSummary;
  frequentFoods?: FrequentFoodSummary[];
  streak: {
    currentDays: number;
    longestDays: number;
  };
};

const toMacroNumbers = (totals: {
  calories?: number;
  proteinG?: number;
  carbsG?: number;
  fatG?: number;
}) => ({
  calories: totals.calories ?? 0,
  proteinG: totals.proteinG ?? 0,
  carbsG: totals.carbsG ?? 0,
  fatG: totals.fatG ?? 0,
});

const mealItemToSummary = (item: MealItemNutrition) => ({
  name: item.displayName,
  quantity: item.portion.quantity,
  unit: item.portion.unit,
  calories: item.nutrition.calories ?? 0,
  proteinG: item.nutrition.proteinG ?? 0,
});

const mealToSummary = (meal: MealSummary) => ({
  type: meal.mealType,
  title: meal.title,
  loggedAt: meal.loggedAt,
  items: (meal.items ?? []).map(mealItemToSummary),
  totals: toMacroNumbers(meal.totals ?? {}),
});

const sumMacros = (meals: MealSummary[]) =>
  meals.reduce(
    (acc, meal) => ({
      calories: acc.calories + (meal.totals?.calories ?? 0),
      proteinG: acc.proteinG + (meal.totals?.proteinG ?? 0),
      carbsG: acc.carbsG + (meal.totals?.carbsG ?? 0),
      fatG: acc.fatG + (meal.totals?.fatG ?? 0),
    }),
    { calories: 0, proteinG: 0, carbsG: 0, fatG: 0 },
  );

const sumDayAggregates = (days: DailyMealAggregate[]) =>
  days
    .filter((d) => d.mealCount > 0)
    .reduce(
      (acc, d) => ({
        calories: acc.calories + (d.totals?.calories ?? 0),
        proteinG: acc.proteinG + (d.totals?.proteinG ?? 0),
        carbsG: acc.carbsG + (d.totals?.carbsG ?? 0),
        fatG: acc.fatG + (d.totals?.fatG ?? 0),
      }),
      { calories: 0, proteinG: 0, carbsG: 0, fatG: 0 },
    );

const dayAggregateToSummary = (d: DailyMealAggregate) => ({
  date: d.date,
  mealCount: d.mealCount,
  totals: toMacroNumbers(d.totals ?? {}),
});

const buildProfile = (healthTarget: ProfileHealthTarget | undefined) => ({
  ageYears: healthTarget?.ageYears,
  sex: healthTarget?.sex,
  heightCm: healthTarget?.heightCm,
  weightKg: healthTarget?.weightKg,
  bmi: healthTarget?.bmi,
  bmiCategory: healthTarget?.bmiCategory,
  activityLevel: healthTarget?.activityLevel,
  goal: healthTarget?.goal,
  dailyCalorieTarget: healthTarget?.dailyCalorieTarget,
  bmrCalories: healthTarget?.bmrCalories,
});

const buildWeekSummary = (
  weekSummary: DailyMealAggregate[],
): NutritionistContext["weekSummary"] => {
  const activeDays = weekSummary.filter((d) => d.mealCount > 0).length;
  const totalMealCount = weekSummary.reduce((acc, d) => acc + d.mealCount, 0);
  const trackedDayTotals = sumDayAggregates(weekSummary);
  const trackedDayAverage =
    activeDays > 0
      ? {
          calories: Math.round(trackedDayTotals.calories / activeDays),
          proteinG: Math.round(trackedDayTotals.proteinG / activeDays),
          carbsG: Math.round(trackedDayTotals.carbsG / activeDays),
          fatG: Math.round(trackedDayTotals.fatG / activeDays),
        }
      : { calories: 0, proteinG: 0, carbsG: 0, fatG: 0 };

  return {
    activeDays,
    mealCount: totalMealCount,
    trackedDayAverage,
    dailyBreakdown: weekSummary.map(dayAggregateToSummary),
  };
};

const computeMacroTargets = (
  healthTarget: ProfileHealthTarget | undefined,
): { calories: number; proteinG: number; carbsG: number; fatG: number } | undefined => {
  if (!healthTarget) return undefined;
  const calories = healthTarget.dailyCalorieTarget ?? 0;
  if (calories <= 0) {
    return { calories: 0, proteinG: 0, carbsG: 0, fatG: 0 };
  }

  try {
    const macroTargets = macroTargetsFor({
      heightCm: healthTarget.heightCm,
      weightKg: healthTarget.weightKg,
      ageYears: healthTarget.ageYears,
      sex: healthTarget.sex,
      activityLevel: healthTarget.activityLevel,
      goal: healthTarget.goal,
      customMacroSplit: healthTarget.customMacroSplit,
    });
    return {
      calories,
      proteinG: Math.round((calories * (macroTargets.centers.proteinPct / 100)) / 4),
      carbsG: Math.round((calories * (macroTargets.centers.carbsPct / 100)) / 4),
      fatG: Math.round((calories * (macroTargets.centers.fatPct / 100)) / 9),
    };
  } catch {
    return { calories, proteinG: 0, carbsG: 0, fatG: 0 };
  }
};

export const assembleNutritionistContext = async (
  repository: AppRepository,
  healthTarget: ProfileHealthTarget | undefined,
  timezone: string,
  focusMealId?: string,
  now = new Date(),
): Promise<NutritionistContext> => {
  const effectiveTimezone = timezone || "Asia/Kolkata";
  const today = localDateForTimezone(now, effectiveTimezone);
  const sevenDaysAgo = addIsoDays(today, -7);
  // Trends cover the 30 completed days before today: a part-logged today would
  // understate averages and target adherence.
  const trendsFrom = addIsoDays(today, -30);
  const trendsTo = addIsoDays(today, -1);

  const [todayMeals, weekSummary, mealDates, memory, trends, frequentFoods, focusMeal] =
    await Promise.all([
      repository.listMeals({ fromDate: today, toDate: today }),
      repository.summarizeMealsByDate({ fromDate: sevenDaysAgo, toDate: today }),
      repository.listMealDates(),
      repository.getUserNutritionMemory(),
      repository.getNutritionTrends({
        fromDate: trendsFrom,
        toDate: trendsTo,
        dailyCalorieTarget: healthTarget?.dailyCalorieTarget,
      }),
      repository.getFrequentFoods({ days: 30, limit: 12, now }),
      focusMealId ? repository.getMeal(focusMealId) : Promise.resolve(undefined),
    ]);

  const streak = calculateMealStreaks(mealDates, effectiveTimezone, now);
  const recentDays = buildRecentCalendarStrip(today, 14);
  const formattedMemory =
    memory.enabled && hasNutritionMemory(memory)
      ? {
          dietaryPreferences: memory.dietaryPreferences,
          allergies: memory.allergies,
          dislikedFoods: memory.dislikedFoods,
          coachingNotes: memory.coachingNotes,
        }
      : undefined;
  const sharedContext = {
    timezone: effectiveTimezone,
    recentDays,
    profile: buildProfile(healthTarget),
    ...(formattedMemory ? { userMemory: formattedMemory } : {}),
    weekSummary: buildWeekSummary(weekSummary),
    ...(trends.activeDays > 0 ? { trends } : {}),
    ...(frequentFoods.length > 0 ? { frequentFoods } : {}),
    streak,
  };

  if (focusMealId && focusMeal) {
    const summary = mealToSummary(focusMeal);
    return {
      ...sharedContext,
      today: {
        date: today,
        dayOfWeek: weekdayForIsoDate(today),
        focusMealId,
        isFocusMealOnly: true,
        mealsLogged: 1,
        totals: summary.totals,
        meals: [summary],
      },
    };
  }

  const todayTotals = sumMacros(todayMeals);
  const target = computeMacroTargets(healthTarget);
  const remaining = target
    ? {
        calories: Math.max(0, target.calories - todayTotals.calories),
        proteinG: Math.max(0, target.proteinG - todayTotals.proteinG),
        carbsG: Math.max(0, target.carbsG - todayTotals.carbsG),
        fatG: Math.max(0, target.fatG - todayTotals.fatG),
      }
    : undefined;

  return {
    ...sharedContext,
    today: {
      date: today,
      dayOfWeek: weekdayForIsoDate(today),
      mealsLogged: todayMeals.length,
      totals: todayTotals,
      remaining,
      meals: todayMeals.map(mealToSummary),
    },
  };
};
