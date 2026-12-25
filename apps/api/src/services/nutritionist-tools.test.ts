import { describe, expect, it, vi } from "vitest";
import { buildApp } from "../app.js";
import { InMemoryStore } from "../repositories/in-memory-store.js";
import {
  ChatAiProviderError,
  type ChatAiProvider,
  type ChatGenerateInput,
  type ChatGenerateResult,
} from "./chat-ai-provider.js";
import { localDateForTimezone } from "./nutritionist-dates.js";
import { executeNutritionistTool } from "./nutritionist-tools.js";

const testHeaders = {
  "x-logmyplate-platform": "ios",
  "x-logmyplate-timezone": "Asia/Kolkata",
};

const sampleMeal = (input: {
  profileId?: string;
  mealType: "breakfast" | "lunch" | "dinner" | "snack";
  title: string;
  loggedAt: string;
  displayName: string;
  calories: number;
  proteinG: number;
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
        carbsG: 30,
        fatG: 10,
        fiberG: 4,
      },
    },
  ],
});

class ScriptedToolAiProvider implements ChatAiProvider {
  readonly calls: ChatGenerateInput[] = [];
  private index = 0;

  constructor(
    private readonly script: Array<
      ChatGenerateResult | (() => Promise<ChatGenerateResult> | ChatGenerateResult) | Error
    >,
  ) {}

  async generateChatResponse(input: ChatGenerateInput): Promise<ChatGenerateResult> {
    this.calls.push(structuredClone(input));
    const step = this.script[this.index] ?? this.script[this.script.length - 1];
    this.index += 1;
    if (step instanceof Error) throw step;
    if (typeof step === "function") return await step();
    return step;
  }
}

const makePremium = async (repository: InMemoryStore) => {
  await repository.upsertSubscriptionEntitlement({
    appUserId: "profile_demo",
    entitlementId: "premium",
    status: "active",
    store: "app_store",
    currentPeriodStart: new Date(Date.now() - 86_400_000).toISOString(),
    currentPeriodEnd: new Date(Date.now() + 86_400_000).toISOString(),
    willRenew: true,
  });
};

describe("executeNutritionistTool", () => {
  it("resolves dates, scopes queries to active profile, and handles invalid inputs safely", async () => {
    const repository = new InMemoryStore();
    const now = new Date("2026-06-16T10:00:00.000Z");

    await repository.createMeal(
      sampleMeal({
        mealType: "lunch",
        title: "Yesterday Paneer",
        loggedAt: "2026-06-15T08:00:00.000Z",
        displayName: "Paneer Tikka",
        calories: 550,
        proteinG: 28,
      }),
    );
    await repository.createMeal(
      sampleMeal({
        profileId: "other_profile",
        mealType: "lunch",
        title: "Other Paneer",
        loggedAt: "2026-06-15T08:00:00.000Z",
        displayName: "Paneer Masala",
        calories: 700,
        proteinG: 25,
      }),
    );

    const mealsResult = await executeNutritionistTool({
      name: "get_meals_by_date_range",
      args: { preset: "yesterday" },
      repository,
      timezone: "Asia/Kolkata",
      now,
    });
    expect(mealsResult.resolvedRange).toBe("2026-06-15 (Mon)");
    expect(mealsResult.count).toBe(1);

    const searchResult = await executeNutritionistTool({
      name: "search_food_history",
      args: { query: "paneer" },
      repository,
      timezone: "Asia/Kolkata",
      now,
    });
    expect(searchResult.count).toBe(1);

    const summaryResult = await executeNutritionistTool({
      name: "get_nutrition_summary",
      args: { daysAgoStart: 2, daysAgoEnd: 0 },
      repository,
      timezone: "Asia/Kolkata",
      dailyCalorieTarget: 1800,
      now,
    });
    expect(summaryResult.fromDate).toBe("2026-06-14");
    expect(summaryResult.toDate).toBe("2026-06-16");

    const invalidDateResult = await executeNutritionistTool({
      name: "get_meals_by_date_range",
      args: { fromDate: "2026-02-30" },
      repository,
      timezone: "Asia/Kolkata",
      now,
    });
    expect(invalidDateResult.error).toContain("YYYY-MM-DD");

    const emptyQueryResult = await executeNutritionistTool({
      name: "search_food_history",
      args: { query: "   " },
      repository,
      timezone: "Asia/Kolkata",
      now,
    });
    expect(emptyQueryResult.error).toContain("non-empty");
  });
});

