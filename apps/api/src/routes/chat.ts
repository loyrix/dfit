import type { FastifyBaseLogger, FastifyInstance } from "fastify";
import {
  createChatSessionResponseSchema,
  sendChatMessageRequestSchema,
  sendChatMessageResponseSchema,
  chatHistoryResponseSchema,
  createChatSessionRequestSchema,
  deleteChatSessionsRequestSchema,
  type ChatMemoryUpdate,
} from "@logmyplate/contracts";
import type { AppRepository } from "../repositories/app-repository.js";
import {
  ChatAiProviderError,
  type ChatAiProvider,
  type ChatGenerateResult,
  type ChatMessagePart,
  type ChatProviderMessage,
} from "../services/chat-ai-provider.js";
import { MockChatAiProvider } from "../services/mock-chat-ai-provider.js";
import type { ApiConfig } from "../config.js";
import {
  NutritionistSessionStore,
  type ActiveChatSession,
} from "../services/nutritionist-session-store.js";
import {
  assembleNutritionistContext,
  type NutritionistContext,
} from "../services/nutritionist-context.js";
import { buildNutritionistSystemPrompt } from "../services/nutritionist-system-prompt.js";
import {
  generateSuggestedPrompts,
  generateFollowUpSuggestions,
} from "../services/nutritionist-suggested-prompts.js";
import { buildNutritionistWelcome } from "../services/nutritionist-welcome.js";
import {
  NUTRITIONIST_READ_TOOLS,
  executeNutritionistTool,
} from "../services/nutritionist-tools.js";
import {
  detectChatAbuse,
  ensureNonEmptyChatContent,
  CHAT_ABUSE_CLOSING_MESSAGE,
  EMPTY_CHAT_WELCOME_FALLBACK,
} from "../services/nutritionist-moderation.js";
import {
  CHAT_APP_HELP_MESSAGE,
  CHAT_OFF_TOPIC_CLOSING_MESSAGE,
  CHAT_OFF_TOPIC_MESSAGE,
  TOPIC_CHECK_GRACE_MS,
  buildChatCrisisMessage,
  type ChatTopic,
  type ChatTopicGuard,
  type ChatTopicInput,
} from "../services/nutritionist-topic-guard.js";
import {
  NutritionMemoryCollector,
  REMEMBER_PREFERENCE_TOOL,
  REMEMBER_PREFERENCE_TOOL_NAME,
} from "../services/nutritionist-memory-tool.js";
import { currentRequestIdentity } from "../request-context.js";
import { createRouteTimer } from "./route-timing.js";

// Each round is another paid model call carrying the full prompt.
const MAX_TOOL_ROUNDS = 2;
const TURN_TIMEOUT_BUDGET_MS = 30_000;

