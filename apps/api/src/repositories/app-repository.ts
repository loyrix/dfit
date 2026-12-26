import type { NutritionMemoryEntry } from "@logmyplate/contracts";
import type {
  FoodRecord,
  FoodSearchResult,
  MacroTotals,
  MealImageSummary,
  MealItemNutrition,
  MealSummary,
  ScanCreditState,
} from "@logmyplate/domain";
import type { AiProviderRunMetadata } from "../services/ai-provider.js";
import type {
  ActivityLevel,
  BmiCategory,
  HealthGoal,
  HealthSex,
} from "../services/health-targets.js";

export type AiChatSettings = {
  key: string;
  maxTurnsPerSession: number;
  /**
   * @deprecated The session greeting is built deterministically from the
   * user's context (see `buildNutritionistWelcome`), so nothing reads this any
   * more. Retained so saved values survive and the admin form keeps working.
   */
  welcomeMessagePrompt: string;
  freeMaxSessionsPerDay: number;
  premiumMaxSessionsPerDay: number;
  /** Whether chat may save memory, for app versions that support it. */
  memorySavingEnabled: boolean;
  updatedBy?: string;
  updatedAt: string;
};

export type Profile = {
  id: string;
  authMethod: "anonymous" | "apple" | "google" | "email";
  email?: string;
  timezone: string;
  linkedAt?: string;
  createdAt: string;
};

export type AccountSession = {
  profile: Profile;
  accessToken: string;
  expiresAt: string;
};

export type PasswordResetRequest = {
  email: string;
  code: string;
  expiresAt: string;
};

export type OAuthAccountInput = {
  provider: "apple" | "google";
  providerSubject: string;
  email?: string;
  emailVerified?: boolean;
  displayName?: string;
};

export class AccountAuthError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode = 400,
  ) {
    super(message);
    this.name = "AccountAuthError";
  }
}

export type ScanSession = {
  id: string;
  profileId: string;
  installId?: string;
  platform?: "ios" | "android";
  appVersion?: string;
  appBuild?: number;
  status: "prepared" | "analyzing" | "ready_for_review" | "confirmed" | "cancelled" | "failed";
  creditReason?: "free" | "rewarded" | "premium";
  analyzedResponse?: unknown;
  aiProviderRun?: AiProviderRunMetadata;
  userHint?: string;
  imageMimeType?: string;
  imageByteSize?: number;
  imageBucket?: string;
  imageObjectKey?: string;
  imageHash?: string;
  imageHashAlgorithm?: "sha256:v1";
  createdAt: string;
};

export type ScanAnalysisCacheRecord = {
  profileId: string;
  imageHash: string;
  hashAlgorithm: "sha256:v1";
  imageMimeType?: string;
  imageByteSize?: number;
  analyzedResponse: unknown;
  createdAt: string;
  updatedAt: string;
};

export type UpsertScanAnalysisCacheInput = Omit<ScanAnalysisCacheRecord, "createdAt" | "updatedAt">;

export type IdempotencyRecord = {
  responseStatus: number;
  responseBody: unknown;
  createdAt: number;
};

export type CreateMealInput = {
  profileId?: string;
  mealType: MealSummary["mealType"];
  title: string;
  loggedAt?: string;
  source?: "manual" | "ai_scan";
  scanSessionId?: string;
  /** Model commentary captured at scan time, stored so meal detail can show it. */
  advice?: unknown;
  items: Array<
    Omit<MealItemNutrition, "foodId"> & {
      foodId?: string;
      /**
       * Whether the user changed this item away from what the AI suggested.
       * Omitted for manual meals, where there is no AI suggestion to differ from.
       */
      userEdited?: boolean;
    }
  >;
};

export type UpdateMealInput = Omit<
  CreateMealInput,
  "profileId" | "loggedAt" | "source" | "scanSessionId"
>;

export type ConfirmedScanFoodLearningItem = {
  name: string;
  aliases?: string[];
  quantity: number;
  unit: MealItemNutrition["portion"]["unit"];
  estimatedGrams: number;
  confidence?: number;
  nutrition: MacroTotals;
};

export type LearnFoodsFromConfirmedScanInput = {
  scanId: string;
  region?: string;
  predictedItems: ConfirmedScanFoodLearningItem[];
  confirmedItems: ConfirmedScanFoodLearningItem[];
};

/**
 * One audited difference between what the AI suggested and what the user
 * confirmed. `before` is absent for items the user added, `after` is absent for
 * items the user deleted.
 */
export type ScanCorrectionRecord = {
  kind: "item_added" | "item_removed" | "item_changed";
  before?: unknown;
  after?: unknown;
};

