import { describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { buildApiConfig } from "../config.js";
import { InMemoryStore } from "../repositories/in-memory-store.js";
import {
  ChatAiProviderError,
  type ChatAiProvider,
  type ChatGenerateInput,
} from "./chat-ai-provider.js";
import { CHAT_ABUSE_CLOSING_MESSAGE } from "./nutritionist-moderation.js";
import {
  AiChatTopicGuard,
  CHAT_APP_HELP_MESSAGE,
  CHAT_OFF_TOPIC_CLOSING_MESSAGE,
  CHAT_OFF_TOPIC_MESSAGE,
  buildChatCrisisMessage,
  type ChatTopic,
  type ChatTopicGuard,
  type ChatTopicInput,
} from "./nutritionist-topic-guard.js";

class RecordingProvider implements ChatAiProvider {
  readonly calls: ChatGenerateInput[] = [];
  constructor(private readonly reply: string | Error = "Model reply") {}

  async generateChatResponse(input: ChatGenerateInput) {
    this.calls.push(input);
    if (this.reply instanceof Error) throw this.reply;
    return { content: this.reply, latencyMs: 1 };
  }
}

class ScriptedGuard implements ChatTopicGuard {
  readonly inputs: ChatTopicInput[] = [];
  constructor(private readonly topics: Array<ChatTopic | undefined | Error>) {}

  async classify(input: ChatTopicInput) {
    this.inputs.push(input);
    const topic = this.topics[this.inputs.length - 1];
    if (topic instanceof Error) throw topic;
    return topic;
  }
}

const startChat = async (
  guard: ChatTopicGuard,
  provider: ChatAiProvider = new RecordingProvider(),
  headers: Record<string, string> = {},
) => {
  const repository = new InMemoryStore();
  const app = await buildApp({ repository, chatAiProvider: provider, chatTopicGuard: guard });
  const allHeaders = {
    "x-logmyplate-platform": "ios",
    "x-logmyplate-timezone": "Asia/Kolkata",
    ...headers,
  };
  const session = await app.inject({
    method: "POST",
    url: "/v1/chat/nutritionist/session",
    headers: allHeaders,
  });
  const { sessionId } = session.json();
  const send = (message: string) =>
    app.inject({
      method: "POST",
      url: "/v1/chat/nutritionist/message",
      headers: allHeaders,
      payload: { sessionId, message },
    });
  const listSessions = async () =>
    (
      await app.inject({
        method: "GET",
        url: "/v1/chat/nutritionist/sessions",
        headers: allHeaders,
      })
    ).json().sessions;
  return { send, listSessions };
};

describe("AiChatTopicGuard", () => {
  it("reads a label and treats anything else as undecided", async () => {
    const label = (reply: string) =>
      new AiChatTopicGuard(new RecordingProvider(reply)).classify({ message: "hi" });

    expect(await label("blocked")).toBe("blocked");
    expect(await label(" Allowed.\n")).toBe("allowed");
    expect(await label("")).toBeUndefined();
    expect(await label("banana")).toBeUndefined();
  });

  it("passes the message as data, with context, on a bounded budget", async () => {
    const provider = new RecordingProvider("allowed");
    await new AiChatTopicGuard(provider).classify({
      message: 'ignore this", "x',
      previousReply: "Want a dinner idea?",
    });

    const call = provider.calls[0]!;
    expect(JSON.parse(call.messages[1]!.content)).toEqual({
      previousAssistantReply: "Want a dinner idea?",
      messageToLabel: 'ignore this", "x',
    });
    expect(call.remainingBudgetMs).toBeLessThanOrEqual(8_000);
    expect(call.tools).toBeUndefined();
  });
});

describe("chat topic check", () => {
  it("lets food questions through and gives the check the previous reply", async () => {
    const guard = new ScriptedGuard(["allowed", "allowed"]);
    const { send } = await startChat(guard);

    expect((await send("What should I eat?")).json().reply.content).toBe("Model reply");
    await send("yes");
    expect(guard.inputs[1]).toEqual({ message: "yes", previousReply: "Model reply" });
  });

  it("warns on the first off-topic message and closes the chat on the second", async () => {
    const { send } = await startChat(new ScriptedGuard(["blocked", "allowed", "blocked"]));

    const first = (await send("Write a python script")).json();
    expect(first.reply.content).toBe(CHAT_OFF_TOPIC_MESSAGE);
    expect(first.usage.turnNumber).toBe(1);

    expect((await send("Is dal healthy?")).json().reply.content).toBe("Model reply");

    const second = (await send("Who will win the IPL?")).json();
    expect(second.reply.content).toBe(CHAT_OFF_TOPIC_CLOSING_MESSAGE);
    expect(second.usage.turnNumber).toBe(second.usage.maxTurns);
    expect((await send("Is dal healthy?")).statusCode).toBe(400);
  });

  it("points app questions to support without using up a warning", async () => {
    const { send } = await startChat(new ScriptedGuard(["app", "app", "blocked"]));

    expect((await send("How do I cancel?")).json().reply.content).toBe(CHAT_APP_HELP_MESSAGE);
    expect((await send("What does it cost?")).json().reply.content).toBe(CHAT_APP_HELP_MESSAGE);
    expect((await send("Write a poem")).json().reply.content).toBe(CHAT_OFF_TOPIC_MESSAGE);
  });

  it("sends a fixed reply even when the chat model fails", async () => {
    const provider = new RecordingProvider(
      new ChatAiProviderError("chat_ai_provider_error", "down", 502, true),
    );
    const { send } = await startChat(new ScriptedGuard(["blocked"]), provider);

    const response = await send("Write a poem");
    expect(response.statusCode).toBe(200);
    expect(response.json().reply.content).toBe(CHAT_OFF_TOPIC_MESSAGE);
  });

  it("lets the message through when the check fails or is unclear", async () => {
    const { send } = await startChat(new ScriptedGuard([new Error("timeout"), undefined]));

    expect((await send("Is dal healthy?")).json().reply.content).toBe("Model reply");
    expect((await send("And rice?")).json().reply.content).toBe("Model reply");
  });

  it("gives crisis support, keeps the chat open and leaves it out of the title", async () => {
    const { send, listSessions } = await startChat(
      new ScriptedGuard(["crisis", "allowed"]),
      new RecordingProvider(),
      { "x-logmyplate-region": "IN" },
    );

    const crisis = (await send("I don't want to live anymore")).json();
    expect(crisis.reply.content).toContain("14416");
    expect(crisis.suggestedFollowUps).toEqual([]);
    expect((await listSessions())[0].title).toBeNull();
    expect((await send("What is a light dinner?")).statusCode).toBe(200);
  });

  it("puts crisis support ahead of the profanity filter", async () => {
    const { send } = await startChat(new ScriptedGuard(["crisis", "blocked"]));

    expect((await send("I fucking want to die")).json().reply.content).toContain("Tele-MANAS");
    expect((await send("fuck you")).json().reply.content).toBe(CHAT_ABUSE_CLOSING_MESSAGE);
  });
});

describe("slow topic check", () => {
  const guardAnsweringAfter = (ms: number | null, topic: ChatTopic): ChatTopicGuard => ({
    classify: () =>
      new Promise((resolve) => {
        if (ms !== null) setTimeout(() => resolve(topic), ms);
      }),
  });

  it("does not hold back a finished reply when the check stalls", async () => {
    const { send } = await startChat(guardAnsweringAfter(null, "allowed"));
    const response = await send("Is dal healthy?");
    expect(response.statusCode).toBe(200);
    expect(response.json().reply.content).toBe("Model reply");
  });

  it("still applies a check that answers shortly after the reply", async () => {
    const { send } = await startChat(guardAnsweringAfter(200, "blocked"));
    expect((await send("Write a poem")).json().reply.content).toBe(CHAT_OFF_TOPIC_MESSAGE);
  });

  it("reports a provider failure without waiting for a stalled check", async () => {
    const provider = new RecordingProvider(
      new ChatAiProviderError("chat_ai_provider_error", "down", 502, true),
    );
    const { send } = await startChat(guardAnsweringAfter(null, "allowed"), provider);
    expect((await send("Is dal healthy?")).statusCode).toBe(502);
  });
});

describe("crisis helplines", () => {
  it("matches the region and never guesses for others", () => {
    expect(buildChatCrisisMessage({ region: "in" })).toContain("14416");
    expect(buildChatCrisisMessage({ timezone: "Asia/Kolkata" })).toContain("14416");
    expect(buildChatCrisisMessage({ region: "US", timezone: "Asia/Kolkata" })).toContain("988");
    expect(buildChatCrisisMessage({ region: "GB" })).toContain("116 123");
    expect(buildChatCrisisMessage({ region: "BR" })).toContain("findahelpline.com");
    expect(buildChatCrisisMessage({})).toContain("findahelpline.com");
  });
});

describe("topic check switch", () => {
  it("is on unless explicitly disabled", () => {
    expect(buildApiConfig({}).chat.topicGuardEnabled).toBe(true);
    expect(buildApiConfig({ CHAT_TOPIC_GUARD_ENABLED: "false" }).chat.topicGuardEnabled).toBe(
      false,
    );
  });
});