describe("Nutritionist chat route tool-calling loop", () => {
  it("executes read-only tools, preserves thoughtSignature, keeps tool turns ephemeral, and sums telemetry", async () => {
    const repository = new InMemoryStore();
    await makePremium(repository);

    const todayMeal = await repository.createMeal(
      sampleMeal({
        mealType: "breakfast",
        title: "Oats Breakfast",
        loggedAt: new Date().toISOString(),
        displayName: "Oats",
        calories: 350,
        proteinG: 14,
      }),
    );

    const provider = new ScriptedToolAiProvider([
      {
        content: "",
        functionCalls: [{ id: "call_1", name: "get_today_meals", args: {} }],
        rawParts: [
          { thought: true, text: "Need fresh meals" },
          {
            functionCall: { id: "call_1", name: "get_today_meals", args: {} },
            thoughtSignature: "sig_round_1",
          },
        ],
        inputTokens: 100,
        outputTokens: 20,
        latencyMs: 50,
      },
      {
        content: "You logged Oats Breakfast and Paneer Lunch today.",
        inputTokens: 140,
        outputTokens: 30,
        latencyMs: 70,
        finishReason: "STOP",
      },
    ]);

    const appendSpy = vi.spyOn(repository, "appendChatMessage");
    const app = await buildApp({ repository, chatAiProvider: provider });

    // Start in focusMealId mode (snapshot only shows Oats Breakfast).
    const sessionRes = await app.inject({
      method: "POST",
      url: "/v1/chat/nutritionist/session",
      headers: testHeaders,
      payload: { focusMealId: todayMeal.mealId },
    });
    const sessionId = JSON.parse(sessionRes.body).sessionId as string;

    // Log a second meal mid-session!
    await repository.createMeal(
      sampleMeal({
        mealType: "lunch",
        title: "Paneer Lunch",
        loggedAt: new Date().toISOString(),
        displayName: "Paneer",
        calories: 550,
        proteinG: 30,
      }),
    );

    const msgRes = await app.inject({
      method: "POST",
      url: "/v1/chat/nutritionist/message",
      headers: testHeaders,
      payload: { sessionId, message: "What else did I eat today?" },
    });

    expect(msgRes.statusCode).toBe(200);
    expect(JSON.parse(msgRes.body).reply.content).toBe(
      "You logged Oats Breakfast and Paneer Lunch today.",
    );

    // Two provider calls for turn 1; second call receives preserved rawParts + live 2 meals.
    expect(provider.calls).toHaveLength(2);
    const secondCall = provider.calls[1]!;
    expect(secondCall.toolMode).toBe("AUTO");
    expect(secondCall.remainingBudgetMs).toBeLessThanOrEqual(provider.calls[0]!.remainingBudgetMs!);

    const assistantTurn = secondCall.messages.find((m) => m.role === "assistant" && m.parts);
    expect(assistantTurn?.parts).toEqual([
      { thought: true, text: "Need fresh meals" },
      {
        functionCall: { id: "call_1", name: "get_today_meals", args: {} },
        thoughtSignature: "sig_round_1",
      },
    ]);

    const toolTurn = secondCall.messages.find((m) => m.role === "user" && m.parts);
    const toolResponse = toolTurn?.parts?.[0]?.functionResponse?.response as {
      date: string;
      mealsLogged: number;
    };
    expect(toolResponse.date).toBe(localDateForTimezone(new Date(), "Asia/Kolkata"));
    expect(toolResponse.mealsLogged).toBe(2);

    // History stays strictly plain user/assistant messages (tool turns remain ephemeral).
    expect(appendSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        role: "assistant",
        turnNumber: 1,
        inputTokens: 240,
        outputTokens: 50,
        latencyMs: 120,
      }),
    );

    const historyRes = await app.inject({
      method: "GET",
      url: `/v1/chat/nutritionist/sessions/${sessionId}/messages`,
      headers: testHeaders,
    });
    const history = JSON.parse(historyRes.body);
    expect(history.messages.map((m: { role: string }) => m.role)).toEqual([
      "assistant",
      "user",
      "assistant",
    ]);

    // Turn 2 must keep the exact same immutable systemInstruction and not retain ephemeral tool parts.
    const nextRes = await app.inject({
      method: "POST",
      url: "/v1/chat/nutritionist/message",
      headers: testHeaders,
      payload: { sessionId, message: "Thanks!" },
    });
    expect(nextRes.statusCode).toBe(200);
    expect(provider.calls[2]!.messages[0]!.content).toBe(provider.calls[0]!.messages[0]!.content);
    expect(provider.calls[2]!.messages.every((m) => m.parts === undefined)).toBe(true);
  });

  it("forces toolMode NONE on the final round after MAX_TOOL_ROUNDS", async () => {
    const repository = new InMemoryStore();
    await makePremium(repository);

    const toolCallStep: ChatGenerateResult = {
      content: "",
      functionCalls: [{ name: "get_today_meals", args: {} }],
      latencyMs: 10,
    };
    const provider = new ScriptedToolAiProvider([
      toolCallStep,
      toolCallStep,
      toolCallStep,
      { content: "Final synthesized answer.", latencyMs: 15, finishReason: "STOP" },
    ]);

    const appendSpy = vi.spyOn(repository, "appendChatMessage");
    const app = await buildApp({ repository, chatAiProvider: provider });
    const sessionRes = await app.inject({
      method: "POST",
      url: "/v1/chat/nutritionist/session",
      headers: testHeaders,
    });
    const sessionId = JSON.parse(sessionRes.body).sessionId as string;

    const msgRes = await app.inject({
      method: "POST",
      url: "/v1/chat/nutritionist/message",
      headers: testHeaders,
      payload: { sessionId, message: "Check everything" },
    });

    expect(msgRes.statusCode).toBe(200);
    expect(JSON.parse(msgRes.body).reply.content).toBe("Final synthesized answer.");
    expect(provider.calls).toHaveLength(4);
    expect(provider.calls[0]!.toolMode).toBe("AUTO");
    expect(provider.calls[1]!.toolMode).toBe("AUTO");
    expect(provider.calls[2]!.toolMode).toBe("AUTO");
    expect(provider.calls[3]!.toolMode).toBe("NONE");
  });

  it("rolls back turnCount cleanly if final synthesis fails after a tool round", async () => {
    const repository = new InMemoryStore();
    await makePremium(repository);

    const provider = new ScriptedToolAiProvider([
      {
        content: "",
        functionCalls: [{ name: "get_today_meals", args: {} }],
        latencyMs: 10,
      },
      new ChatAiProviderError("chat_ai_provider_error", "upstream failed", 502, true),
      { content: "Recovered cleanly.", latencyMs: 10 },
    ]);

    const appendSpy = vi.spyOn(repository, "appendChatMessage");
    const app = await buildApp({ repository, chatAiProvider: provider });
    const sessionRes = await app.inject({
      method: "POST",
      url: "/v1/chat/nutritionist/session",
      headers: testHeaders,
    });
    const sessionId = JSON.parse(sessionRes.body).sessionId as string;

    const failedRes = await app.inject({
      method: "POST",
      url: "/v1/chat/nutritionist/message",
      headers: testHeaders,
      payload: { sessionId, message: "How is today looking?" },
    });
    expect(failedRes.statusCode).toBe(502);

    const retryRes = await app.inject({
      method: "POST",
      url: "/v1/chat/nutritionist/message",
      headers: testHeaders,
      payload: { sessionId, message: "How is today looking?" },
    });
    expect(retryRes.statusCode).toBe(200);
    expect(JSON.parse(retryRes.body).usage.turnNumber).toBe(1);
    expect(JSON.parse(retryRes.body).reply.content).toBe("Recovered cleanly.");
  });
});
