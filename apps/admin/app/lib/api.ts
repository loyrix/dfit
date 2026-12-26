import "server-only";

import { randomUUID } from "node:crypto";

import { requireAdminSession } from "./session";

export type ScanFunnelStage = {
  started: number;
  analyzed: number;
  readyForReview: number;
  confirmed: number;
  failed: number;
};

export type AdminOverview = {
  profiles: number;
  accountProfiles: number;
  scans: number;
  failedScans: number;
  confirmedScans?: number;
  scanFunnel?: {
    today: ScanFunnelStage;
    last7d: ScanFunnelStage;
  };
  meals: number;
  activeNotices: number;
  installs?: number;
  newInstallsToday?: number;
  activeInstalls24h?: number;
  activeInstalls7d?: number;
  inactiveInstalls30d?: number;
  scanActiveProfilesToday?: number;
  mealActiveProfilesToday?: number;
  dailyActivity?: Array<{
    date: string;
    activeProfiles: number;
    scans: number;
    mealProfiles: number;
    meals: number;
  }>;
  platforms?: Array<{
    platform: "ios" | "android";
    installs: number;
    newInstallsToday: number;
    activeInstallsToday: number;
    activeInstalls24h: number;
    activeInstalls7d: number;
    scans: number;
    aiRuns: number;
    aiCostInr: number;
  }>;
  dailyPlatformActivity?: Array<{
    date: string;
    platform: "ios" | "android";
    activeInstalls: number;
    installs: number;
    scans: number;
    aiRuns: number;
    aiCostInr: number;
  }>;
  appBuilds?: Array<{
    platform: "ios" | "android";
    appVersion: string;
    appBuild: number;
    installs: number;
    activeInstalls7d: number;
    lastSeenAt?: string;
  }>;
};

export type PageInfo = {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasPreviousPage: boolean;
  hasNextPage: boolean;
  sort: string;
  direction: "asc" | "desc";
  isClientFallback?: boolean;
};

export type AiCostData = {
  generatedAt: string;
  days: number;
  usdToInr: number;
  overall: {
    runs: number;
    scans: number;
    successfulRuns: number;
    successfulScans: number;
    failedRuns: number;
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    costUsd: number;
    costInr: number;
    averageRunCostInr: number;
    averageCostInr: number;
    runsPerTenInr: number;
    scansPerTenInr: number;
    averageLatencyMs: number | null;
    averageConfidence: number | null;
    confirmedScans?: number;
    cachedScans?: number;
  };
  daily: Array<{
    date: string;
    runs: number;
    scans: number;
    costInr: number;
    averageRunCostInr: number;
    averageCostInr: number;
  }>;
  platforms: Array<{
    platform: "ios" | "android" | "unknown";
    runs: number;
    scans: number;
    inputTokens: number;
    outputTokens: number;
    costInr: number;
    averageRunCostInr: number;
    averageCostInr: number;
    runsPerTenInr: number;
    scansPerTenInr: number;
  }>;
  appBuilds: Array<{
    platform: "ios" | "android" | "unknown";
    appVersion: string;
    appBuild: number;
    runs: number;
    scans: number;
    inputTokens: number;
    outputTokens: number;
    costInr: number;
    averageRunCostInr: number;
    averageCostInr: number;
    runsPerTenInr: number;
    scansPerTenInr: number;
  }>;
  models: Array<{
    provider: string;
    model: string;
    runs: number;
    scans: number;
    inputTokens: number;
    outputTokens: number;
    costInr: number;
    averageRunCostInr: number;
    averageCostInr: number;
    runsPerTenInr: number;
    scansPerTenInr: number;
  }>;
  recentRuns: Array<{
    createdAt: string;
    platform: "ios" | "android" | "unknown";
    appVersion: string;
    appBuild: number;
    provider: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    costInr: number;
    latencyMs: number | null;
    confidence: number | null;
    success: boolean;
  }>;
};

