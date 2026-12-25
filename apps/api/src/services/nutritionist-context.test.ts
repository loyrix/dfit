import { describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import type { ProfileHealthTarget } from "../repositories/app-repository.js";
import { InMemoryStore } from "../repositories/in-memory-store.js";
import { calculateHealthTarget } from "./health-targets.js";
import { MockChatAiProvider } from "./mock-chat-ai-provider.js";
import { assembleNutritionistContext } from "./nutritionist-context.js";
import {
  generateFollowUpSuggestions,
  generateSuggestedPrompts,
} from "./nutritionist-suggested-prompts.js";
import { buildNutritionistSystemPrompt } from "./nutritionist-system-prompt.js";
import { buildNutritionistWelcome } from "./nutritionist-welcome.js";

const sampleMeal = (input: {
  profileId?: string;
  mealType: "breakfast" | "lunch" | "dinner" | "snack";
  title: string;
  loggedAt: string;
  displayName: string;
  calories: number;
  proteinG: number;
  carbsG?: number;
  fatG?: number;
  fiberG?: number;
}) => ({
  profileId: input.profileId,
  mealType: input.mealType,
  title: input.title,
  loggedAt: input.loggedAt,
  items: [
    {
      displayName: input.displayName,
      portion: { quantity: 1, unit: "serving" as const, grams: 200 },
      nutrition: {
        calories: input.calories,
        proteinG: input.proteinG,
        carbsG: input.carbsG ?? 30,
        fatG: input.fatG ?? 10,
        fiberG: input.fiberG ?? 4,
      },
    },
  ],
});

describe("Nutritionist repository analytics, search, memory, and timezone parity", () => {
  it("aligns InMemoryStore meal dates with profile timezone around midnight", async () => {
    const repository = new InMemoryStore();
    // 2026-06-14T20:00:00.000Z is 2026-06-15 01:30 in default Asia/Kolkata timezone
    await repository.createMeal(
      sampleMeal({
        mealType: "snack",
        title: "Late night yogurt",
        loggedAt: "2026-06-14T20:00:00.000Z",
        displayName: "Greek Yogurt",
        calories: 150,
        proteinG: 14,
      }),
    );

    const june14 = await repository.listMeals({ fromDate: "2026-06-14", toDate: "2026-06-14" });
    const june15 = await repository.listMeals({ fromDate: "2026-06-15", toDate: "2026-06-15" });
    const dates = await repository.listMealDates();

    expect(june14).toHaveLength(0);
    expect(june15).toHaveLength(1);
    expect(dates).toEqual(["2026-06-15"]);
  });

  it("computes trends, frequent foods, search history, and memory with strict profile isolation", async () => {
    const repository = new InMemoryStore();

    // Monday, Tuesday, Saturday in Asia/Kolkata
    await repository.createMeal(
      sampleMeal({
        mealType: "breakfast",
        title: "Paneer Bhurji",
        loggedAt: "2026-06-15T04:00:00.000Z",
        displayName: "Paneer Bhurji",
        calories: 450,
        proteinG: 26,
      }),
    );
    await repository.createMeal(
      sampleMeal({
        mealType: "dinner",
        title: "Dal Tadka",
        loggedAt: "2026-06-15T14:30:00.000Z",
        displayName: "Dal Tadka",
        calories: 1350,
        proteinG: 40,
      }),
    );
    await repository.createMeal(
      sampleMeal({
        mealType: "breakfast",
        title: "Paneer Wrap",
        loggedAt: "2026-06-16T04:00:00.000Z",
        displayName: "Paneer Bhurji",
        calories: 1700,
        proteinG: 50,
      }),
    );
    await repository.createMeal(
      sampleMeal({
        mealType: "dinner",
        title: "Weekend Feast",
        loggedAt: "2026-06-20T14:00:00.000Z",
        displayName: "Biryani",
        calories: 2400,
        proteinG: 65,
      }),
    );
    // Meal belonging to a different profile must be ignored by all queries.
    await repository.createMeal(
      sampleMeal({
        profileId: "other_profile",
        mealType: "lunch",
        title: "Paneer Secret",
        loggedAt: "2026-06-17T08:00:00.000Z",
        displayName: "Paneer Tikka",
        calories: 900,
        proteinG: 45,
      }),
    );

    const trends = await repository.getNutritionTrends({
      fromDate: "2026-06-15",
      toDate: "2026-06-20",
      dailyCalorieTarget: 1800,
    });

    expect(trends.activeDays).toBe(3);
    expect(trends.totalMeals).toBe(4);
    expect(trends.calorieTargetAdherencePct).toBe(67);
    expect(trends.weekdayVsWeekend).toEqual({
      weekdayTrackedDays: 2,
      weekdayAvgCalories: 1750,
      weekendTrackedDays: 1,
      weekendAvgCalories: 2400,
    });
    expect(trends.mealTypeBreakdown[0]?.mealType).toBe("dinner");

    const frequent = await repository.getFrequentFoods({
      days: 30,
      limit: 5,
      now: new Date("2026-06-20T18:00:00.000Z"),
    });
    expect(frequent[0]).toMatchObject({ displayName: "Paneer Bhurji", count: 2 });
    expect(frequent.some((f) => f.displayName === "Paneer Tikka")).toBe(false);

    const hits = await repository.searchMealHistory({
      query: "paneer",
      fromDate: "2026-06-15",
      toDate: "2026-06-20",
    });
    expect(hits).toHaveLength(2);
    expect(hits.some((m) => m.title === "Paneer Secret")).toBe(false);

    const savedMemory = await repository.upsertUserNutritionMemory({
      dietaryPreferences: [" Vegetarian ", "vegetarian", "High protein"],
      dislikedFoods: ["Okra"],
    });
    expect(savedMemory.dietaryPreferences).toEqual(["Vegetarian", "High protein"]);
    expect(savedMemory.dislikedFoods).toEqual(["Okra"]);
  });
});

describe("nutrition memory when an anonymous profile links to an account", () => {
  it("moves memory across and merges it without losing allergies", async () => {
    const repository = new InMemoryStore();
    const { id } = await repository.getProfile();
    const { mergeProfiles } = repository as unknown as {
      mergeProfiles: (source: string, target: string) => void;
    };
    const allergies = Array.from({ length: 20 }, (_, index) => `Allergy ${index}`);

    await repository.upsertUserNutritionMemory({ allergies });
    mergeProfiles.call(repository, id, "linked_account");
    expect((await repository.getUserNutritionMemory()).allergies).toEqual([]);

    await repository.upsertUserNutritionMemory({
      allergies: ["Peanuts", "allergy 0"],
      dietaryPreferences: ["Vegan"],
    });
    mergeProfiles.call(repository, "linked_account", id);

    const merged = await repository.getUserNutritionMemory();
    expect(merged.allergies).toHaveLength(21);
    expect(merged.allergies).toContain("Peanuts");
    expect(merged.dietaryPreferences).toEqual(["Vegan"]);
  });
});

describe("Smart session context, welcome, prompts, and system prompt", () => {
  it("assembles smart context with streak, 14-day lookup, trends, frequent foods, and memory", async () => {
    const repository = new InMemoryStore();
    const now = new Date("2026-06-16T10:00:00.000Z");

    const profile = await repository.getProfile();
    const target: ProfileHealthTarget = {
      profileId: profile.id,
      ...calculateHealthTarget({
        heightCm: 175,
        weightKg: 72,
        ageYears: 29,
        sex: "male",
        activityLevel: "moderate",
        goal: "lose_gently",
      }),
      healthFocus: [],
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };
    await repository.upsertUserNutritionMemory({
      dietaryPreferences: ["Vegetarian"],
      allergies: ["Peanuts"],
    });

    await repository.createMeal(
      sampleMeal({
        mealType: "lunch",
        title: "Rajma Chawal",
        loggedAt: "2026-06-13T08:00:00.000Z",
        displayName: "Rajma",
        calories: 610,
        proteinG: 23,
      }),
    );
    await repository.createMeal(
      sampleMeal({
        mealType: "lunch",
        title: "Rajma Chawal",
        loggedAt: "2026-06-14T08:00:00.000Z",
        displayName: "Rajma",
        calories: 600,
        proteinG: 22,
      }),
    );
    await repository.createMeal(
      sampleMeal({
        mealType: "lunch",
        title: "Rajma Chawal",
        loggedAt: "2026-06-15T08:00:00.000Z",
        displayName: "Rajma",
        calories: 650,
        proteinG: 24,
      }),
    );
    const todayMeal = await repository.createMeal(
      sampleMeal({
        mealType: "breakfast",
        title: "Oats Bowl",
        loggedAt: "2026-06-16T03:30:00.000Z",
        displayName: "Oats",
        calories: 380,
        proteinG: 16,
      }),
    );
    await repository.createMeal(
      sampleMeal({
        mealType: "lunch",
        title: "Paneer Bowl",
        loggedAt: "2026-06-16T08:00:00.000Z",
        displayName: "Paneer",
        calories: 520,
        proteinG: 28,
      }),
    );

    const context = await assembleNutritionistContext(
      repository,
      target,
      "Asia/Kolkata",
      undefined,
      now,
    );

    expect(context.today.date).toBe("2026-06-16");
    expect(context.today.dayOfWeek).toBe("Tuesday");
    expect(context.today.mealsLogged).toBe(2);
    expect(context.today.remaining?.proteinG).toBeGreaterThan(0);
    expect(context.recentDays).toHaveLength(14);
    expect(context.streak).toEqual({ currentDays: 4, longestDays: 4 });
    // Four days are logged, but today is still in progress and must not count.
    expect(context.trends?.activeDays).toBe(3);
    expect(context.trends?.toDate).toBe("2026-06-15");
    expect(context.trends?.averagesPerTrackedDay.calories).toBe(620);
    expect(context.frequentFoods?.[0]?.displayName).toBe("Rajma");
    expect(context.userMemory?.dietaryPreferences).toEqual(["Vegetarian"]);

    const welcome = buildNutritionistWelcome(context);
    expect(welcome).toContain("4-day logging streak");
    expect(welcome).toContain("the 3 days you tracked");
    // Adherence is 0% here, which must not be quoted at the user.
    expect(welcome).not.toContain("%");
    expect(
      buildNutritionistWelcome({
        ...context,
        trends: { ...context.trends!, calorieTargetAdherencePct: 80 },
      }),
    ).toContain("80% of the time");
    expect(welcome).not.toMatch(/[*_#`]/);

    const prompts = generateSuggestedPrompts(context);
    expect(prompts.some((p) => p.includes("Rajma"))).toBe(true);

    const breakfastPromptFor = (preference: string) =>
      generateSuggestedPrompts({
        ...context,
        frequentFoods: [],
        today: { ...context.today, mealsLogged: 0 },
        userMemory: { ...context.userMemory!, dietaryPreferences: [preference] },
      }).find((prompt) => prompt.endsWith("breakfast"));
    for (const preference of ["Non-vegetarian", "non veg", "nonveg", "not a vegetarian"]) {
      expect(breakfastPromptFor(preference)).toBe("Suggest a high-protein Indian breakfast");
    }
    expect(breakfastPromptFor("Veg")).toBe("Suggest a high-protein vegetarian breakfast");
    expect(breakfastPromptFor("Vegan")).toBe("Suggest a high-protein vegan breakfast");

    const followUps = generateFollowUpSuggestions("Reply", context);
    expect(followUps.length).toBeLessThanOrEqual(3);

    // Focus meal mode preserves single-meal today shape while tagging isFocusMealOnly
    const focusContext = await assembleNutritionistContext(
      repository,
      target,
      "Asia/Kolkata",
      todayMeal.mealId,
      now,
    );
    expect(focusContext.today.mealsLogged).toBe(1);
    expect(focusContext.today.isFocusMealOnly).toBe(true);
    expect(focusContext.today.focusMealId).toBe(todayMeal.mealId);
  });

  it("appends tool guidance in buildNutritionistSystemPrompt only when toolsEnabled is true", () => {
    const context = {
      profile: {},
      today: {
        date: "2026-06-16",
        mealsLogged: 0,
        totals: { calories: 0, proteinG: 0, carbsG: 0, fatG: 0 },
        meals: [],
      },
      weekSummary: {
        activeDays: 0,
        mealCount: 0,
        trackedDayAverage: { calories: 0, proteinG: 0, carbsG: 0, fatG: 0 },
        dailyBreakdown: [],
      },
      streak: { currentDays: 0, longestDays: 0 },
    };

    const withoutTools = buildNutritionistSystemPrompt(context, "Custom prompt {{CONTEXT_JSON}}");
    expect(withoutTools).not.toContain("read-only tools");

    const withTools = buildNutritionistSystemPrompt(
      context,
      "Custom prompt {{CONTEXT_JSON}}",
      undefined,
      {
        toolsEnabled: true,
      },
    );
    expect(withTools).toContain("read-only tools");
    expect(withTools).toContain("NUTRITIONIST_CONTEXT_JSON");
  });

  it("resumes legacy context_snapshot rows missing new optional fields", async () => {
    const repository = new InMemoryStore();
    await repository.upsertSubscriptionEntitlement({
      appUserId: "profile_demo",
      entitlementId: "premium",
      status: "active",
      store: "app_store",
      currentPeriodStart: new Date(Date.now() - 86_400_000).toISOString(),
      currentPeriodEnd: new Date(Date.now() + 86_400_000).toISOString(),
      willRenew: true,
    });

    const profile = await repository.getProfile();
    const legacySnapshot = {
      profile: { goal: "maintain" },
      today: {
        date: "2026-06-16",
        mealsLogged: 0,
        totals: { calories: 0, proteinG: 0, carbsG: 0, fatG: 0 },
        meals: [],
      },
      weekSummary: {
        activeDays: 0,
        mealCount: 0,
        trackedDayAverage: { calories: 0, proteinG: 0, carbsG: 0, fatG: 0 },
        dailyBreakdown: [],
      },
      streak: { currentDays: 0, longestDays: 0 },
    };

    const session = await repository.createChatSession({
      profileId: profile.id,
      maxTurns: 15,
      contextSnapshot: legacySnapshot,
    });

    const freshApp = await buildApp({
      repository,
      chatAiProvider: new MockChatAiProvider(),
    });

    const reply = await freshApp.inject({
      method: "POST",
      url: "/v1/chat/nutritionist/message",
      headers: {
        "x-logmyplate-platform": "ios",
        "x-logmyplate-timezone": "Asia/Kolkata",
      },
      payload: { sessionId: session.id, message: "What should I eat?" },
    });

    expect(reply.statusCode).toBe(200);
  });
});