export type RecordScanCorrectionsInput = {
  scanId: string;
  corrections: ScanCorrectionRecord[];
};

export type AttachMealImageInput = Omit<MealImageSummary, "imageId" | "createdAt">;

export type MealDeletionPlan = {
  mealId: string;
  storedObjects: StoredObjectDeletionTarget[];
  scanSessionId?: string;
};

export type StoredObjectDeletionTarget = {
  bucket: string;
  objectKey: string;
};

export type ProfileDeletionPlan = {
  profileId: string;
  storedObjects: StoredObjectDeletionTarget[];
};

export type RewardedAdCompletionInput = {
  provider: "admob";
  placement: "scan_unlock";
  adUnitId?: string;
  transactionId?: string;
  verificationToken?: string;
  rewardType?: string;
  rewardAmount?: number;
};

export type RewardedAdServerVerificationInput = {
  provider: "admob";
  transactionId: string;
  profileId?: string;
  adUnitId?: string;
  customData?: string;
  rewardType?: string;
  rewardAmount?: number;
  signatureKeyId?: string;
  rawQuery: Record<string, string>;
};

export type RewardedAdServerVerification = {
  transactionId: string;
  profileId?: string;
  adUnitId?: string;
  customData?: string;
  rewardType?: string;
  rewardAmount?: number;
};

export type RewardedAdCreditResult = {
  grantedScan: boolean;
  adsWatchedToday: number;
  adsNeededForNextScan: number;
  scansGrantedToday: number;
  dailyScanLimit: number;
  adsPerScan: number;
  quota: ScanCreditState;
};

export type RewardedAdProgressState = Omit<RewardedAdCreditResult, "grantedScan" | "quota">;

export type SubscriptionStatusValue =
  | "active"
  | "inactive"
  | "expired"
  | "cancelled"
  | "billing_issue"
  | "unknown";

export type SubscriptionStore = "app_store" | "play_store" | "stripe" | "promotional" | "unknown";

export type SubscriptionUsageState = {
  monthlyLimit: number;
  dailyLimit: number;
  usedThisPeriod: number;
  usedToday: number;
  remainingThisPeriod: number;
  remainingToday: number;
  premiumRemaining: number;
};

export type SubscriptionStatusState = {
  appUserId: string;
  entitlementId: string;
  active: boolean;
  status: SubscriptionStatusValue;
  store?: SubscriptionStore;
  productId?: string;
  currentPeriodStart?: string;
  currentPeriodEnd?: string;
  willRenew?: boolean;
  usage: SubscriptionUsageState;
};

export type UpsertSubscriptionEntitlementInput = {
  appUserId: string;
  entitlementId: string;
  status: SubscriptionStatusValue;
  store?: SubscriptionStore;
  productId?: string;
  currentPeriodStart?: string;
  currentPeriodEnd?: string;
  willRenew?: boolean;
  environment?: string;
  latestEventId?: string;
  rawPayload?: unknown;
};

export type RecordSubscriptionEventInput = {
  eventId: string;
  appUserId: string;
  entitlementId?: string;
  eventType: string;
  productId?: string;
  store?: SubscriptionStore;
  environment?: string;
  purchasedAt?: string;
  expirationAt?: string;
  rawPayload: unknown;
};

export type PushTokenRegistrationInput = {
  provider: "fcm" | "apns";
  token: string;
  platform?: "ios" | "android";
  permissionStatus?: "authorized" | "provisional" | "denied" | "not_determined" | "unknown";
  apnsSandbox?: boolean;
};

export type PushTokenRegistrationResult = {
  profileId: string;
  installId: string;
  provider: "fcm" | "apns";
  platform: "ios" | "android";
  registeredAt: string;
};

export type InstallAttributionInput = {
  source: string | null;
  medium: string | null;
  campaign: string | null;
  referrerRaw: string | null;
  analyticsInstanceId: string | null;
};

export type ListMealsInput = {
  fromDate?: string;
  toDate?: string;
  limit?: number;
};

export type DailyMealAggregate = {
  date: string;
  mealCount: number;
  totals: MacroTotals;
};

export type UserNutritionMemory = {
  /** When false, nothing is saved from chat and stored entries are not used. */
  enabled: boolean;
  dietaryPreferences: string[];
  allergies: string[];
  dislikedFoods: string[];
  coachingNotes: string[];
  updatedAt?: string;
};

export type UpsertUserNutritionMemoryInput = Partial<Omit<UserNutritionMemory, "updatedAt">>;

export type AddNutritionMemoryEntriesResult = {
  memory: UserNutritionMemory;
  /** Entries that were new. Ones already stored are left out. */
  added: NutritionMemoryEntry[];
  /** Entries refused because their list is full. */
  rejected: NutritionMemoryEntry[];
};