export type AdminUser = {
  id: string;
  authMethod: string;
  email?: string;
  displayName?: string;
  identityProvider?: string;
  providerSubject?: string;
  timezone: string;
  device?: {
    timezone?: string;
    region?: string;
    locale?: string;
    platform?: string;
    appVersion?: string;
    appBuild?: number;
    lastSeenAt?: string;
  };
  linkedAt?: string;
  deletionRequestedAt?: string;
  deactivatedAt?: string;
  deletedAt?: string;
  lifecycleEventId?: string;
  lifecycleEventType?: string;
  lifecycleActor?: string;
  lifecycleReason?: string;
  createdAt: string;
  updatedAt: string;
  lastScanAt?: string;
  quota: { freeRemaining: number; rewardedRemaining: number; premiumRemaining: number };
  stats: { meals: number; scans: number; failedScans: number; grants: number };
  grants?: AdminGrant[];
  recentScans?: AdminScan[];
  lifecycleEvents?: AdminLifecycleEvent[];
  noFoodLimit?: AdminNoFoodScanLimit;
};

export type AdminGrant = {
  id: string;
  profileId: string;
  creditType: string;
  amount: number;
  reason: string;
  actor: string;
  createdAt: string;
};

export type AdminNoFoodScanLimit = {
  attemptsLast24h: number;
  latestResetId?: string;
  latestResetReason?: string;
  latestResetActor?: string;
  latestResetAt?: string;
  resets: AdminNoFoodScanLimitReset[];
};

export type AdminNoFoodScanLimitReset = {
  id: string;
  profileId: string;
  reason: string;
  actor: string;
  resetAt: string;
  createdAt: string;
};

export type AdminLifecycleEvent = {
  id: string;
  profileId: string;
  eventType: "deactivated" | "deleted";
  actorType: string;
  actor: string;
  reason?: string;
  authMethod?: string;
  email?: string;
  displayName?: string;
  identityProvider?: string;
  providerSubject?: string;
  profileTimezone?: string;
  installId?: string;
  platform?: string;
  appVersion?: string;
  appBuild?: number;
  deviceTimezone?: string;
  deviceRegion?: string;
  deviceLocale?: string;
  scanCount: number;
  failedScanCount: number;
  mealCount: number;
  profileCreatedAt?: string;
  profileUpdatedAt?: string;
  createdAt: string;
};

export type AdminScan = {
  id: string;
  profileId?: string;
  installId?: string;
  platform?: string;
  appVersion?: string;
  appBuild?: number;
  profileEmail?: string;
  profileDisplayName?: string;
  profileAuthMethod?: string;
  profileTimezone?: string;
  deviceTimezone?: string;
  deviceRegion?: string;
  deviceLocale?: string;
  status: string;
  creditReason?: string;
  userHint?: string;
  image?: {
    mimeType?: string;
    byteSize?: number;
    bucket?: string;
    objectKey: string;
    url?: string;
  };
  ai?: {
    provider?: string;
    model: string;
    promptVersion?: string;
    latencyMs?: number;
    success?: boolean;
    errorCode?: string;
    confidence?: number | null;
  };
  meal?: { id: string; title?: string };
  createdAt: string;
  updatedAt: string;
  rawAiJson?: unknown;
};

export type AdminScanCounts = {
  today: number;
  last7d: number;
  last30d: number;
  total: number;
};

export type AdminConversionSummary = {
  totalInstalls: number;
  registeredInstalls: number;
  anonymousInstalls: number;
  registrationRate: number;
};

export type AdminConversionInstall = {
  installId: string;
  platform: string;
  appVersion?: string;
  appBuild?: number;
  profileId?: string;
  authMethod?: string;
  email?: string;
  displayName?: string;
  identityProvider?: string;
  linkedAt?: string;
  profileCreatedAt?: string;
  profileUpdatedAt?: string;
  profileTimezone?: string;
  deviceTimezone?: string;
  deviceRegion?: string;
  deviceLocale?: string;
  createdAt: string;
  updatedAt: string;
  stats: {
    scans: number;
    failedScans: number;
    meals: number;
  };
};