// Builds a short, human-readable heading for a chat session from the first
// user message (e.g. "Is paneer good after a workout?"). Falls back handled by
// the client when null.
const deriveSessionTitle = (message: string): string => {
  const normalized = message.replace(/\s+/g, " ").trim();
  const maxLength = 48;
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength).trimEnd()}…`;
};

export const registerChatRoutes = async (
  app: FastifyInstance,
  repository: AppRepository,
  chatAiProvider: ChatAiProvider,
  chatConfig: ApiConfig["chat"],
  topicGuard: ChatTopicGuard,
): Promise<void> => {
  const sessionStore = new NutritionistSessionStore();

  app.addHook("onClose", async () => {
    sessionStore.dispose();
  });

  app.post("/v1/chat/nutritionist/session", async (request, reply) => {
    const timer = createRouteTimer();

    const profile = await timer.measure("profile", () => repository.getProfile());
    const identity = { timezone: profile.timezone };

    const subscription = await timer.measure("subscription", () =>
      repository.getSubscriptionStatus(),
    );

    const chatSettings = await timer.measure("chatSettings", () => repository.getAiChatSettings());

    const isPremium = subscription.active;
    const effectiveMaxSessionsPerDay = isPremium
      ? (chatSettings.premiumMaxSessionsPerDay ?? chatConfig.maxSessionsPerDay)
      : (chatSettings.freeMaxSessionsPerDay ?? chatConfig.maxSessionsPerDay);

    const sessionsToday = await timer.measure("sessionCount", () =>
      repository.countChatSessionsToday(profile.id),
    );

    if (sessionsToday >= effectiveMaxSessionsPerDay) {
      if (isPremium) {
        return reply.status(429).send({
          error: "daily_session_limit_reached",
          message: "You've used all your AI Nutritionist sessions for today.",
          limit: effectiveMaxSessionsPerDay,
        });
      }
      return reply.status(403).send({
        error: "free_allowance_exhausted",
        message:
          "You've exhausted your free AI Nutritionist sessions for today. Subscribe to Premium for unlimited access.",
        limit: effectiveMaxSessionsPerDay,
      });
    }

    const parsed = createChatSessionRequestSchema.parse(request.body ?? {});
    const focusMealId = parsed.focusMealId;

    const healthTarget = await timer.measure("healthTarget", () =>
      repository.getHealthTarget(profile.id),
    );

    const context = await timer.measure("context", () =>
      assembleNutritionistContext(repository, healthTarget, identity.timezone, focusMealId),
    );

    const basePrompt = await timer.measure("basePrompt", () =>
      repository.getAiPrompt("nutritionist_prompt"),
    );

    const websiteContent = await timer.measure("websiteContent", () =>
      repository.getAiPrompt("website_reference_content"),
    );

    const effectiveMaxTurns = chatSettings.maxTurnsPerSession;

    const systemPrompt = buildNutritionistSystemPrompt(context, basePrompt, websiteContent, {
      toolsEnabled: true,
    });
    const suggestedPrompts = generateSuggestedPrompts(context);

    // Built from the context rather than generated. The model call this
    // replaces was 37% of all chat AI spend and produced a greeting the user
    // never answered in 44% of sessions.
    const welcomeMessageContent = ensureNonEmptyChatContent(
      buildNutritionistWelcome(context),
      EMPTY_CHAT_WELCOME_FALLBACK,
    );

    const sessionDb = await timer.measure("createDbSession", () =>
      repository.createChatSession({
        profileId: profile.id,
        maxTurns: effectiveMaxTurns,
        contextSnapshot: context,
      }),
    );

    // The database row id doubles as the public session id: it is the only
    // handle that survives the in-memory store, so a request landing on a
    // different serverless instance can still find the session.
    const sessionId = sessionDb.id;

    sessionStore.set({
      sessionId,
      profileId: profile.id,
      dbSessionId: sessionDb.id,
      context,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "assistant", content: welcomeMessageContent },
      ],
      turnCount: 0,
      maxTurns: effectiveMaxTurns,
      createdAt: Date.now(),
      expiresAt: Date.now() + chatConfig.sessionTtlMs,
    });

    await timer.measure("persistWelcome", () =>
      repository.appendChatMessage({
        sessionId: sessionDb.id,
        role: "assistant",
        content: welcomeMessageContent,
        turnNumber: 0,
      }),
    );

    request.log.info(
      {
        route: "POST /v1/chat/nutritionist/session",
        timings: timer.snapshot(),
        sessionId: sessionDb.id,
        mealsLogged: context.today.mealsLogged,
        hasFocusMeal: !!focusMealId,
      },
      "nutritionist session created",
    );

    return createChatSessionResponseSchema.parse({
      sessionId,
      welcomeMessage: {
        role: "assistant",
        content: welcomeMessageContent,
        createdAt: new Date().toISOString(),
      },
      suggestedPrompts,
      usage: {
        sessionsUsedToday: sessionsToday + 1,
        maxSessionsPerDay: effectiveMaxSessionsPerDay,
        maxTurns: effectiveMaxTurns,
      },
    });
  });

  /**
   * Rebuilds an in-memory session from Postgres.
   *
   * The store is a per-instance cache, so on serverless a session is routinely
   * absent from the instance handling a follow-up message. Everything needed to
   * continue is already persisted — the context snapshot taken at session
   * creation plus the message transcript — so a miss is recoverable rather than
   * fatal.
   *
   * Returns a reason instead of throwing so the caller can answer 404 for a
   * session that cannot be resumed and 400 for one that is simply finished.
   */
  const resumeSession = async (
    sessionId: string,
    profileId: string,
  ): Promise<
    | { ok: true; session: ActiveChatSession }
    | { ok: false; reason: "not_found" | "closed" | "expired" }
  > => {
    const stored = await repository.getResumableChatSession({ sessionId, profileId });
    if (!stored) return { ok: false, reason: "not_found" };
    if (stored.closedAt) return { ok: false, reason: "closed" };

    const createdAtMs = Date.parse(stored.createdAt);
    if (Number.isFinite(createdAtMs) && Date.now() >= createdAtMs + chatConfig.sessionTtlMs) {
      return { ok: false, reason: "expired" };
    }

    const context = stored.contextSnapshot as NutritionistContext;
    // A snapshot written by an older build (or an empty default) would produce a
    // prompt with no user data behind it. Refusing to resume is better than
    // answering from a hollow context.
    if (!context?.today || !context.weekSummary) return { ok: false, reason: "not_found" };

    const [basePrompt, websiteContent] = await Promise.all([
      repository.getAiPrompt("nutritionist_prompt"),
      repository.getAiPrompt("website_reference_content"),
    ]);

    const session: ActiveChatSession = {
      sessionId,
      profileId,
      dbSessionId: stored.id,
      context,
      messages: [
        {
          role: "system",
          content: buildNutritionistSystemPrompt(context, basePrompt, websiteContent, {
            toolsEnabled: true,
          }),
        },
        ...stored.messages.filter((message) => message.role !== "system"),
      ],
      turnCount: stored.turnCount,
      // Deliberately the value stored with the session, not the current admin
      // setting: lowering the limit must not cut off conversations already
      // under way.
      maxTurns: stored.maxTurns,
      createdAt: createdAtMs,
      expiresAt: createdAtMs + chatConfig.sessionTtlMs,
    };

    sessionStore.set(session);
    return { ok: true, session };
  };

  /** A failed or unclear check lets the message through: the prompt still applies. */
  const checkTopic = async (input: ChatTopicInput, log: FastifyBaseLogger): Promise<ChatTopic> => {
    try {
      const topic = await topicGuard.classify(input);
      if (topic) return topic;
      log.warn("nutritionist topic check returned no usable label; message allowed");
    } catch (error) {
      log.warn({ err: error }, "nutritionist topic check failed; message allowed");
    }
    return "allowed";
  };

  /** Stops waiting for a stalled check soon after the reply has settled. */
  const topicOrGrace = async (
    check: Promise<ChatTopic>,
    generation: Promise<unknown>,
    log: FastifyBaseLogger,
  ): Promise<ChatTopic> => {
    let graceTimer: NodeJS.Timeout | undefined;
    let settled = false;
    const graceExpired = new Promise<ChatTopic>((resolve) => {
      const startGrace = () => {
        if (settled) return;
        graceTimer = setTimeout(() => {
          log.warn("nutritionist topic check was too slow; message allowed");
          resolve("allowed");
        }, TOPIC_CHECK_GRACE_MS);
      };
      generation.then(startGrace, startGrace);
    });
    try {
      return await Promise.race([check, graceExpired]);
    } finally {
      settled = true;
      clearTimeout(graceTimer);
    }
  };

  const fixedReplyFor = (
    topic: Exclude<ChatTopic, "allowed">,
    session: ActiveChatSession,
  ): { content: string; endSession: boolean } => {
    if (topic === "crisis") {
      return { content: buildChatCrisisMessage(currentRequestIdentity()), endSession: false };
    }
    if (topic === "app") return { content: CHAT_APP_HELP_MESSAGE, endSession: false };

    // The transcript is the strike counter, so it survives a change of instance.
    const alreadyWarned = session.messages.some(
      (message) => message.role === "assistant" && message.content === CHAT_OFF_TOPIC_MESSAGE,
    );
    return alreadyWarned
      ? { content: CHAT_OFF_TOPIC_CLOSING_MESSAGE, endSession: true }
      : { content: CHAT_OFF_TOPIC_MESSAGE, endSession: false };
  };

  /** Undefined unless this message may add to the user's memory. */
  const createMemoryCollector = async (
    message: string,
    savingEnabled: boolean,
    supportsMemory: boolean | undefined,
    log: FastifyBaseLogger,
  ): Promise<NutritionMemoryCollector | undefined> => {
    if (!savingEnabled || !supportsMemory) return undefined;
    try {
      const memory = await repository.getUserNutritionMemory();
      return memory.enabled ? new NutritionMemoryCollector(message, memory) : undefined;
    } catch {
      log.warn("nutrition memory could not be read; replying without saving");
      return undefined;
    }
  };

  /** Runs after the reply is final. A failed save must not cost the user their reply. */
  const saveCollectedMemory = async (
    collector: NutritionMemoryCollector,
    log: FastifyBaseLogger,
  ): Promise<ChatMemoryUpdate | undefined> => {
    const { saved, needsConfirmation } = collector.result();
    let added: ChatMemoryUpdate["saved"] = [];
    if (saved.length > 0) {
      try {
        added = (await repository.addNutritionMemoryEntries(saved)).added;
      } catch {
        // The error is left out of the log: it could carry the user's preferences.
        log.error({ entryCount: saved.length }, "nutrition memory could not be saved");
      }
    }
    if (added.length === 0 && needsConfirmation.length === 0) return undefined;
    return { saved: added, needsConfirmation };
  };

  /** Generates one reply, running any lookup tools the model asks for. */
  const generateReply = async (
    session: ActiveChatSession,
    timezone: string,
    timer: ReturnType<typeof createRouteTimer>,
    memoryCollector?: NutritionMemoryCollector,
  ) => {
    const tools = memoryCollector
      ? [...NUTRITIONIST_READ_TOOLS, REMEMBER_PREFERENCE_TOOL]
      : NUTRITIONIST_READ_TOOLS;
    let result: ChatGenerateResult | null = null;
    let inputTokens: number | undefined;
    let outputTokens: number | undefined;
    let latencyMs = 0;
    let toolRounds = 0;
    const toolNames: string[] = [];

    const turnMessages: ChatProviderMessage[] = [...session.messages];
    const turnDeadline = Date.now() + TURN_TIMEOUT_BUDGET_MS;

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round += 1) {
      const isFinalRound = round === MAX_TOOL_ROUNDS;
      const remainingBudgetMs = turnDeadline - Date.now();
      if (remainingBudgetMs <= 0) {
        throw new ChatAiProviderError(
          "chat_ai_provider_timeout",
          "The nutritionist took too long to reply.",
          504,
          true,
        );
      }

      const roundResult = await timer.measure(
        round === 0 ? "aiResponse" : `aiResponseRound${round}`,
        () =>
          chatAiProvider.generateChatResponse({
            messages: turnMessages,
            maxOutputTokens: chatConfig.maxOutputTokens,
            temperature: chatConfig.temperature,
            thinkingBudget: chatConfig.thinkingBudget,
            tools,
            toolMode: isFinalRound ? "NONE" : "AUTO",
            remainingBudgetMs,
          }),
      );

      if (roundResult.inputTokens !== undefined) {
        inputTokens = (inputTokens ?? 0) + roundResult.inputTokens;
      }
      if (roundResult.outputTokens !== undefined) {
        outputTokens = (outputTokens ?? 0) + roundResult.outputTokens;
      }
      latencyMs += roundResult.latencyMs;
      result = roundResult;

      const calls = roundResult.functionCalls ?? [];
      if (calls.length === 0 || isFinalRound) {
        break;
      }

      toolRounds += 1;
      for (const call of calls) toolNames.push(call.name);

      // Preserve raw model parts (including any Gemini 2.5 thoughtSignature)
      // while keeping tool messages ephemeral for this single turn only.
      const assistantParts: ChatMessagePart[] =
        roundResult.rawParts && roundResult.rawParts.length > 0
          ? roundResult.rawParts
          : calls.map((call) => ({
              functionCall: {
                ...(call.id ? { id: call.id } : {}),
                name: call.name,
                args: call.args,
              },
            }));
      turnMessages.push({ role: "assistant", content: "", parts: assistantParts });

      const toolOutputs = await timer.measure(`toolsRound${round + 1}`, () =>
        Promise.all(
          calls.map((call) =>
            memoryCollector && call.name === REMEMBER_PREFERENCE_TOOL_NAME
              ? memoryCollector.collect(call.args)
              : executeNutritionistTool({
                  name: call.name,
                  args: call.args,
                  repository,
                  timezone,
                  dailyCalorieTarget: session.context.profile.dailyCalorieTarget,
                }),
          ),
        ),
      );

      const toolResponseParts: ChatMessagePart[] = calls.map((call, idx) => ({
        functionResponse: {
          ...(call.id ? { id: call.id } : {}),
          name: call.name,
          response: toolOutputs[idx] ?? { error: "Missing tool output" },
        },
      }));
      turnMessages.push({ role: "user", content: "", parts: toolResponseParts });
    }

    return { result, inputTokens, outputTokens, latencyMs, toolRounds, toolNames };
  };

  app.post("/v1/chat/nutritionist/message", async (request, reply) => {
    const timer = createRouteTimer();

    const body = sendChatMessageRequestSchema.parse(request.body);
    const profile = await timer.measure("profile", () => repository.getProfile());

    const [subscription, sessionsUsedToday, chatSettings] = await timer.measure("usage", () =>
      Promise.all([
        repository.getSubscriptionStatus(),
        repository.countChatSessionsToday(profile.id),
        repository.getAiChatSettings(),
      ]),
    );
    const effectiveMaxSessionsPerDay = subscription.active
      ? (chatSettings.premiumMaxSessionsPerDay ?? chatConfig.maxSessionsPerDay)
      : (chatSettings.freeMaxSessionsPerDay ?? chatConfig.maxSessionsPerDay);

    let activeSession = sessionStore.get(body.sessionId);

    if (activeSession && activeSession.profileId !== profile.id) {
      // A cached session belonging to somebody else must never be writable,
      // even though the id was guessed or replayed rather than stolen.
      return reply.status(404).send({
        error: "session_not_found",
        message: "Chat session not found or expired. Start a new one.",
      });
    }

    if (!activeSession) {
      const resumed = await timer.measure("resumeSession", () =>
        resumeSession(body.sessionId, profile.id),
      );

      if (!resumed.ok) {
        if (resumed.reason === "closed") {
          return reply.status(400).send({
            error: "turn_limit_reached",
            message: "This session is complete. Start a new chat.",
          });
        }
        return reply.status(404).send({
          error: "session_not_found",
          message: "Chat session not found or expired. Start a new one.",
        });
      }

      request.log.info(
        {
          route: "POST /v1/chat/nutritionist/message",
          sessionId: resumed.session.dbSessionId,
          turnCount: resumed.session.turnCount,
        },
        "nutritionist session resumed from database",
      );
      activeSession = resumed.session;
    }

    if (activeSession.turnCount >= activeSession.maxTurns) {
      return reply.status(400).send({
        error: "turn_limit_reached",
        message: "This session is complete. Start a new chat.",
      });
    }

    const turnNumber = activeSession.turnCount + 1;

    // Held by reference so a failed turn can remove exactly this message rather
    // than popping whatever happens to be last (see the rollback below).
    const userMessage = { role: "user" as const, content: body.message };
    activeSession.messages.push(userMessage);
    activeSession.turnCount = turnNumber;

    /**
     * Undoes the optimistic state above when a turn never produces a reply.
     *
     * The message and the turn are recorded before the model is called so the
     * provider sees the full conversation. If the call then fails, the user got
     * nothing — charging them a turn would be wrong, and leaving their message
     * in history means a retry sends it to the model twice.
     */
    const rollbackTurn = () => {
      const index = activeSession.messages.lastIndexOf(userMessage);
      if (index !== -1) activeSession.messages.splice(index, 1);
      // Guarded so a concurrent turn that already advanced the count is not
      // clobbered by this rollback.
      if (activeSession.turnCount === turnNumber) {
        activeSession.turnCount = turnNumber - 1;
      }
    };

    // Profanity / abuse is caught deterministically, never by the chat model: the
    // session is hard-ended with a firm, polite closing message.
    const isAbusive = detectChatAbuse(body.message);

    let finalAiContent: string;
    let shouldEndSession = false;
    let aiResult: ChatGenerateResult | null = null;
    let totalInputTokens: number | undefined;
    let totalOutputTokens: number | undefined;
    let totalLatencyMs = 0;
    let toolRounds = 0;
    let toolNames: string[] = [];
    let topic: ChatTopic = "allowed";
    let memoryCollector: NutritionMemoryCollector | undefined;

    const session = activeSession;
    const previousReply = [...session.messages]
      .reverse()
      .find((message) => message.role === "assistant")?.content;
    const topicCheck = () =>
      timer.measure("topicCheck", () =>
        checkTopic({ message: body.message, previousReply }, request.log),
      );

    // Someone in crisis may well swear. They get help, not a closed chat.
    if (isAbusive && (await topicCheck()) === "crisis") topic = "crisis";

    if (topic === "crisis") {
      finalAiContent = fixedReplyFor(topic, session).content;
    } else if (isAbusive) {
      finalAiContent = CHAT_ABUSE_CLOSING_MESSAGE;
      shouldEndSession = true;
      request.log.warn(
        {
          route: "POST /v1/chat/nutritionist/message",
          sessionId: activeSession.dbSessionId,
          turnNumber,
        },
        "nutritionist session ended due to user abuse",
      );
    } else {
      // Run together so the check adds little waiting time. An off-topic answer
      // may be generated, but it is discarded and never sent or stored.
      memoryCollector = await createMemoryCollector(
        body.message,
        chatSettings.memorySavingEnabled,
        body.supportsMemory,
        request.log,
      );
      const generation = generateReply(session, profile.timezone, timer, memoryCollector);
      // Its failure only matters if the reply is used, so it must not surface as
      // an unhandled rejection when a fixed reply is sent instead.
      generation.catch(() => undefined);
      topic = await topicOrGrace(topicCheck(), generation, request.log);

      if (topic !== "allowed") {
        const fixedReply = fixedReplyFor(topic, session);
        finalAiContent = fixedReply.content;
        shouldEndSession = fixedReply.endSession;
      } else {
        try {
          const turn = await generation;
          aiResult = turn.result;
          totalInputTokens = turn.inputTokens;
          totalOutputTokens = turn.outputTokens;
          totalLatencyMs = turn.latencyMs;
          toolRounds = turn.toolRounds;
          toolNames = turn.toolNames;
        } catch (error) {
          rollbackTurn();

          const providerError = error instanceof ChatAiProviderError ? error : undefined;
          request.log.error(
            {
              err: error,
              route: "POST /v1/chat/nutritionist/message",
              sessionId: activeSession.dbSessionId,
              turnNumber,
              providerCode: providerError?.code,
              retryable: providerError?.retryable ?? true,
            },
            "nutritionist reply failed; turn rolled back",
          );

          return reply.status(providerError?.statusCode ?? 502).send({
            error: providerError?.code ?? "chat_ai_provider_error",
            message: "The nutritionist could not reply just now. Please try again.",
            retryable: providerError?.retryable ?? true,
          });
        }

        finalAiContent = aiResult?.content ?? "";
        if (finalAiContent.includes("[END_SESSION]")) {
          shouldEndSession = true;
          finalAiContent = finalAiContent.replace(/\[END_SESSION\]/g, "").trim();
        }
        // Guard against an empty reply (the model returned only the [END_SESSION]
        // tag, or spent its whole output budget on thinking and produced no text)
        // which would otherwise fail contract validation. This is a degraded turn,
        // not a normal one, so it is logged loudly rather than silently swallowed.
        if (!finalAiContent.trim()) {
          request.log.warn(
            {
              route: "POST /v1/chat/nutritionist/message",
              sessionId: activeSession.dbSessionId,
              turnNumber,
              finishReason: aiResult?.finishReason,
              inputTokens: totalInputTokens,
              outputTokens: totalOutputTokens,
              maxOutputTokens: chatConfig.maxOutputTokens,
              thinkingBudget: chatConfig.thinkingBudget,
            },
            "nutritionist reply was empty; using fallback",
          );
        }
        finalAiContent = ensureNonEmptyChatContent(finalAiContent);
      }
    }

    activeSession.messages.push({ role: "assistant", content: finalAiContent });

    await timer.measure("persistUserMessage", () =>
      repository.appendChatMessage({
        sessionId: activeSession.dbSessionId,
        role: "user",
        content: body.message,
        turnNumber,
      }),
    );

    // Name the session after its first user message. A message sent in crisis is
    // left out: titles are shown in the chat list, where others may see them.
    if (turnNumber === 1 && topic !== "crisis") {
      await repository.setChatSessionTitle(
        activeSession.dbSessionId,
        deriveSessionTitle(body.message),
      );
    }

    await timer.measure("persistAiMessage", () =>
      repository.appendChatMessage({
        sessionId: activeSession.dbSessionId,
        role: "assistant",
        content: finalAiContent,
        turnNumber: turnNumber,
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        latencyMs: aiResult ? totalLatencyMs : undefined,
      }),
    );

    const collector = topic === "allowed" ? memoryCollector : undefined;
    const memoryUpdate = collector
      ? await timer.measure("saveMemory", () => saveCollectedMemory(collector, request.log))
      : undefined;

    if (turnNumber >= activeSession.maxTurns || shouldEndSession) {
      await timer.measure("closeSession", () =>
        repository.closeChatSession(activeSession.dbSessionId, turnNumber),
      );
      if (shouldEndSession) {
        activeSession.turnCount = activeSession.maxTurns;
      }
    }

    const suggestedFollowUps =
      topic === "crisis" ? [] : generateFollowUpSuggestions(finalAiContent, activeSession.context);

    request.log.info(
      {
        route: "POST /v1/chat/nutritionist/message",
        timings: timer.snapshot(),
        sessionId: activeSession.dbSessionId,
        turnNumber,
        maxTurns: activeSession.maxTurns,
        latencyMs: aiResult ? totalLatencyMs : undefined,
        inputTokens: totalInputTokens,
        outputTokens: totalOutputTokens,
        toolRounds,
        toolCallCount: toolNames.length,
        topic,
        ...(toolNames.length > 0 ? { toolNames } : {}),
        finishReason: aiResult?.finishReason,
        endedForAbuse: isAbusive && topic !== "crisis",
      },
      "nutritionist message processed",
    );

    return sendChatMessageResponseSchema.parse({
      sessionId: body.sessionId,
      reply: {
        role: "assistant",
        content: finalAiContent,
        createdAt: new Date().toISOString(),
      },
      suggestedFollowUps,
      ...(memoryUpdate ? { memory: memoryUpdate } : {}),
      usage: {
        turnNumber: activeSession.turnCount,
        maxTurns: activeSession.maxTurns,
        // Reported for real rather than as a placeholder 0, and against the
        // same premium-aware limit the session route enforces, so the client
        // is not told it has a full day's allowance left mid-conversation.
        sessionsUsedToday,
        maxSessionsPerDay: effectiveMaxSessionsPerDay,
      },
    });
  });

  app.get("/v1/chat/nutritionist/sessions", async (request) => {
    const profile = await repository.getProfile();
    const sessions = await repository.listChatSessions(profile.id, 20);

    return {
      sessions: sessions.map((s) => ({
        id: s.id,
        title: s.title ?? null,
        turnCount: s.turnCount,
        createdAt: s.createdAt,
        closedAt: s.closedAt ?? null,
      })),
    };
  });

  app.get("/v1/chat/nutritionist/sessions/:sessionId/messages", async (request, reply) => {
    const params = request.params as { sessionId: string };
    const history = await repository.getChatHistory(params.sessionId);

    if (!history) {
      return reply.status(404).send({
        error: "session_not_found",
        message: "Chat session not found.",
      });
    }

    const toIso = (d: string | null | undefined): string => {
      if (!d) return new Date().toISOString();
      try {
        return new Date(d).toISOString();
      } catch {
        return new Date().toISOString();
      }
    };

    return chatHistoryResponseSchema.parse({
      ...history,
      sessionId: params.sessionId,
      createdAt: toIso(history.createdAt),
      messages: history.messages.map((m) => ({
        role: m.role,
        content: m.content,
        createdAt: toIso(m.createdAt),
      })),
    });
  });

  app.delete("/v1/chat/nutritionist/sessions", async (request, reply) => {
    const profile = await repository.getProfile();
    const body = deleteChatSessionsRequestSchema.parse(request.body ?? {});
    await repository.deleteChatSessions(profile.id, body.sessionIds);
    return reply.status(204).send();
  });
};
