import type { NutritionistContext } from "./nutritionist-context.js";

/** "Non-veg", "not vegetarian" and similar must not read as a vegetarian diet. */
const NEGATED_DIET = /\b(?:non|not|no)[\s-]*(?:an?\s+)?veg/;

const dietFrom = (context: NutritionistContext): "vegan" | "vegetarian" | undefined => {
  const prefs = (context.userMemory?.dietaryPreferences ?? [])
    .map((p) => p.toLowerCase())
    .filter((p) => !NEGATED_DIET.test(p));
  if (prefs.some((p) => /\bvegan\b/.test(p))) {
    return "vegan";
  }
  if (prefs.some((p) => /\bveg(?:etarian)?\b/.test(p))) {
    return "vegetarian";
  }
  return undefined;
};

const buildDietQualifiedMealPrompt = (context: NutritionistContext): string =>
  `Suggest a high-protein ${dietFrom(context) ?? "Indian"} breakfast`;

export const generateSuggestedPrompts = (context: NutritionistContext): string[] => {
  const prompts: string[] = [];

  const hasSingleMeal = context.today.mealsLogged === 1;

  if (hasSingleMeal) {
    prompts.push("What's good and bad about this meal?");
    prompts.push("How can I make this meal healthier?");
  }

  if (context.today.mealsLogged > 0) {
    if (!prompts.includes("How can I make this meal healthier?")) {
      prompts.push("How can I make this meal healthier?");
    }
    prompts.push("What should I eat for dinner?");
  }

  const proteinG = context.today.totals.proteinG;
  if (context.today.mealsLogged > 0 && proteinG < 30) {
    prompts.push("How's my protein intake?");
  }

  const topFrequent = context.frequentFoods?.[0]?.displayName;
  if (topFrequent && prompts.length < 4) {
    prompts.push(`How can I make ${topFrequent} more balanced?`);
  }

  const weekend = context.trends?.weekdayVsWeekend;
  if (
    weekend &&
    weekend.weekdayTrackedDays >= 2 &&
    weekend.weekendTrackedDays >= 1 &&
    weekend.weekendAvgCalories - weekend.weekdayAvgCalories >= 250 &&
    prompts.length < 4
  ) {
    prompts.push("Why are my weekend calories higher?");
  }

  if (prompts.length < 4) {
    const general = [
      buildDietQualifiedMealPrompt(context),
      "Am I eating enough fiber?",
      "What should I change this week?",
      "How can I improve my meal timing?",
    ];
    for (const p of general) {
      if (prompts.length >= 4) break;
      if (!prompts.includes(p)) prompts.push(p);
    }
  }

  return prompts.slice(0, 4);
};

export const generateFollowUpSuggestions = (
  _aiResponse: string,
  context: NutritionistContext,
): string[] => {
  const suggestions: string[] = [];

  if (context.today.mealsLogged === 1) {
    suggestions.push("Compare this meal to my daily target");
  }

  if (context.today.mealsLogged > 0) {
    const remainingCals = context.today.remaining?.calories ?? 0;
    if (remainingCals > 200) {
      suggestions.push("What should I eat to hit my remaining calories?");
    }
  }

  if ((context.trends?.activeDays ?? 0) >= 5) {
    suggestions.push("What is my biggest macro gap this month?");
  } else if (context.weekSummary.activeDays >= 3) {
    suggestions.push("How's my weekly balance looking?");
  }

  const diet = dietFrom(context);
  suggestions.push(`Suggest healthier ${diet ? `${diet} ` : ""}alternatives for my meals`);

  return suggestions.slice(0, 3);
};