export type AiModel = {
  key: string;
  platform: string;
  modelFamily: string;
  model: string;
  displayName: string;
  enabled: boolean;
  isDefault: boolean;
  fallbackKey?: string;
  maxOutputTokens: number;
  temperature: number;
  topP: number;
  pricing: unknown;
  notes?: string;
  updatedBy?: string;
  updatedAt: string;
};

export type AiChatSettings = {
  key: string;
  maxTurnsPerSession: number;
  welcomeMessagePrompt: string;
  freeMaxSessionsPerDay: number;
  premiumMaxSessionsPerDay: number;
  memorySavingEnabled: boolean;
  updatedBy?: string;
  updatedAt: string;
};

export type AiChatUsage = {
  totals: {
    usersOpened: number;
    usersEngaged: number;
    totalSessions: number;
    engagedSessions: number;
    abandonedSessions: number;
    totalUserMessages: number;
    sessions7d: number;
    users7d: number;
  };
  users: Array<{
    profileId: string;
    email: string | null;
    authMethod: string | null;
    sessions: number;
    engagedSessions: number;
    userMessages: number;
    assistantMessages: number;
    activeDays: number;
    firstUsedAt: string;
    lastUsedAt: string;
  }>;
};

export type AdminSubscriptions = {
  totals: {
    payments: number;
    payingUsers: number;
    grossUsd: number;
    refundedUsd: number;
    netUsd: number;
    unknownPrice: number;
    unknownNet: number;
  };
  payments: Array<{
    eventId: string;
    profileId: string | null;
    email: string | null;
    displayName: string | null;
    type: string;
    productId: string | null;
    store: string | null;
    country: string | null;
    currency: string | null;
    charged: number | null;
    priceUsd: number | null;
    taxUsd: number | null;
    storeFeeUsd: number | null;
    netUsd: number | null;
    paidAt: string;
    expiresAt: string | null;
  }>;
  subscribers: Array<{
    profileId: string;
    email: string | null;
    displayName: string | null;
    productId: string | null;
    store: string | null;
    status: string;
    active: boolean;
    willRenew: boolean | null;
    startedAt: string | null;
    endsAt: string | null;
    paidUsd: number;
  }>;
};

export type AiScanConfig = {
  thinkingBudget: number;
};

export type AiPrompt = {
  id: string;
  key: string;
  version: string;
  modelFamily: string;
  title: string;
  body: string;
  status: string;
  isActive: boolean;
  updatedBy?: string;
  publishedAt?: string;
  createdAt: string;
  updatedAt: string;
};

export type FeatureFlag = {
  key: string;
  value: unknown;
  description?: string;
  updatedBy?: string;
  updatedAt: string;
};

export type AppNotice = {
  id: string;
  title: string;
  body: string;
  severity: string;
  active: boolean;
  ctaLabel?: string;
  ctaUrl?: string;
  createdBy?: string;
  updatedBy?: string;
  createdAt: string;
  updatedAt: string;
};

export type AppUpdatePlatformPolicy = {
  latestBuild: number;
  minSupportedBuild: number;
  latestVersion: string | null;
  storeUrl: string | null;
  optionalTitle: string;
  optionalMessage: string;
  mandatoryTitle: string;
  mandatoryMessage: string;
};

export type AppUpdatePolicy = {
  enabled: boolean;
  ios: AppUpdatePlatformPolicy;
  android: AppUpdatePlatformPolicy;
};

export type EngagementNotificationScenario = {
  enabled: boolean;
  windowStart: string;
  windowEnd: string;
  secondWindowStart?: string | null;
  secondWindowEnd?: string | null;
  title: string;
  body: string;
  requiresTarget: boolean;
  onlyIfTargetNotReached: boolean;
};

