import type { StreakSummaryContract } from "@logmyplate/contracts";
import type { AppRepository, Profile } from "../repositories/app-repository.js";
import type { EngagementPolicyConfig } from "./engagement-policy.js";
import {
  countCurrentStreak,
  countLongestStreak,
  localDateForTimezone,
} from "./nutritionist-dates.js";

export const buildStreakSummary = async (
  repository: AppRepository,
  profile: Profile,
  policy: EngagementPolicyConfig,
  now = new Date(),
): Promise<StreakSummaryContract> => {
  const uniqueMealDates = new Set(await repository.listMealDates());
  const sortedMealDates = [...uniqueMealDates].sort();
  const today = localDateForTimezone(now, profile.timezone);
  const todayLogged = uniqueMealDates.has(today);
  const currentStreakDays = countCurrentStreak(uniqueMealDates, today, todayLogged);
  const longestStreakDays = countLongestStreak(sortedMealDates);
  const milestones = [...policy.streaks.milestones].sort((left, right) => left.days - right.days);
  const nextMilestone = milestones.find((milestone) => milestone.days > currentStreakDays) ?? null;
  const achievedMilestone =
    [...milestones].reverse().find((milestone) => milestone.days <= currentStreakDays) ?? null;

  return {
    enabled: policy.streaks.enabled,
    currentStreakDays,
    longestStreakDays,
    todayLogged,
    lastLoggedDate: sortedMealDates.at(-1) ?? null,
    nextMilestoneDays: nextMilestone?.days ?? null,
    daysUntilNextMilestone: nextMilestone ? Math.max(0, nextMilestone.days - currentStreakDays) : 0,
    nextRewardScans:
      policy.streaks.scanRewards.enabled && nextMilestone ? nextMilestone.scanRewardAmount : 0,
    achievedMilestoneDays: achievedMilestone?.days ?? null,
    achievedMilestoneTitle: achievedMilestone?.title ?? null,
    achievedMilestoneBody: achievedMilestone?.body ?? null,
  };
};