export type NutritionTrendsInput = {
  fromDate: string;
  toDate: string;
  dailyCalorieTarget?: number;
};

export type NutritionTrendsSummary = {
  fromDate: string;
  toDate: string;
  activeDays: number;
  totalMeals: number;
  averagesPerTrackedDay: {
    calories: number;
    proteinG: number;
    carbsG: number;
    fatG: number;
    fiberG: number;
  };
  calorieTargetAdherencePct?: number;
  weekdayVsWeekend: {
    weekdayTrackedDays: number;
    weekdayAvgCalories: number;
    weekendTrackedDays: number;
    weekendAvgCalories: number;
  };
  mealTypeBreakdown: Array<{
    mealType: MealSummary["mealType"];
    mealCount: number;
    avgCalories: number;
    calorieSharePct: number;
  }>;
};

export type FrequentFoodsInput = {
  days?: number;
  limit?: number;
  now?: Date;
};

export type FrequentFoodSummary = {
  displayName: string;
  count: number;
  avgCalories: number;
  avgProteinG: number;
};

export type SearchMealHistoryInput = {
  query: string;
  fromDate: string;
  toDate: string;
  limit?: number;
};

export type HealthFocus = "diabetes" | "blood_pressure" | "cholesterol" | "pcos";

export type ProfileHealthTarget = {
  profileId: string;
  heightCm: number;
  weightKg: number;
  ageYears: number;
  sex: HealthSex;
  activityLevel: ActivityLevel;
  goal: HealthGoal;
  bmi: number;
  bmiCategory: BmiCategory;
  bmrCalories: number;
  dailyCalorieTarget: number;
  formula: string;
  /**
   * Optional health focus areas. These change the wording around a Plate Score,
   * never the number.
   */
  healthFocus: HealthFocus[];
  /**
   * Part A9. Present only when the user set their own macro split, which then
   * replaces the computed centres outright.
   */
  customMacroSplit?: { carbsPct: number; fatPct: number; proteinPct: number };
  createdAt: string;
  updatedAt: string;
};

export type UpsertProfileHealthTargetInput = Omit<
  ProfileHealthTarget,
  "profileId" | "createdAt" | "updatedAt"
>;