export type AdminAcquisitionChannel = {
  source: string;
  medium: string | null;
  campaign: string | null;
  installs: number;
  registered: number;
};

export type AdminAcquisition = {
  channels: AdminAcquisitionChannel[];
  coverage: { totalInstalls: number; attributedInstalls: number };
};

export type EngagementAnalyticsEvents = {
  appOpen: boolean;
  bootstrapLoaded: boolean;
  tabSelected: boolean;
  scanStarted: boolean;
  scanAnalysisSucceeded: boolean;
  scanAnalysisFailed: boolean;
  scanConfirmed: boolean;
  manualMealSaved: boolean;
  mealUpdated: boolean;
  mealDeleted: boolean;
  rewardedAdStarted: boolean;
  rewardedAdEarned: boolean;
  rewardedAdFailed: boolean;
  accountGateShown: boolean;
  accountLinked: boolean;
  healthTargetSaved: boolean;
  paywallViewed: boolean;
  purchaseStarted: boolean;
  purchaseCompleted: boolean;
  purchaseFailed: boolean;
  purchaseRestored: boolean;
};

export type EngagementPolicy = {
  analytics: {
    enabled: boolean;
    firebaseEnabled: boolean;
    debugLogging: boolean;
    sampleRatePercent: number;
    events: EngagementAnalyticsEvents;
  };
  reviewPrompt: {
    enabled: boolean;
    minConfirmedScans: number;
    minActiveDays: number;
    streakDays: number;
    cooldownDays: number;
    oncePerAppVersion: boolean;
    storeUrls: {
      ios: string | null;
      android: string | null;
    };
    copy: {
      title: string;
      body: string;
      positiveLabel: string;
      negativeLabel: string;
    };
  };
  interstitialAds: {
    enabled: boolean;
    freeUsersOnly: boolean;
    premiumExcluded: boolean;
    minConfirmedScansBeforeFirstAd: number;
    scansBetweenAds: number;
    cooldownMinutes: number;
    dailyCap: number;
    adUnitIds: {
      ios: string | null;
      android: string | null;
    };
  };
  rewardedAds: {
    enabled: boolean;
    dailyScanLimit: number;
    adSuspensionDailyCredits: {
      enabled: boolean;
      registeredUsersOnly: boolean;
      freeScansPerDay: number;
      platformFreeScansPerDay: {
        ios: number;
        android: number;
      };
      startsAt: string | null;
      endsAt: string | null;
    };
  };
  admob: {
    testDeviceIds: string[];
  };
  notifications: {
    enabled: boolean;
    dailyCap: number;
    quietHours: {
      start: string;
      end: string;
    };
    scenarios: {
      breakfast: EngagementNotificationScenario;
      lunch: EngagementNotificationScenario;
      snack: EngagementNotificationScenario;
      dinner: EngagementNotificationScenario;
      targetSetup: EngagementNotificationScenario;
    };
  };
  streaks: {
    enabled: boolean;
    milestones: Array<{
      days: number;
      title: string;
      body: string;
      scanRewardAmount: number;
    }>;
    scanRewards: {
      enabled: boolean;
    };
  };
};

export type AuditEntry = {
  id: string;
  actor: string;
  action: string;
  targetType: string;
  targetId?: string;
  reason?: string;
  before: unknown;
  after: unknown;
  ipAddress?: string;
  userAgent?: string;
  createdAt: string;
};

export type AdminAdsAnalyticsBuckets = {
  today: number;
  last7d: number;
  last30d: number;
};

export type AdminAdsAnalyticsUser = {
  profileId: string;
  authMethod: string;
  email?: string;
  displayName?: string;
  platform?: string;
  ads: AdminAdsAnalyticsBuckets & { total: number };
  lastAdAt?: string;
  scansLeft: {
    free: number;
    rewarded: number;
    premium: number;
    total: number;
  };
  granted30d: {
    byAds: number;
    promo: number;
    admin: number;
    byUs: number;
  };
};

