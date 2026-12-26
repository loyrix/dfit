import { describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { InMemoryStore } from "../repositories/in-memory-store.js";
import type { ChatAiProvider, ChatGenerateInput, ChatGenerateResult } from "./chat-ai-provider.js";
import { emptyNutritionMemory, mergeNutritionMemory } from "./nutritionist-analytics.js";
import {
  NutritionMemoryCollector,
  REMEMBER_PREFERENCE_TOOL_NAME,
} from "./nutritionist-memory-tool.js";
import type { ChatTopic } from "./nutritionist-topic-guard.js";

const MEMORY_URL = "/v1/chat/nutritionist/memory";

/** Asks to remember the given items on the first call, then replies. */
class RememberingProvider implements ChatAiProvider {
  readonly calls: ChatGenerateInput[] = [];
  constructor(
    private readonly items: Array<Record<string, unknown>>,
    private readonly failReply = false,
  ) {}

  async generateChatResponse(input: ChatGenerateInput): Promise<ChatGenerateResult> {
    this.calls.push(input);
    const offered = input.tools?.some((tool) => tool.name === REMEMBER_PREFERENCE_TOOL_NAME);
    const answered = input.messages.some((message) =>
      message.parts?.some((part) => part.functionResponse),
    );
    if (offered && !answered) {
      return {
        content: "",
        latencyMs: 1,
        functionCalls: this.items.map((args) => ({ name: REMEMBER_PREFERENCE_TOOL_NAME, args })),
      };
    }
    if (this.failReply) throw new Error("reply failed");
    return { content: "Here is my advice.", latencyMs: 1 };
  }
}

const setup = async (
  provider: ChatAiProvider,
  options: { saving?: boolean; topic?: ChatTopic; repository?: InMemoryStore } = {},
) => {
  const repository = options.repository ?? new InMemoryStore();
  repository.chatMemorySavingEnabled = options.saving ?? true;
  const app = await buildApp({
    repository,
    chatAiProvider: provider,
    chatTopicGuard: { classify: async () => options.topic ?? "allowed" },
  });
  const started = await app.inject({ method: "POST", url: "/v1/chat/nutritionist/session" });
  const sessionId = started.json().sessionId as string;
  const send = (message: string, supportsMemory: boolean | undefined = true) =>
    app.inject({
      method: "POST",
      url: "/v1/chat/nutritionist/message",
      payload: { sessionId, message, supportsMemory },
    });
  return { app, repository, sessionId, send };
};

const vegetarian = {
  category: "dietary_preference",
  value: "Vegetarian",
  person: "user",
  userQuote: "I'm vegetarian",
};
const peanuts = {
  category: "allergy",
  value: "Peanuts",
  person: "user",
  userQuote: "allergic to peanuts",
};
const MESSAGE = "I'm vegetarian and allergic to peanuts. What's a good dinner?";

describe("remembering preferences from chat", () => {
  it("saves a stated preference and leaves an allergy for the user to confirm", async () => {
    const { app, repository, send } = await setup(new RememberingProvider([vegetarian, peanuts]));

    const response = await send(MESSAGE);

    expect(response.statusCode).toBe(200);
    expect(response.json().memory).toEqual({
      saved: [{ category: "dietary_preference", value: "Vegetarian" }],
      needsConfirmation: [{ category: "allergy", value: "Peanuts" }],
    });
    expect(await repository.getUserNutritionMemory()).toMatchObject({
      dietaryPreferences: ["Vegetarian"],
      allergies: [],
    });

    const confirmed = await app.inject({
      method: "POST",
      url: `${MEMORY_URL}/entries`,
      payload: { category: "allergy", value: "Peanuts" },
    });
    expect(confirmed.json().memory.allergies).toEqual(["Peanuts"]);
    expect((await send(MESSAGE)).json().memory).toBeUndefined();
  });

  it("changes nothing for app versions that do not support it, or while switched off", async () => {
    for (const [saving, supportsMemory] of [
      [true, undefined],
      [true, false],
      [false, true],
    ] as const) {
      const provider = new RememberingProvider([vegetarian]);
      const { app, repository, sessionId } = await setup(provider, { saving });
      const response = await app.inject({
        method: "POST",
        url: "/v1/chat/nutritionist/message",
        payload: { sessionId, message: MESSAGE, supportsMemory },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).not.toHaveProperty("memory");
      expect(provider.calls).toHaveLength(1);
      expect(provider.calls[0]?.tools?.map((tool) => tool.name)).not.toContain(
        REMEMBER_PREFERENCE_TOOL_NAME,
      );
      expect((await repository.getUserNutritionMemory()).dietaryPreferences).toEqual([]);
    }
    expect((await new InMemoryStore().getAiChatSettings()).memorySavingEnabled).toBe(false);
  });

  it("follows the backoffice switch in a chat that is already open", async () => {
    const { repository, send } = await setup(new RememberingProvider([vegetarian]), {
      saving: false,
    });
    expect((await send(MESSAGE)).json()).not.toHaveProperty("memory");

    repository.chatMemorySavingEnabled = true;
    expect((await send(MESSAGE)).json().memory.saved).toHaveLength(1);
  });

  it("saves nothing when the reply fails or the message is off topic", async () => {
    const failed = await setup(new RememberingProvider([vegetarian], true));
    expect((await failed.send(MESSAGE)).statusCode).toBe(502);
    expect((await failed.repository.getUserNutritionMemory()).dietaryPreferences).toEqual([]);

    const blocked = await setup(new RememberingProvider([vegetarian]), { topic: "blocked" });
    expect((await blocked.send(MESSAGE)).json()).not.toHaveProperty("memory");
    expect((await blocked.repository.getUserNutritionMemory()).dietaryPreferences).toEqual([]);
  });

  it("still replies when saving fails", async () => {
    class BrokenSaveStore extends InMemoryStore {
      override async addNutritionMemoryEntries(): Promise<never> {
        throw new Error("database down");
      }
    }
    const { send } = await setup(new RememberingProvider([vegetarian]), {
      repository: new BrokenSaveStore(),
    });
    const response = await send(MESSAGE);
    expect(response.statusCode).toBe(200);
    expect(response.json()).not.toHaveProperty("memory");
  });

  it("neither saves nor uses memory once the user turns it off", async () => {
    const provider = new RememberingProvider([{ ...vegetarian, value: "Vegan" }]);
    const repository = new InMemoryStore();
    await repository.upsertUserNutritionMemory({ enabled: false, dislikedFoods: ["Okra"] });
    const { send } = await setup(provider, { repository });

    expect((await send(MESSAGE)).json()).not.toHaveProperty("memory");
    expect(provider.calls[0]?.messages[0]?.content).not.toContain("Okra");
    expect(await repository.getUserNutritionMemory()).toMatchObject({
      dietaryPreferences: [],
      dislikedFoods: ["Okra"],
    });
  });
});

describe("checking what the model asks to remember", () => {
  const collect = (message: string, args: Record<string, unknown>) => {
    const collector = new NutritionMemoryCollector(message, emptyNutritionMemory());
    const response = collector.collect(args);
    return { response, ...collector.result() };
  };

  it("refuses anything the user did not say in this message", () => {
    for (const userQuote of ["I'm vegetarian", "", undefined, "?"]) {
      const { response, saved } = collect("What should I eat?", { ...vegetarian, userQuote });
      expect(response).toHaveProperty("error");
      expect(saved).toEqual([]);
    }
  });

  it("refuses other people's preferences", () => {
    for (const person of ["someone_else", undefined]) {
      const { response, saved } = collect("My wife is vegetarian", {
        ...vegetarian,
        person,
        userQuote: "My wife is vegetarian",
      });
      expect(response).toHaveProperty("error");
      expect(saved).toEqual([]);
    }
  });

  it("accepts quotes in other scripts", () => {
    const { saved } = collect("मैं शाकाहारी हूँ, रात में क्या खाऊँ?", {
      ...vegetarian,
      userQuote: "मैं शाकाहारी हूँ",
    });
    expect(saved).toHaveLength(1);
  });

  it("asks for confirmation when an allergy is filed under another category", () => {
    const { saved, needsConfirmation } = collect("I am lactose intolerant", {
      category: "dietary_preference",
      value: "No dairy",
      person: "user",
      userQuote: "I am lactose intolerant",
    });
    expect(saved).toEqual([]);
    expect(needsConfirmation).toEqual([{ category: "allergy", value: "No dairy" }]);
  });

  it("rejects malformed and excessive requests", () => {
    expect(collect("I hate okra", { category: "medical", value: "x" }).saved).toEqual([]);
    expect(
      collect("I hate okra", {
        category: "disliked_food",
        value: "x".repeat(121),
        person: "user",
        userQuote: "I hate okra",
      }).saved,
    ).toEqual([]);

    const collector = new NutritionMemoryCollector("I hate okra", emptyNutritionMemory());
    for (let index = 0; index < 8; index += 1) {
      collector.collect({
        category: "disliked_food",
        value: `Food ${index}`,
        person: "user",
        userQuote: "I hate okra",
      });
    }
    expect(collector.result().saved).toHaveLength(5);
  });
});

describe("nutrition memory routes", () => {
  it("lets the user view, edit and turn off memory", async () => {
    const { app } = await setup(new RememberingProvider([]));
    expect((await app.inject({ method: "GET", url: MEMORY_URL })).json()).toEqual({
      memory: {
        enabled: true,
        dietaryPreferences: [],
        allergies: [],
        dislikedFoods: [],
        coachingNotes: [],
        updatedAt: null,
      },
    });

    const patch = (payload: Record<string, unknown>) =>
      app.inject({ method: "PATCH", url: MEMORY_URL, payload });
    await patch({ allergies: ["Peanuts", "Sesame"], dislikedFoods: ["Okra"] });
    const edited = await patch({ allergies: ["Sesame"], enabled: false });
    expect(edited.json().memory).toMatchObject({
      enabled: false,
      allergies: ["Sesame"],
      dislikedFoods: ["Okra"],
      updatedAt: expect.any(String),
    });

    for (const invalid of [{}, { allergies: ["x".repeat(121)] }, { unknown: true }]) {
      expect((await patch(invalid)).statusCode).toBe(400);
    }
  });

  it("deletes entries and the copies kept with past chats, but keeps memory off", async () => {
    const repository = new InMemoryStore();
    await repository.upsertUserNutritionMemory({ allergies: ["Peanuts"] });
    const { app, sessionId } = await setup(new RememberingProvider([]), { repository });
    const { id: profileId } = await repository.getProfile();
    const snapshot = async () =>
      (await repository.getResumableChatSession({ sessionId, profileId }))?.contextSnapshot;
    expect(JSON.stringify(await snapshot())).toContain("Peanuts");

    await repository.upsertUserNutritionMemory({ enabled: false });
    const deleted = await app.inject({ method: "DELETE", url: MEMORY_URL });

    expect(deleted.statusCode).toBe(204);
    expect(JSON.stringify(await snapshot())).not.toContain("Peanuts");
    expect(await snapshot()).toHaveProperty("today");
    expect(await repository.getUserNutritionMemory()).toMatchObject({
      enabled: false,
      allergies: [],
    });
  });

  it("never keeps memory in stored idempotent responses", async () => {
    const stored: string[] = [];
    class RecordingStore extends InMemoryStore {
      override async setIdempotent(...args: Parameters<InMemoryStore["setIdempotent"]>) {
        stored.push(JSON.stringify(args));
        return super.setIdempotent(...args);
      }
    }
    const { app } = await setup(new RememberingProvider([]), { repository: new RecordingStore() });
    const headers = { "idempotency-key": "memory-1" };
    await app.inject({
      method: "PATCH",
      url: MEMORY_URL,
      headers,
      payload: { allergies: ["Peanuts"] },
    });
    await app.inject({
      method: "POST",
      url: `${MEMORY_URL}/entries`,
      headers,
      payload: { category: "allergy", value: "Sesame" },
    });
    expect(stored).toEqual([]);
  });

  it("says so when a list is full instead of dropping an allergy", async () => {
    const { app, repository } = await setup(new RememberingProvider([]));
    const allergies = Array.from({ length: 50 }, (_, index) => `Allergy ${index}`);
    await repository.upsertUserNutritionMemory({ allergies });
    const add = (value: string) =>
      app.inject({
        method: "POST",
        url: `${MEMORY_URL}/entries`,
        payload: { category: "allergy", value },
      });
    expect((await add("Peanuts")).statusCode).toBe(409);
    expect((await add("allergy 3")).statusCode).toBe(200);
  });

  it("keeps memory off when either linked profile had it off", () => {
    const on = emptyNutritionMemory();
    const off = { ...on, enabled: false };
    expect(mergeNutritionMemory(on, off).enabled).toBe(false);
    expect(mergeNutritionMemory(off, on).enabled).toBe(false);
    expect(mergeNutritionMemory(on, on).enabled).toBe(true);
  });
});
