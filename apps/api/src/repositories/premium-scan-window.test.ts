import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryStore } from "./in-memory-store.js";

const setup = async (start?: string, end?: string) => {
  const store = new InMemoryStore();
  const profile = await store.getProfile();
  await store.upsertSubscriptionEntitlement({
    appUserId: profile.id,
    entitlementId: "premium",
    status: "active",
    currentPeriodStart: start,
    currentPeriodEnd: end,
  });
  const usage = async () => (await store.getSubscriptionStatus()).usage;
  const scanDaily = async (from: string, days: number) => {
    for (let day = 0; day < days; day += 1) {
      vi.setSystemTime(Date.parse(from) + day * 86_400_000);
      for (let scan = 0; scan < 10; scan += 1) await store.consumeCredit("premium");
    }
  };
  return { store, usage, scanDaily };
};

describe("premium scan limit", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-12-26T06:00:00Z");
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["quarterly", "2027-03-26T06:00:00Z"],
    ["annual", "2027-12-26T06:00:00Z"],
    ["ten-year grant", "2036-12-26T06:00:00Z"],
  ])("resets every month on a %s period", async (_name, end) => {
    const { usage, scanDaily } = await setup("2026-12-26T06:00:00Z", end);

    await scanDaily("2026-12-26T06:00:00Z", 30);
    vi.setSystemTime("2027-01-25T06:00:00Z");
    expect(await usage()).toMatchObject({ usedThisPeriod: 300, premiumRemaining: 0 });

    vi.setSystemTime("2027-01-26T06:00:00Z");
    expect(await usage()).toMatchObject({
      monthlyLimit: 300,
      usedThisPeriod: 0,
      premiumRemaining: 10,
    });
  });

  it("keeps the daily limit and stops at the end of the subscription", async () => {
    const { store, usage, scanDaily } = await setup("2026-12-26T06:00:00Z", "2027-12-26T06:00:00Z");
    await scanDaily("2027-02-10T06:00:00Z", 1);
    expect(await usage()).toMatchObject({ usedToday: 10, premiumRemaining: 0 });

    vi.setSystemTime("2027-12-26T06:00:01Z");
    expect(await store.getSubscriptionStatus()).toMatchObject({
      active: false,
      usage: { premiumRemaining: 0 },
    });
  });

  it("uses calendar months for grants without dates", async () => {
    const { usage, scanDaily } = await setup();
    await scanDaily("2026-12-30T06:00:00Z", 2);
    expect((await usage()).usedThisPeriod).toBe(20);
    vi.setSystemTime("2027-01-01T06:00:00Z");
    expect((await usage()).usedThisPeriod).toBe(0);
  });

  it("counts a scan on the purchase day when that is another date in UTC", async () => {
    // 20:00 UTC is already the 27th in India, the default profile timezone.
    vi.setSystemTime("2026-12-26T20:00:00Z");
    const { store, usage } = await setup("2026-12-26T20:00:00Z", "2027-12-26T20:00:00Z");
    await store.consumeCredit("premium");
    expect(await usage()).toMatchObject({ usedThisPeriod: 1, usedToday: 1 });
    vi.setSystemTime("2027-01-26T06:00:00Z");
    expect((await usage()).usedThisPeriod).toBe(1);
    vi.setSystemTime("2027-01-26T20:00:00Z");
    expect((await usage()).usedThisPeriod).toBe(0);
  });
});