export interface AppRepository {
  getProfile(): Promise<Profile>;
  deactivateProfile(): Promise<boolean>;
  getProfileDeletionPlan(): Promise<ProfileDeletionPlan>;
  deleteProfile(): Promise<boolean>;
  getHealthTarget(profileId?: string): Promise<ProfileHealthTarget | undefined>;
  upsertHealthTarget(input: UpsertProfileHealthTargetInput): Promise<ProfileHealthTarget>;
  signUpWithEmail(input: { email: string; password: string }): Promise<AccountSession>;
  loginWithEmail(input: { email: string; password: string }): Promise<AccountSession>;
  requestPasswordReset(input: { email: string }): Promise<PasswordResetRequest | undefined>;
  resetPasswordWithCode(input: {
    email: string;
    code: string;
    password: string;
  }): Promise<AccountSession>;
  signInWithOAuth(input: OAuthAccountInput): Promise<AccountSession>;
  revokeSession(token: string): Promise<void>;
  searchFoods(query: string): Promise<FoodSearchResult[]>;
  getFood(foodId: string): Promise<FoodRecord | undefined>;
  findFoodByBarcode(barcode: string): Promise<FoodRecord | undefined>;
  saveFoodWithBarcode(food: FoodRecord): Promise<FoodRecord>;
  getQuota(): Promise<ScanCreditState>;
  getSubscriptionStatus(): Promise<SubscriptionStatusState>;
  upsertSubscriptionEntitlement(
    input: UpsertSubscriptionEntitlementInput,
  ): Promise<SubscriptionStatusState>;
  recordSubscriptionEvent(input: RecordSubscriptionEventInput): Promise<boolean>;
  getRewardedAdProgress(dailyScanLimit?: number): Promise<RewardedAdProgressState>;
  consumeCredit(reason: "free" | "rewarded" | "premium"): Promise<ScanCreditState>;
  recordRewardedAdServerVerification(
    input: RewardedAdServerVerificationInput,
  ): Promise<RewardedAdServerVerification>;
  findRewardedAdServerVerification(input: {
    profileId: string;
    customData: string;
  }): Promise<RewardedAdServerVerification | undefined>;
  completeRewardedAd(
    input: RewardedAdCompletionInput,
    dailyScanLimit?: number,
  ): Promise<RewardedAdCreditResult>;
  registerPushToken(input: PushTokenRegistrationInput): Promise<PushTokenRegistrationResult>;
  /**
   * Records where this install came from. First touch wins: once a device has a
   * source it is never overwritten, so a later organic app open cannot erase the
   * campaign that actually produced the install.
   *
   * Resolves to false when there was nothing new to store.
   */
  recordInstallAttribution(input: InstallAttributionInput): Promise<boolean>;
  createMeal(input: CreateMealInput): Promise<MealSummary>;
  attachMealImage(mealId: string, input: AttachMealImageInput): Promise<MealSummary | undefined>;
  learnFoodsFromConfirmedScan(input: LearnFoodsFromConfirmedScanInput): Promise<void>;
  recordScanCorrections(input: RecordScanCorrectionsInput): Promise<void>;
  updateMeal(mealId: string, input: UpdateMealInput): Promise<MealSummary | undefined>;
  listMeals(input?: ListMealsInput): Promise<MealSummary[]>;
  summarizeMealsByDate(input?: ListMealsInput): Promise<DailyMealAggregate[]>;
  listMealDates(): Promise<string[]>;
  getNutritionTrends(input: NutritionTrendsInput): Promise<NutritionTrendsSummary>;
  getFrequentFoods(input?: FrequentFoodsInput): Promise<FrequentFoodSummary[]>;
  searchMealHistory(input: SearchMealHistoryInput): Promise<MealSummary[]>;
  getUserNutritionMemory(): Promise<UserNutritionMemory>;
  upsertUserNutritionMemory(input: UpsertUserNutritionMemoryInput): Promise<UserNutritionMemory>;
  addNutritionMemoryEntries(
    entries: NutritionMemoryEntry[],
  ): Promise<AddNutritionMemoryEntriesResult>;
  /** Removes every entry, including copies kept with past chats. The on/off choice stays. */
  clearUserNutritionMemory(): Promise<void>;
  getMeal(mealId: string): Promise<MealSummary | undefined>;
  getMealDeletionPlan(mealId: string): Promise<MealDeletionPlan | undefined>;
  deleteMeal(mealId: string): Promise<boolean>;
  prepareScan(profileId?: string): Promise<ScanSession>;
  getScan(scanId: string): Promise<ScanSession | undefined>;
  updateScan(scan: ScanSession): Promise<void>;
  findScanAnalysisCache(input: {
    profileId: string;
    imageHash: string;
    hashAlgorithm: "sha256:v1";
  }): Promise<ScanAnalysisCacheRecord | undefined>;
  upsertScanAnalysisCache(input: UpsertScanAnalysisCacheInput): Promise<ScanAnalysisCacheRecord>;
  countNoFoodScanAttemptsSince(sinceIso: string): Promise<number>;
  getIdempotent(key: string): Promise<IdempotencyRecord | undefined>;
  setIdempotent(
    key: string,
    record: Omit<IdempotencyRecord, "createdAt">,
    method: string,
    path: string,
  ): Promise<void>;
  getAiPrompt(key: string): Promise<string | undefined>;
  getAiChatSettings(): Promise<AiChatSettings>;

  // Chat
  countChatSessionsToday(profileId: string): Promise<number>;
  createChatSession(input: {
    profileId: string;
    maxTurns: number;
    contextSnapshot: unknown;
  }): Promise<{ id: string; sessionDate: string; createdAt: string }>;
  /**
   * Loads a session so an API instance that never held it in memory can resume
   * it. Returns undefined when the session does not exist, belongs to another
   * profile, or has been soft-deleted; a closed session is returned with
   * `closedAt` set so the caller can tell "finished" apart from "not found".
   */
  getResumableChatSession(input: { sessionId: string; profileId: string }): Promise<
    | {
        id: string;
        turnCount: number;
        maxTurns: number;
        contextSnapshot: unknown;
        createdAt: string;
        closedAt?: string;
        messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
      }
    | undefined
  >;
  closeChatSession(sessionId: string, turnCount: number): Promise<void>;
  setChatSessionTitle(sessionId: string, title: string): Promise<void>;
  appendChatMessage(input: {
    sessionId: string;
    role: "system" | "user" | "assistant";
    content: string;
    turnNumber: number;
    inputTokens?: number;
    outputTokens?: number;
    latencyMs?: number;
  }): Promise<void>;
  getChatHistory(sessionId: string): Promise<
    | {
        messages: Array<{ role: string; content: string; createdAt: string }>;
        turnCount: number;
        maxTurns: number;
        createdAt: string;
      }
    | undefined
  >;
  listChatSessions(
    profileId: string,
    limit?: number,
  ): Promise<
    Array<{
      id: string;
      title?: string;
      turnCount: number;
      createdAt: string;
      closedAt?: string;
    }>
  >;
  deleteChatSessions(profileId: string, sessionIds: string[]): Promise<void>;
}