export type AdminAdsAnalytics = {
  generatedAt: string;
  totals: {
    ads: AdminAdsAnalyticsBuckets;
    watchers: AdminAdsAnalyticsBuckets;
    scansFromAds: AdminAdsAnalyticsBuckets;
    promoScans: AdminAdsAnalyticsBuckets;
    adminScans: AdminAdsAnalyticsBuckets;
    uncreditedWatches30d: number;
  };
  users: AdminAdsAnalyticsUser[];
};

export type AdminScanAccuracy = {
  summary: {
    windowDays: number;
    aiItems: number;
    editedItems: number;
    editRate: number;
    aiMeals: number;
    correctedScans: number;
    itemsAdded: number;
    itemsRemoved: number;
    itemsChanged: number;
  };
  thresholds: {
    calorieThreshold: number;
    gramThreshold: number;
    mealCalorieThreshold: number;
  };
  outlierItems: Array<{
    mealId: string;
    scanId: string | null;
    name: string;
    grams: number | null;
    calories: number | null;
    userEdited: boolean;
    loggedAt: string;
    reason: string;
  }>;
  heavyMeals: Array<{
    mealId: string;
    title: string;
    calories: number;
    loggedAt: string;
  }>;
  recentCorrections: Array<{
    scanId: string | null;
    kind: string;
    before: unknown;
    after: unknown;
    createdAt: string;
  }>;
};

export async function adminGet<T>(path: string): Promise<T> {
  return adminFetch<T>(path, { method: "GET" });
}

type AdminSendOptions = {
  idempotencyKey?: string;
  method?: string;
};

export async function adminSend<T>(
  path: string,
  body: Record<string, unknown>,
  options: AdminSendOptions | string = {},
) {
  const method = typeof options === "string" ? options : (options.method ?? "POST");
  const idempotencyKey = typeof options === "string" ? undefined : options.idempotencyKey;
  return adminFetch<T>(path, {
    method,
    headers: {
      "content-type": "application/json",
      "idempotency-key": normalizeIdempotencyKey(idempotencyKey, method),
    },
    body: JSON.stringify(body),
  });
}

async function adminFetch<T>(path: string, init: RequestInit): Promise<T> {
  // Authoritative authorization check, performed as close to the data source as
  // possible. Pages render their shell after loading data, and a shared shell is
  // not a reliable boundary under partial rendering, so gating here is what
  // actually guarantees no admin data is fetched without a session.
  await requireAdminSession();

  const response = await fetch(`${apiBaseUrl()}${path}`, {
    ...init,
    headers: {
      authorization: `Basic ${Buffer.from(`${apiUsername()}:${apiPassword()}`).toString("base64")}`,
      ...(init.headers ?? {}),
    },
    cache: "no-store",
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Admin API ${response.status}: ${text.slice(0, 400)}`);
  }

  return (await response.json()) as T;
}

function apiBaseUrl() {
  return (process.env.ADMIN_API_BASE_URL ?? process.env.API_BASE_URL ?? "http://127.0.0.1:4000")
    .trim()
    .replace(/\/$/, "");
}

function apiUsername() {
  const username = process.env.ADMIN_API_USERNAME ?? process.env.ADMIN_DASHBOARD_USERNAME;
  if (!username) throw new Error("ADMIN_API_USERNAME is required for the admin app.");
  return username;
}

function apiPassword() {
  const password = process.env.ADMIN_API_PASSWORD ?? process.env.ADMIN_DASHBOARD_PASSWORD;
  if (!password) throw new Error("ADMIN_API_PASSWORD is required for the admin app.");
  return password;
}

function normalizeIdempotencyKey(idempotencyKey: string | undefined, method: string) {
  const value = idempotencyKey?.trim();
  if (!value) return `admin:${method.toLowerCase()}:${randomUUID()}`;
  if (/[\r\n]/.test(value)) throw new Error("Invalid idempotency key.");
  return value;
}
