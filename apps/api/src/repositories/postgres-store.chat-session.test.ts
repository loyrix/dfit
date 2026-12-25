import { describe, expect, it } from "vitest";
import { PostgresStore } from "./postgres-store.js";

const snapshot = { today: { mealsLogged: 1 }, weekSummary: { activeDays: 2 } };

/** Answers the session query, then the messages query. */
const storeReturning = (contextSnapshot: unknown) => {
  const responses: unknown[][] = [
    [
      {
        id: "session_1",
        turn_count: 1,
        max_turns: 15,
        context_snapshot: contextSnapshot,
        created_at: "2026-12-25 09:00:00+00",
        closed_at: null,
      },
    ],
    [{ role: "assistant", content: "Hello" }],
  ];
  const sql = async () => responses.shift() ?? [];
  return new PostgresStore(sql as unknown as ConstructorParameters<typeof PostgresStore>[0]);
};

const resume = (contextSnapshot: unknown) =>
  storeReturning(contextSnapshot).getResumableChatSession({
    sessionId: "session_1",
    profileId: "profile_1",
  });

describe("PostgresStore resumable chat sessions", () => {
  it("reads snapshots stored as an object", async () => {
    expect((await resume(snapshot))?.contextSnapshot).toEqual(snapshot);
  });

  it("reads older snapshots stored as a JSON string", async () => {
    expect((await resume(JSON.stringify(snapshot)))?.contextSnapshot).toEqual(snapshot);
  });

  it("treats an unreadable snapshot as missing instead of throwing", async () => {
    expect((await resume("not json"))?.contextSnapshot).toBeUndefined();
  });
});
