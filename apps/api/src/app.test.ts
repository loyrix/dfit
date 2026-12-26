import { describe, expect, it } from "vitest";
import { defaultEngagementPolicyConfig, engagementPolicyConfigSchema } from "@logmyplate/contracts";
import { buildApp, type BuildAppOptions } from "./app.js";
import { currentRequestIdentity, type RequestIdentity } from "./request-context.js";
import { InMemoryStore } from "./repositories/in-memory-store.js";
import type { AdMobRewardedAdVerifier, AdMobRewardedSsvCallback } from "./services/admob-ssv.js";
import type { AiProvider, AnalyzeMealImageInput } from "./services/ai-provider.js";
import type { CreateMealInput } from "./repositories/app-repository.js";
import {
  globalFoodPhotoPromptKey,
  indiaFoodPhotoPromptKey,
} from "./services/food-photo-prompt-routing.js";
import { parseSubscriberEntitlement } from "./services/revenuecat.js";
import { analyzeWithMockProvider } from "./services/mock-ai-provider.js";
import type {
  MealImageStorage,
  StoredObjectDeletionTarget,
  StoredMealImage,
  UploadMealImageInput,
  UploadScanImageInput,
} from "./services/meal-image-storage.js";
import { DisabledMealImageStorage as DisabledStorage } from "./services/meal-image-storage.js";
import {
  OAuthVerificationError,
  type OAuthIdentityVerifier,
  type OAuthVerificationInput,
  type VerifiedOAuthIdentity,
} from "./services/oauth-identity-verifier.js";
import type {
  PasswordResetEmailInput,
  PasswordResetEmailSender,
} from "./services/password-reset-email.js";
import type { MealImageSummary } from "@logmyplate/domain";
import { MockBarcodeFoodProvider } from "./services/barcode-food-provider.js";

type AnalyzedTestItem = {
  name: string;
  quantity: number;
  unit: string;
  estimatedGrams: number;
  nutrition: unknown;
};

const testApp = (options: BuildAppOptions = {}) =>
  buildApp({
    repository: options.repository ?? new InMemoryStore(),
    mealImageStorage: options.mealImageStorage ?? new DisabledStorage(),
    ...options,
  });

const exhaustFreeScanCredits = async (
  app: Awaited<ReturnType<typeof testApp>>,
  headers: Record<string, string>,
  keyPrefix: string,
) => {
  for (let index = 1; index <= 3; index += 1) {
    await consumeOneScanCredit(app, headers, `${keyPrefix}-${index}`);
  }
};

const consumeOneScanCredit = async (
  app: Awaited<ReturnType<typeof testApp>>,
  headers: Record<string, string>,
  key: string,
) => {
  const imageBytes = Buffer.from(`${key}-image`);
  const prepared = await app.inject({
    method: "POST",
    url: "/v1/scans/prepare",
    headers: { ...headers, "idempotency-key": `${key}-prepare` },
  });
  expect(prepared.statusCode).toBe(201);

  const analyzed = await app.inject({
    method: "POST",
    url: `/v1/scans/${prepared.json().scanId}/analyze`,
    headers: { ...headers, "idempotency-key": `${key}-analyze` },
    payload: {
      hint: "dal rice",
      image: {
        mimeType: "image/jpeg",
        base64: imageBytes.toString("base64"),
        byteSize: imageBytes.byteLength,
      },
    },
  });
  expect(analyzed.statusCode).toBe(200);
};

class TestRewardedAdVerifier implements AdMobRewardedAdVerifier {
  async verifyCallbackUrl(rawUrl: string): Promise<AdMobRewardedSsvCallback> {
    const query = rawUrl.includes("?") ? rawUrl.slice(rawUrl.indexOf("?") + 1) : rawUrl;
    const rawQuery = Object.fromEntries(new URLSearchParams(query).entries());
    return {
      adNetwork: rawQuery.ad_network,
      adUnitId: rawQuery.ad_unit,
      customData: rawQuery.custom_data,
      keyId: rawQuery.key_id ?? "test-key",
      rewardAmount: rawQuery.reward_amount ? Number(rawQuery.reward_amount) : undefined,
      rewardType: rawQuery.reward_item,
      signature: rawQuery.signature ?? "test-signature",
      timestamp: rawQuery.timestamp,
      transactionId: rawQuery.transaction_id ?? "test-transaction",
      userId: rawQuery.user_id,
      rawQuery,
    };
  }
}

class TestMealImageStorage implements MealImageStorage {
  readonly enabled = true;
  readonly uploads: Array<UploadMealImageInput | UploadScanImageInput> = [];
  readonly deletes: StoredObjectDeletionTarget[] = [];

  async uploadMealImage(input: UploadMealImageInput): Promise<StoredMealImage> {
    this.uploads.push(input);
    return {
      bucket: "meal-images",
      objectKey: `profiles/${input.profileId}/meals/${input.mealId}/original.jpg`,
      mimeType: input.mimeType,
      byteSize: input.bytes.byteLength,
    };
  }

  async uploadScanImage(input: UploadScanImageInput): Promise<StoredMealImage> {
    this.uploads.push(input);
    return {
      bucket: "meal-images",
      objectKey: `profiles/${input.profileId}/scans/${input.scanId}/original.jpg`,
      mimeType: input.mimeType,
      byteSize: input.bytes.byteLength,
    };
  }

  async createSignedReadUrl(image: MealImageSummary): Promise<string> {
    return `https://images.test/${image.objectKey}`;
  }

  async deleteMealImage(image: MealImageSummary): Promise<void> {
    this.deletes.push(image);
  }

  async deleteStoredObject(target: StoredObjectDeletionTarget): Promise<void> {
    this.deletes.push(target);
  }
}

class TestOAuthVerifier implements OAuthIdentityVerifier {
  constructor(private readonly identities: Record<string, VerifiedOAuthIdentity>) {}

  async verify(input: OAuthVerificationInput): Promise<VerifiedOAuthIdentity> {
    const identity = this.identities[`${input.provider}:${input.idToken}`];
    if (!identity) {
      throw new OAuthVerificationError("invalid_oauth_token", "Invalid OAuth token.");
    }
    return identity;
  }
}

class TestPasswordResetEmailSender implements PasswordResetEmailSender {
  readonly deliveries: PasswordResetEmailInput[] = [];

  async sendPasswordResetCode(input: PasswordResetEmailInput): Promise<void> {
    this.deliveries.push(input);
  }
}

const mealPayload = (loggedAt: string) => ({
  mealType: "lunch",
  title: "Dal rice",
  loggedAt,
  items: [
    {
      displayName: "Dal",
      quantity: 1,
      unit: "katori",
      grams: 180,
      nutrition: {
        calories: 180,
        proteinG: 10.8,
        carbsG: 25.2,
        fatG: 5.4,
      },
    },
  ],
});

describe("LogMyPlate API", () => {
  it("serves health", async () => {
    const app = await testApp();
    const response = await app.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ ok: true, service: "logmyplate-api" });
    await app.close();
  });

  it("registers FCM push tokens for the current install", async () => {
    const app = await testApp();
    const response = await app.inject({
      method: "PUT",
      url: "/v1/devices/push-token",
      headers: {
        "x-logmyplate-install-id": "install-push-token",
        "x-logmyplate-platform": "ios",
      },
      payload: {
        provider: "fcm",
        token: "fcm-token-with-enough-length",
        permissionStatus: "authorized",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ registered: true });
    await app.close();
  });

  it("rejects invalid push token registration payloads", async () => {
    const app = await testApp();
    const response = await app.inject({
      method: "PUT",
      url: "/v1/devices/push-token",
      headers: { "x-logmyplate-install-id": "install-push-invalid" },
      payload: { provider: "fcm", token: "short" },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "invalid_push_token" });
    await app.close();
  });

  it("serves interactive API documentation and the raw OpenAPI document", async () => {
    const app = await testApp();
    const docs = await app.inject({ method: "GET", url: "/docs" });
    const spec = await app.inject({ method: "GET", url: "/openapi.yaml" });

    expect(docs.statusCode).toBe(200);
    expect(docs.headers["content-type"]).toContain("text/html");
    expect(spec.statusCode).toBe(200);
    expect(spec.headers["content-type"]).toContain("application/yaml");
    expect(spec.body).toContain("title: LogMyPlate API");

    await app.close();
  });

  it("can disable interactive API documentation while serving the raw OpenAPI document", async () => {
    const previousApiDocsEnabled = process.env.API_DOCS_ENABLED;
    process.env.API_DOCS_ENABLED = "false";

    const app = await testApp();
    const docs = await app.inject({ method: "GET", url: "/docs" });
    const spec = await app.inject({ method: "GET", url: "/openapi.yaml" });

    expect(docs.statusCode).toBe(404);
    expect(spec.statusCode).toBe(200);
    expect(spec.headers["content-type"]).toContain("application/yaml");
    expect(spec.body).toContain("title: LogMyPlate API");

    if (previousApiDocsEnabled === undefined) {
      delete process.env.API_DOCS_ENABLED;
    } else {
      process.env.API_DOCS_ENABLED = previousApiDocsEnabled;
    }
    await app.close();
  });

  it("keeps the admin AI cost dashboard disabled until admin credentials are configured", async () => {
    const previousUsername = process.env.ADMIN_DASHBOARD_USERNAME;
    const previousPassword = process.env.ADMIN_DASHBOARD_PASSWORD;
    delete process.env.ADMIN_DASHBOARD_USERNAME;
    delete process.env.ADMIN_DASHBOARD_PASSWORD;

    const app = await testApp();
    const response = await app.inject({ method: "GET", url: "/admin/ai-cost" });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: "admin_dashboard_disabled" });

    if (previousUsername === undefined) {
      delete process.env.ADMIN_DASHBOARD_USERNAME;
    } else {
      process.env.ADMIN_DASHBOARD_USERNAME = previousUsername;
    }
    if (previousPassword === undefined) {
      delete process.env.ADMIN_DASHBOARD_PASSWORD;
    } else {
      process.env.ADMIN_DASHBOARD_PASSWORD = previousPassword;
    }
    await app.close();
  });

  it("requires admin authorization for the chat usage report", async () => {
    const previousUsername = process.env.ADMIN_DASHBOARD_USERNAME;
    const previousPassword = process.env.ADMIN_DASHBOARD_PASSWORD;
    process.env.ADMIN_DASHBOARD_USERNAME = "test-admin";
    process.env.ADMIN_DASHBOARD_PASSWORD = "test-admin-password";

    const app = await testApp();
    // The report lists real users and their email addresses, so an
    // unauthenticated caller must never reach it.
    const blocked = await app.inject({ method: "GET", url: "/admin/ai/chat-usage" });
    expect(blocked.statusCode).toBe(401);
    const revenue = await app.inject({ method: "GET", url: "/admin/subscriptions" });
    expect(revenue.statusCode).toBe(401);

    if (previousUsername === undefined) {
      delete process.env.ADMIN_DASHBOARD_USERNAME;
    } else {
      process.env.ADMIN_DASHBOARD_USERNAME = previousUsername;
    }
    if (previousPassword === undefined) {
      delete process.env.ADMIN_DASHBOARD_PASSWORD;
    } else {
      process.env.ADMIN_DASHBOARD_PASSWORD = previousPassword;
    }
    await app.close();
  });

  it("requires admin authorization for the AI cost dashboard", async () => {
    const previousUsername = process.env.ADMIN_DASHBOARD_USERNAME;
    const previousPassword = process.env.ADMIN_DASHBOARD_PASSWORD;
    process.env.ADMIN_DASHBOARD_USERNAME = "test-admin";
    process.env.ADMIN_DASHBOARD_PASSWORD = "test-admin-password";

    const app = await testApp();
    const blocked = await app.inject({ method: "GET", url: "/admin/ai-cost" });
    const allowed = await app.inject({
      method: "GET",
      url: "/admin/ai-cost",
      headers: {
        authorization: `Basic ${Buffer.from("test-admin:test-admin-password").toString("base64")}`,
      },
    });

    expect(blocked.statusCode).toBe(401);
    expect(blocked.headers["www-authenticate"]).toContain("LogMyPlate Admin");
    expect(allowed.statusCode).toBe(200);
    expect(allowed.headers["content-type"]).toContain("text/html");
    expect(allowed.body).toContain("AI Cost Dashboard");

    if (previousUsername === undefined) {
      delete process.env.ADMIN_DASHBOARD_USERNAME;
    } else {
      process.env.ADMIN_DASHBOARD_USERNAME = previousUsername;
    }
    if (previousPassword === undefined) {
      delete process.env.ADMIN_DASHBOARD_PASSWORD;
    } else {
      process.env.ADMIN_DASHBOARD_PASSWORD = previousPassword;
    }
    await app.close();
  });

  it("requires database access for admin AI cost data", async () => {
    const previousUsername = process.env.ADMIN_DASHBOARD_USERNAME;
    const previousPassword = process.env.ADMIN_DASHBOARD_PASSWORD;
    process.env.ADMIN_DASHBOARD_USERNAME = "test-admin";
    process.env.ADMIN_DASHBOARD_PASSWORD = "test-admin-password";

    const app = await testApp();
    const response = await app.inject({
      method: "GET",
      url: "/admin/ai-cost/data",
      headers: {
        authorization: `Basic ${Buffer.from("test-admin:test-admin-password").toString("base64")}`,
      },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: "database_unavailable" });

    if (previousUsername === undefined) {
      delete process.env.ADMIN_DASHBOARD_USERNAME;
    } else {
      process.env.ADMIN_DASHBOARD_USERNAME = previousUsername;
    }
    if (previousPassword === undefined) {
      delete process.env.ADMIN_DASHBOARD_PASSWORD;
    } else {
      process.env.ADMIN_DASHBOARD_PASSWORD = previousPassword;
    }
    await app.close();
  });

  it("keeps engagement policy admin endpoints database-backed", async () => {
    const previousUsername = process.env.ADMIN_DASHBOARD_USERNAME;
    const previousPassword = process.env.ADMIN_DASHBOARD_PASSWORD;
    process.env.ADMIN_DASHBOARD_USERNAME = "test-admin";
    process.env.ADMIN_DASHBOARD_PASSWORD = "test-admin-password";

    const app = await testApp();
    const response = await app.inject({
      method: "GET",
      url: "/admin/engagement-policy",
      headers: {
        authorization: `Basic ${Buffer.from("test-admin:test-admin-password").toString("base64")}`,
      },
    });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: "database_unavailable" });

    if (previousUsername === undefined) {
      delete process.env.ADMIN_DASHBOARD_USERNAME;
    } else {
      process.env.ADMIN_DASHBOARD_USERNAME = previousUsername;
    }
    if (previousPassword === undefined) {
      delete process.env.ADMIN_DASHBOARD_PASSWORD;
    } else {
      process.env.ADMIN_DASHBOARD_PASSWORD = previousPassword;
    }
    await app.close();
  });

  it("rejects broadcast push sends without explicit operator confirmation", async () => {
    const previousUsername = process.env.ADMIN_DASHBOARD_USERNAME;
    const previousPassword = process.env.ADMIN_DASHBOARD_PASSWORD;
    process.env.ADMIN_DASHBOARD_USERNAME = "test-admin";
    process.env.ADMIN_DASHBOARD_PASSWORD = "test-admin-password";

    const fakeSql = Object.assign(
      () => {
        throw new Error("SQL should not be called for invalid push payloads.");
      },
      { end: async () => undefined },
    );
    const app = await buildApp({
      repository: new InMemoryStore(),
      sql: fakeSql as never,
    });
    const response = await app.inject({
      method: "POST",
      url: "/admin/push-notifications/send",
      headers: {
        authorization: `Basic ${Buffer.from("test-admin:test-admin-password").toString("base64")}`,
        "idempotency-key": "invalid-broadcast-push",
      },
      payload: {
        targetType: "all_active",
        title: "Meal reminder",
        body: "Open LogMyPlate and log your meal.",
        reason: "Manual push regression test",
      },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      error: "invalid_push_notification",
      issues: [
        {
          path: ["confirmAll"],
          message: "Type SEND_TO_ALL to send a broadcast push notification.",
        },
      ],
    });

    if (previousUsername === undefined) {
      delete process.env.ADMIN_DASHBOARD_USERNAME;
    } else {
      process.env.ADMIN_DASHBOARD_USERNAME = previousUsername;
    }
    if (previousPassword === undefined) {
      delete process.env.ADMIN_DASHBOARD_PASSWORD;
    } else {
      process.env.ADMIN_DASHBOARD_PASSWORD = previousPassword;
    }
    await app.close();
  });

  it("normalizes engagement policy defaults and rejects unsafe values", () => {
    const defaults = defaultEngagementPolicyConfig();

    expect(defaults.reviewPrompt.enabled).toBe(false);
    expect(defaults.interstitialAds.enabled).toBe(false);
    expect(defaults.rewardedAds.enabled).toBe(true);
    expect(defaults.rewardedAds.dailyScanLimit).toBe(5);
    expect(defaults.rewardedAds.adSuspensionDailyCredits).toEqual({
      enabled: false,
      registeredUsersOnly: true,
      freeScansPerDay: 5,
      platformFreeScansPerDay: {
        ios: 5,
        android: 3,
      },
      startsAt: null,
      endsAt: null,
    });
    expect(defaults.notifications.enabled).toBe(false);
    expect(defaults.streaks.enabled).toBe(false);
    expect(defaults.streaks.scanRewards.enabled).toBe(false);
    expect(
      engagementPolicyConfigSchema.safeParse({
        reviewPrompt: { cooldownDays: 0 },
      }).success,
    ).toBe(false);
    expect(
      engagementPolicyConfigSchema.safeParse({
        interstitialAds: { scansBetweenAds: 0 },
      }).success,
    ).toBe(false);
    expect(
      engagementPolicyConfigSchema.safeParse({
        rewardedAds: { dailyScanLimit: 0 },
      }).success,
    ).toBe(false);
    expect(
      engagementPolicyConfigSchema.safeParse({
        rewardedAds: { adSuspensionDailyCredits: { freeScansPerDay: -1 } },
      }).success,
    ).toBe(false);
    expect(
      engagementPolicyConfigSchema.safeParse({
        rewardedAds: {
          adSuspensionDailyCredits: { platformFreeScansPerDay: { android: -1 } },
        },
      }).success,
    ).toBe(false);
  });

  it("serves launch feature configuration", async () => {
    const app = await testApp();
    const response = await app.inject({ method: "GET", url: "/v1/config" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      appName: "LogMyPlate",
      scanLimits: {
        freeLifetime: 3,
        rewardedCap: 5,
        launchTotalCap: 8,
        rewardedAdsPerScan: 1,
        rewardedPeriod: "day",
      },
      features: {
        accountLink: true,
        premium: false,
      },
    });
    expect(response.json().features.imageStorage).toBe(!response.json().features.noImageStorage);
    await app.close();
  });

  it("requires idempotency for mutating endpoints", async () => {
    const app = await testApp();
    const response = await app.inject({ method: "POST", url: "/v1/scans/prepare" });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: "missing_idempotency_key" });
    await app.close();
  });

  it("prepares a scan when idempotency key is supplied", async () => {
    const app = await testApp();
    const response = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { "idempotency-key": "test-scan-prepare" },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ status: "prepared" });
    await app.close();
  });

  it("does not return empty journal weeks", async () => {
    const app = await testApp();
    const response = await app.inject({ method: "GET", url: "/v1/journal/weeks" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ weeks: [] });
    await app.close();
  });

  it("searches seeded Indian foods by Hinglish aliases", async () => {
    const app = await testApp();
    const response = await app.inject({ method: "GET", url: "/v1/foods?q=chawal" });
    expect(response.statusCode).toBe(200);
    expect(response.json().results[0]).toMatchObject({
      id: "food_cooked_rice",
      matchedAlias: "chawal",
    });
    await app.close();
  });

  it("learns high-confidence confirmed AI foods for manual search", async () => {
    const aiProvider: AiProvider = {
      async analyzeMealImage(input) {
        return {
          analysis: {
            scanId: input.scanId,
            status: "ready_for_review",
            mealType: "lunch",
            mealName: "Chicken curry",
            detectedLanguage: "en",
            items: [
              {
                id: "11111111-1111-4111-8111-111111111111",
                name: "Chicken Curry",
                aliases: ["chicken gravy"],
                quantity: 1,
                unit: "serving",
                estimatedGrams: 180,
                preparation: "home",
                confidence: 0.94,
                nutrition: {
                  calories: 330,
                  proteinG: 28,
                  carbsG: 10,
                  fatG: 20,
                },
              },
            ],
            totals: {
              calories: 330,
              proteinG: 28,
              carbsG: 10,
              fatG: 20,
            },
          },
          providerRun: {
            provider: "mock",
            model: "test-food-learning-provider",
            promptVersion: "test",
            schemaVersion: "scan_v1",
          },
        };
      },
    };
    const app = await testApp({ aiProvider });

    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { "idempotency-key": "learn-food-prepare" },
    });
    const scanId = prepared.json().scanId as string;
    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { "idempotency-key": "learn-food-analyze" },
      payload: { hint: "chicken curry" },
    });
    expect(analyzed.statusCode).toBe(200);

    const item = analyzed.json().items[0];
    const confirmed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/confirm`,
      headers: { "idempotency-key": "learn-food-confirm" },
      payload: {
        mealType: "lunch",
        title: "Chicken curry",
        items: [
          {
            name: item.name,
            quantity: item.quantity,
            unit: item.unit,
            estimatedGrams: item.estimatedGrams,
            nutrition: item.nutrition,
          },
        ],
      },
    });
    expect(confirmed.statusCode).toBe(201);

    const search = await app.inject({ method: "GET", url: "/v1/foods?q=chicken%20curry" });
    expect(search.statusCode).toBe(200);
    expect(search.json().results[0]).toMatchObject({
      canonicalName: "Chicken Curry",
      source: "logmyplate_learned",
    });
    expect(search.json().results[0].portions[0]).toMatchObject({
      unit: "serving",
      grams: 180,
    });
    await app.close();
  });

  it("does not learn low-confidence AI food items", async () => {
    const aiProvider: AiProvider = {
      async analyzeMealImage(input) {
        return {
          analysis: {
            scanId: input.scanId,
            status: "ready_for_review",
            mealType: "dinner",
            mealName: "Dragonfruit curry",
            detectedLanguage: "en",
            items: [
              {
                id: "22222222-2222-4222-8222-222222222222",
                name: "Dragonfruit Curry",
                aliases: [],
                quantity: 1,
                unit: "serving",
                estimatedGrams: 160,
                preparation: "unknown",
                confidence: 0.72,
                nutrition: {
                  calories: 210,
                  proteinG: 5,
                  carbsG: 30,
                  fatG: 8,
                },
              },
            ],
            totals: {
              calories: 210,
              proteinG: 5,
              carbsG: 30,
              fatG: 8,
            },
          },
          providerRun: {
            provider: "mock",
            model: "test-food-learning-provider",
            promptVersion: "test",
            schemaVersion: "scan_v1",
          },
        };
      },
    };
    const app = await testApp({ aiProvider });

    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { "idempotency-key": "skip-learn-food-prepare" },
    });
    const scanId = prepared.json().scanId as string;
    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { "idempotency-key": "skip-learn-food-analyze" },
      payload: { hint: "dragonfruit curry" },
    });
    expect(analyzed.statusCode).toBe(200);

    const item = analyzed.json().items[0];
    const confirmed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/confirm`,
      headers: { "idempotency-key": "skip-learn-food-confirm" },
      payload: {
        mealType: "dinner",
        title: "Dragonfruit curry",
        items: [
          {
            name: item.name,
            quantity: item.quantity,
            unit: item.unit,
            estimatedGrams: item.estimatedGrams,
            nutrition: item.nutrition,
          },
        ],
      },
    });
    expect(confirmed.statusCode).toBe(201);

    const search = await app.inject({ method: "GET", url: "/v1/foods?q=dragonfruit%20curry" });
    expect(search.statusCode).toBe(200);
    expect(search.json().results).toEqual([]);
    await app.close();
  });

  it("makes anonymous device identity available to repositories", async () => {
    let seenIdentity: RequestIdentity | undefined;
    class IdentityAwareStore extends InMemoryStore {
      override async getProfile() {
        seenIdentity = currentRequestIdentity();
        return super.getProfile();
      }
    }

    const app = await buildApp({ repository: new IdentityAwareStore() });
    const response = await app.inject({
      method: "GET",
      url: "/v1/journal/today",
      headers: {
        "x-logmyplate-install-id": "install-test",
        "x-logmyplate-app-platform": "ios",
        "x-logmyplate-app-version": "1.0.0",
        "x-logmyplate-app-build": "7",
        "x-logmyplate-locale": "en-IN",
      },
    });

    expect(response.statusCode).toBe(200);
    expect(seenIdentity).toMatchObject({
      installId: "install-test",
      platform: "ios",
      appVersion: "1.0.0",
      appBuild: 7,
      locale: "en-IN",
    });
    await app.close();
  });

  it("analyzes, confirms, and returns the meal in today journal", async () => {
    const app = await testApp();
    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { "idempotency-key": "flow-prepare" },
    });
    const scanId = prepared.json().scanId as string;

    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { "idempotency-key": "flow-analyze" },
      payload: {
        hint: "dal rice roti sabzi",
        image: {
          mimeType: "image/jpeg",
          base64: "AQID",
          byteSize: 3,
        },
      },
    });
    expect(analyzed.statusCode).toBe(200);
    expect(analyzed.json()).toMatchObject({
      status: "ready_for_review",
      mealType: "lunch",
      imageStored: false,
    });

    const analysis = analyzed.json();
    const confirmed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/confirm`,
      headers: { "idempotency-key": "flow-confirm" },
      payload: {
        mealType: analysis.mealType,
        title: analysis.mealName,
        items: analysis.items.map(
          (item: {
            name: string;
            quantity: number;
            unit: string;
            estimatedGrams: number;
            nutrition: unknown;
          }) => ({
            name: item.name,
            quantity: item.quantity,
            unit: item.unit,
            estimatedGrams: item.estimatedGrams,
            nutrition: item.nutrition,
          }),
        ),
      },
    });
    expect(confirmed.statusCode).toBe(201);
    expect(confirmed.json().meal).toMatchObject({
      id: confirmed.json().mealId,
      title: "Dal rice, roti and sabzi",
      mealType: "lunch",
    });

    const today = await app.inject({ method: "GET", url: "/v1/journal/today" });
    expect(today.statusCode).toBe(200);
    expect(today.json().meals[0]).toMatchObject({
      id: confirmed.json().mealId,
      title: "Dal rice, roti and sabzi",
    });
    await app.close();
  });

  it("analyzes and confirms a meal described in words, with no photo", async () => {
    const app = await testApp();
    const before = (await app.inject({ method: "GET", url: "/v1/quota" })).json();
    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { "idempotency-key": "text-prepare" },
    });
    const scanId = prepared.json().scanId as string;

    // Longer than a photo note is allowed to be, which is the point: with no
    // photo the text is the whole meal.
    const description =
      "For lunch I had two medium rotis with ghee, one katori of yellow dal tadka, a small " +
      "bowl of steamed basmati rice, a serving of mixed vegetable sabzi cooked in mustard oil, " +
      "a cucumber and tomato salad with lemon, and a glass of salted buttermilk after the meal " +
      "with a few roasted peanuts on the side.";
    expect(description.length).toBeGreaterThan(280);

    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { "idempotency-key": "text-analyze" },
      payload: { hint: description },
    });
    expect(analyzed.statusCode).toBe(200);
    expect(analyzed.json()).toMatchObject({ status: "ready_for_review", imageStored: false });
    expect(analyzed.json().items.length).toBeGreaterThan(0);

    // Costs a scan credit exactly as a photo does.
    const after = (await app.inject({ method: "GET", url: "/v1/quota" })).json();
    expect(after.freeRemaining).toBe(before.freeRemaining - 1);

    const analysis = analyzed.json();
    const confirmed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/confirm`,
      headers: { "idempotency-key": "text-confirm" },
      payload: {
        mealType: analysis.mealType,
        title: analysis.mealName,
        items: analysis.items.map(
          (item: {
            name: string;
            quantity: number;
            unit: string;
            estimatedGrams: number;
            nutrition: unknown;
          }) => ({
            name: item.name,
            quantity: item.quantity,
            unit: item.unit,
            estimatedGrams: item.estimatedGrams,
            nutrition: item.nutrition,
          }),
        ),
      },
    });
    expect(confirmed.statusCode).toBe(201);
    expect(confirmed.json().meal.image).toBeUndefined();
    await app.close();
  });

  it("holds a note sent with a photo to the shorter limit", async () => {
    const app = await testApp();
    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { "idempotency-key": "long-note-prepare" },
    });

    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${prepared.json().scanId}/analyze`,
      headers: { "idempotency-key": "long-note-analyze" },
      payload: {
        hint: "a".repeat(281),
        image: { mimeType: "image/jpeg", base64: "AQID", byteSize: 3 },
      },
    });
    expect(analyzed.statusCode).toBe(400);
    await app.close();
  });

  it("records no corrections when the user confirms the AI analysis unchanged", async () => {
    const repository = new InMemoryStore();
    const app = await testApp({ repository });
    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { "idempotency-key": "clean-prepare" },
    });
    const scanId = prepared.json().scanId as string;

    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { "idempotency-key": "clean-analyze" },
      payload: {
        hint: "dal rice roti sabzi",
        image: { mimeType: "image/jpeg", base64: "AQID", byteSize: 3 },
      },
    });
    const analysis = analyzed.json();

    const confirmed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/confirm`,
      headers: { "idempotency-key": "clean-confirm" },
      payload: {
        mealType: analysis.mealType,
        title: analysis.mealName,
        items: analysis.items.map((item: AnalyzedTestItem) => ({
          name: item.name,
          quantity: item.quantity,
          unit: item.unit,
          estimatedGrams: item.estimatedGrams,
          nutrition: item.nutrition,
        })),
      },
    });

    expect(confirmed.statusCode).toBe(201);
    expect(repository.listScanCorrections(scanId)).toEqual([]);
    await app.close();
  });

  it("returns a general-tier plate score when the user has no health target", async () => {
    const app = await testApp();
    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { "idempotency-key": "score-prepare" },
    });
    const scanId = prepared.json().scanId as string;

    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { "idempotency-key": "score-analyze" },
      payload: {
        hint: "dal rice roti sabzi",
        image: { mimeType: "image/jpeg", base64: "AQID", byteSize: 3 },
      },
    });

    const score = analyzed.json().plateScore;
    expect(score).toBeDefined();
    expect(score.tier).toBe("general");
    // The calorie axis needs a daily target, so it is skipped rather than guessed.
    expect(score.skipped).toContain("calorie_fit");
    expect(score.score).toBeGreaterThanOrEqual(0);
    expect(score.score).toBeLessThanOrEqual(100);
    await app.close();
  });

  it("upgrades the plate score to the personal tier once a health target exists", async () => {
    const app = await testApp();
    const installHeaders = {
      "x-logmyplate-install-id": "plate-score-account",
      "x-logmyplate-platform": "ios",
    };
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "plate-score@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);

    const accountHeaders = {
      ...installHeaders,
      authorization: `Bearer ${signup.json().accessToken}`,
    };
    const saved = await app.inject({
      method: "PUT",
      url: "/v1/profiles/me/health",
      headers: { ...accountHeaders, "idempotency-key": "score-health" },
      payload: {
        heightCm: 175,
        weightKg: 70,
        ageYears: 30,
        sex: "male",
        activityLevel: "moderate",
        goal: "maintain",
      },
    });
    expect(saved.statusCode).toBe(200);

    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { ...accountHeaders, "idempotency-key": "score-personal-prepare" },
    });
    const scanId = prepared.json().scanId as string;

    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { ...accountHeaders, "idempotency-key": "score-personal-analyze" },
      payload: {
        hint: "dal rice roti sabzi",
        image: { mimeType: "image/jpeg", base64: "AQID", byteSize: 3 },
      },
    });

    const score = analyzed.json().plateScore;
    expect(score.tier).toBe("personal");
    expect(score.skipped).not.toContain("calorie_fit");

    const analysis = analyzed.json();
    const confirmed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/confirm`,
      headers: { ...accountHeaders, "idempotency-key": "score-personal-confirm" },
      payload: {
        mealType: analysis.mealType,
        title: analysis.mealName,
        items: analysis.items.map((item: AnalyzedTestItem) => ({
          name: item.name,
          quantity: item.quantity,
          unit: item.unit,
          estimatedGrams: item.estimatedGrams,
          nutrition: item.nutrition,
        })),
      },
    });
    expect(confirmed.statusCode).toBe(201);
    expect(confirmed.json().meal.plateScore.tier).toBe("personal");

    // The journal must score the same meal identically, not fall back to general.
    const today = await app.inject({
      method: "GET",
      url: "/v1/journal/today",
      headers: accountHeaders,
    });
    expect(today.json().meals[0].plateScore.tier).toBe("personal");
    expect(today.json().meals[0].plateScore.score).toBe(confirmed.json().meal.plateScore.score);
    await app.close();
  });

  it("rescores a cached analysis after the user changes their health target", async () => {
    const app = await testApp();
    const installHeaders = {
      "x-logmyplate-install-id": "rescore-account",
      "x-logmyplate-platform": "ios",
    };
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "rescore@example.com", password: "secret1" },
    });
    const accountHeaders = {
      ...installHeaders,
      authorization: `Bearer ${signup.json().accessToken}`,
    };

    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { ...accountHeaders, "idempotency-key": "rescore-prepare" },
    });
    const scanId = prepared.json().scanId as string;

    const first = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { ...accountHeaders, "idempotency-key": "rescore-analyze" },
      payload: {
        hint: "dal rice roti sabzi",
        image: { mimeType: "image/jpeg", base64: "AQID", byteSize: 3 },
      },
    });
    expect(first.json().plateScore.tier).toBe("general");

    await app.inject({
      method: "PUT",
      url: "/v1/profiles/me/health",
      headers: { ...accountHeaders, "idempotency-key": "rescore-health" },
      payload: {
        heightCm: 175,
        weightKg: 70,
        ageYears: 30,
        sex: "male",
        activityLevel: "moderate",
        goal: "maintain",
      },
    });

    // Re-reading the same scan hits the cached analysis. The score must reflect
    // the new target rather than the one cached before it existed.
    const cached = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { ...accountHeaders, "idempotency-key": "rescore-analyze-2" },
      payload: {
        hint: "dal rice roti sabzi",
        image: { mimeType: "image/jpeg", base64: "AQID", byteSize: 3 },
      },
    });

    expect(cached.json().plateScore.tier).toBe("personal");
    expect(cached.json().plateScore.skipped).not.toContain("calorie_fit");
    await app.close();
  });

  it("recovers micronutrients an older app build dropped, without touching macros", async () => {
    const app = await testApp();
    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { "idempotency-key": "micro-prepare" },
    });
    const scanId = prepared.json().scanId as string;

    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { "idempotency-key": "micro-analyze" },
      payload: {
        hint: "dal rice roti sabzi",
        image: { mimeType: "image/jpeg", base64: "AQID", byteSize: 3 },
      },
    });
    const analysis = analyzed.json();
    const first = (analysis.items as AnalyzedTestItem[])[0];
    expect(first).toBeDefined();

    const analyzedNutrition = first?.nutrition as {
      calories: number;
      proteinG: number;
      carbsG: number;
      fatG: number;
      fiberG?: number;
    };
    expect(analyzedNutrition.fiberG).toBeGreaterThan(0);

    // Simulate an older build: send only the four macro fields it knows about.
    const confirmed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/confirm`,
      headers: { "idempotency-key": "micro-confirm" },
      payload: {
        mealType: analysis.mealType,
        title: analysis.mealName,
        items: [
          {
            name: first?.name,
            quantity: first?.quantity,
            unit: first?.unit,
            estimatedGrams: first?.estimatedGrams,
            nutrition: {
              calories: analyzedNutrition.calories,
              proteinG: analyzedNutrition.proteinG,
              carbsG: analyzedNutrition.carbsG,
              fatG: analyzedNutrition.fatG,
            },
          },
        ],
      },
    });
    expect(confirmed.statusCode).toBe(201);

    const savedItem = confirmed.json().meal.items[0];
    expect(savedItem.nutrition.fiberG).toBe(analyzedNutrition.fiberG);
    // Macros must be exactly what the client sent — recovery only adds micros.
    expect(savedItem.nutrition.calories).toBe(analyzedNutrition.calories);
    expect(savedItem.nutrition.proteinG).toBe(analyzedNutrition.proteinG);
    expect(savedItem.nutrition.carbsG).toBe(analyzedNutrition.carbsG);
    expect(savedItem.nutrition.fatG).toBe(analyzedNutrition.fatG);
    await app.close();
  });

  it("records a correction when the user changes a portion before confirming", async () => {
    const repository = new InMemoryStore();
    const app = await testApp({ repository });
    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { "idempotency-key": "corrected-prepare" },
    });
    const scanId = prepared.json().scanId as string;

    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { "idempotency-key": "corrected-analyze" },
      payload: {
        hint: "dal rice roti sabzi",
        image: { mimeType: "image/jpeg", base64: "AQID", byteSize: 3 },
      },
    });
    const analysis = analyzed.json();
    const items = analysis.items as AnalyzedTestItem[];

    // Halve the first item's portion, drop the last one entirely.
    const editedItems = items.slice(0, -1).map((item, index) => ({
      name: item.name,
      quantity: index === 0 ? item.quantity / 2 : item.quantity,
      unit: item.unit,
      estimatedGrams: index === 0 ? item.estimatedGrams / 2 : item.estimatedGrams,
      nutrition: item.nutrition,
    }));

    const confirmed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/confirm`,
      headers: { "idempotency-key": "corrected-confirm" },
      payload: {
        mealType: analysis.mealType,
        title: analysis.mealName,
        items: editedItems,
      },
    });
    expect(confirmed.statusCode).toBe(201);

    const corrections = repository.listScanCorrections(scanId);
    expect(corrections.some((entry) => entry.kind === "item_changed")).toBe(true);
    expect(corrections.some((entry) => entry.kind === "item_removed")).toBe(true);
    await app.close();
  });

  it("reuses exact scan analysis for the same profile image", async () => {
    let calls = 0;
    const aiProvider: AiProvider = {
      async analyzeMealImage(input) {
        calls += 1;
        return {
          analysis: analyzeWithMockProvider(input.scanId),
          providerRun: {
            provider: "mock",
            model: "test-cache-provider",
            promptVersion: "test",
            schemaVersion: "scan_v1",
          },
        };
      },
    };
    const app = await buildApp({
      repository: new InMemoryStore(),
      aiProvider,
      mealImageStorage: new DisabledStorage(),
    });
    const image = {
      mimeType: "image/jpeg" as const,
      base64: "AQID",
      byteSize: 3,
    };
    const analyze = async (key: string) => {
      const prepared = await app.inject({
        method: "POST",
        url: "/v1/scans/prepare",
        headers: { "idempotency-key": `cache-prepare-${key}` },
      });
      const scanId = prepared.json().scanId as string;
      const analyzed = await app.inject({
        method: "POST",
        url: `/v1/scans/${scanId}/analyze`,
        headers: { "idempotency-key": `cache-analyze-${key}` },
        payload: {
          hint: "dal rice",
          image,
        },
      });
      return { scanId, analyzed };
    };

    const first = await analyze("first");
    const quotaAfterFirst = await app.inject({ method: "GET", url: "/v1/quota" });
    const second = await analyze("second");
    const quotaAfterSecond = await app.inject({ method: "GET", url: "/v1/quota" });

    expect(first.analyzed.statusCode).toBe(200);
    expect(second.analyzed.statusCode).toBe(200);
    expect(calls).toBe(1);
    expect(second.analyzed.json()).toMatchObject({
      scanId: second.scanId,
      mealName: first.analyzed.json().mealName,
      imageStored: false,
    });
    expect(second.analyzed.json().scanId).not.toBe(first.scanId);
    expect(quotaAfterSecond.json()).toEqual(quotaAfterFirst.json());
    await app.close();
  });

  it("reuses exact scan analysis even when the plate note changes", async () => {
    let calls = 0;
    const aiProvider: AiProvider = {
      async analyzeMealImage(input) {
        calls += 1;
        return {
          analysis: analyzeWithMockProvider(input.scanId),
          providerRun: {
            provider: "mock",
            model: "test-cache-provider",
            promptVersion: "test",
            schemaVersion: "scan_v1",
          },
        };
      },
    };
    const app = await buildApp({
      repository: new InMemoryStore(),
      aiProvider,
      mealImageStorage: new DisabledStorage(),
    });
    const image = {
      mimeType: "image/jpeg" as const,
      base64: "AQID",
      byteSize: 3,
    };
    const analyze = async (key: string, hint: string) => {
      const prepared = await app.inject({
        method: "POST",
        url: "/v1/scans/prepare",
        headers: { "idempotency-key": `note-cache-prepare-${key}` },
      });
      return app.inject({
        method: "POST",
        url: `/v1/scans/${prepared.json().scanId}/analyze`,
        headers: { "idempotency-key": `note-cache-analyze-${key}` },
        payload: {
          hint,
          image,
        },
      });
    };

    expect((await analyze("first", "dal rice")).statusCode).toBe(200);
    expect((await analyze("second", "dal rice with solkadhi")).statusCode).toBe(200);
    expect(calls).toBe(1);
    await app.close();
  });

  it("updates exact scan analysis cache from reviewed confirmation", async () => {
    let calls = 0;
    const aiProvider: AiProvider = {
      async analyzeMealImage(input) {
        calls += 1;
        return {
          analysis: analyzeWithMockProvider(input.scanId),
          providerRun: {
            provider: "mock",
            model: "test-cache-provider",
            promptVersion: "test",
            schemaVersion: "scan_v1",
          },
        };
      },
    };
    const app = await buildApp({
      repository: new InMemoryStore(),
      aiProvider,
      mealImageStorage: new DisabledStorage(),
    });
    const image = {
      mimeType: "image/jpeg" as const,
      base64: "AQID",
      byteSize: 3,
    };
    const analyze = async (key: string) => {
      const prepared = await app.inject({
        method: "POST",
        url: "/v1/scans/prepare",
        headers: { "idempotency-key": `review-cache-prepare-${key}` },
      });
      const scanId = prepared.json().scanId as string;
      const analyzed = await app.inject({
        method: "POST",
        url: `/v1/scans/${scanId}/analyze`,
        headers: { "idempotency-key": `review-cache-analyze-${key}` },
        payload: {
          hint: "dal rice",
          image,
        },
      });
      return { scanId, analyzed };
    };
    const confirm = async (
      key: string,
      scanId: string,
      analysis: {
        mealType: string;
        mealName: string;
        items: Array<{
          name: string;
          quantity: number;
          unit: string;
          estimatedGrams: number;
          nutrition: unknown;
        }>;
      },
      title = analysis.mealName,
    ) =>
      app.inject({
        method: "POST",
        url: `/v1/scans/${scanId}/confirm`,
        headers: { "idempotency-key": `review-cache-confirm-${key}` },
        payload: {
          mealType: analysis.mealType,
          title,
          items: analysis.items.map((item, index) => ({
            name: index === 0 && key === "edited" ? "Solkadhi" : item.name,
            quantity: item.quantity,
            unit: item.unit,
            estimatedGrams: item.estimatedGrams,
            nutrition: item.nutrition,
          })),
        },
      });

    const first = await analyze("first");
    expect(first.analyzed.statusCode).toBe(200);
    expect(await confirm("first", first.scanId, first.analyzed.json())).toMatchObject({
      statusCode: 201,
    });

    const second = await analyze("second");
    expect(second.analyzed.statusCode).toBe(200);
    const edited = await confirm(
      "edited",
      second.scanId,
      second.analyzed.json(),
      "Chicken thali with solkadhi",
    );
    expect(edited.statusCode).toBe(201);

    const third = await analyze("third");
    const thirdAnalysis = third.analyzed.json();

    expect(third.analyzed.statusCode).toBe(200);
    expect(calls).toBe(1);
    expect(thirdAnalysis).toMatchObject({
      mealName: "Chicken thali with solkadhi",
    });
    expect(thirdAnalysis.items[0]).toMatchObject({ name: "Solkadhi", confidence: 1 });
    await app.close();
  });

  it("does not reuse scan analysis across profiles", async () => {
    let calls = 0;
    const aiProvider: AiProvider = {
      async analyzeMealImage(input) {
        calls += 1;
        return {
          analysis: analyzeWithMockProvider(input.scanId),
          providerRun: {
            provider: "mock",
            model: "test-cache-provider",
            promptVersion: "test",
            schemaVersion: "scan_v1",
          },
        };
      },
    };
    const app = await buildApp({
      repository: new InMemoryStore(),
      aiProvider,
      mealImageStorage: new DisabledStorage(),
    });
    const image = {
      mimeType: "image/jpeg" as const,
      base64: "AQID",
      byteSize: 3,
    };
    const analyze = async (installId: string, key: string) => {
      const identityHeaders = {
        "x-logmyplate-install-id": installId,
        "x-logmyplate-platform": "ios",
      };
      const prepared = await app.inject({
        method: "POST",
        url: "/v1/scans/prepare",
        headers: { ...identityHeaders, "idempotency-key": `profile-cache-prepare-${key}` },
      });
      return app.inject({
        method: "POST",
        url: `/v1/scans/${prepared.json().scanId}/analyze`,
        headers: { ...identityHeaders, "idempotency-key": `profile-cache-analyze-${key}` },
        payload: {
          hint: "dal rice",
          image,
        },
      });
    };

    expect((await analyze("install-cache-one", "first")).statusCode).toBe(200);
    expect((await analyze("install-cache-two", "second")).statusCode).toBe(200);
    expect(calls).toBe(2);
    await app.close();
  });

  it("stores a confirmed scan image and returns a signed image URL", async () => {
    const mealImageStorage = new TestMealImageStorage();
    const app = await buildApp({
      repository: new InMemoryStore(),
      mealImageStorage,
    });
    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { "idempotency-key": "image-prepare" },
    });
    const scanId = prepared.json().scanId as string;

    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { "idempotency-key": "image-analyze" },
      payload: {
        hint: "dal rice",
        image: {
          mimeType: "image/jpeg",
          base64: "AQID",
          byteSize: 3,
        },
      },
    });
    expect(analyzed.statusCode).toBe(200);
    expect(analyzed.json()).toMatchObject({ imageStored: true });

    const analysis = analyzed.json();
    const confirmed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/confirm`,
      headers: { "idempotency-key": "image-confirm" },
      payload: {
        mealType: analysis.mealType,
        title: analysis.mealName,
        items: analysis.items.map(
          (item: {
            name: string;
            quantity: number;
            unit: string;
            estimatedGrams: number;
            nutrition: unknown;
          }) => ({
            name: item.name,
            quantity: item.quantity,
            unit: item.unit,
            estimatedGrams: item.estimatedGrams,
            nutrition: item.nutrition,
          }),
        ),
      },
    });

    expect(confirmed.statusCode).toBe(201);
    expect(mealImageStorage.uploads).toHaveLength(1);
    expect("scanId" in mealImageStorage.uploads[0]).toBe(true);
    expect(confirmed.json().meal.image).toMatchObject({
      url: expect.stringContaining("https://images.test/profiles/"),
      mimeType: "image/jpeg",
      byteSize: 3,
    });

    const today = await app.inject({ method: "GET", url: "/v1/journal/today" });
    expect(today.json().meals[0].image.url).toContain("https://images.test/profiles/");
    await app.close();
  });

  it("deletes meals with their stored image and unlinks linked scan history", async () => {
    const repository = new InMemoryStore();
    const mealImageStorage = new TestMealImageStorage();
    const app = await buildApp({ repository, mealImageStorage });
    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { "idempotency-key": "delete-prepare" },
    });
    const scanId = prepared.json().scanId as string;

    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { "idempotency-key": "delete-analyze" },
      payload: {
        hint: "dal rice",
        image: {
          mimeType: "image/jpeg",
          base64: "AQID",
          byteSize: 3,
        },
      },
    });
    const analysis = analyzed.json();
    const confirmed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/confirm`,
      headers: { "idempotency-key": "delete-confirm" },
      payload: {
        mealType: analysis.mealType,
        title: analysis.mealName,
        image: {
          mimeType: "image/jpeg",
          base64: "AQID",
          byteSize: 3,
        },
        items: analysis.items.map(
          (item: {
            name: string;
            quantity: number;
            unit: string;
            estimatedGrams: number;
            nutrition: unknown;
          }) => ({
            name: item.name,
            quantity: item.quantity,
            unit: item.unit,
            estimatedGrams: item.estimatedGrams,
            nutrition: item.nutrition,
          }),
        ),
      },
    });
    const mealId = confirmed.json().mealId as string;

    const deleted = await app.inject({
      method: "DELETE",
      url: `/v1/meals/${mealId}`,
      headers: { "idempotency-key": "delete-meal" },
    });
    expect(deleted.statusCode).toBe(204);

    const replayedDelete = await app.inject({
      method: "DELETE",
      url: `/v1/meals/${mealId}`,
      headers: { "idempotency-key": "delete-meal" },
    });
    expect(replayedDelete.statusCode).toBe(204);

    expect(mealImageStorage.deletes).toHaveLength(1);
    expect(await repository.getScan(scanId)).toBeUndefined();

    const today = await app.inject({ method: "GET", url: "/v1/journal/today" });
    expect(today.json().meals).toEqual([]);
    await app.close();
  });

  it("returns a seven day journal range with daily summary", async () => {
    const app = await testApp();
    const now = new Date();
    const yesterday = new Date(now);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);

    const firstMeal = await app.inject({
      method: "POST",
      url: "/v1/meals",
      headers: { "idempotency-key": "range-meal-today" },
      payload: mealPayload(now.toISOString()),
    });
    expect(firstMeal.statusCode).toBe(201);

    const secondMeal = await app.inject({
      method: "POST",
      url: "/v1/meals",
      headers: { "idempotency-key": "range-meal-yesterday" },
      payload: mealPayload(yesterday.toISOString()),
    });
    expect(secondMeal.statusCode).toBe(201);

    const range = await app.inject({
      method: "GET",
      url: "/v1/journal/range?days=7",
    });

    expect(range.statusCode).toBe(200);
    expect(range.json().days).toHaveLength(7);
    expect(range.json().summary).toMatchObject({
      windowDays: 7,
      activeDays: 2,
      mealCount: 2,
    });
    expect(range.json().summary.totals.calories).toBe(360);
    expect(range.json().summary.trackedDayAverage.calories).toBe(180);
    expect(range.json().summary.calendarDayAverage.calories).toBe(51);

    const weeks = await app.inject({
      method: "GET",
      url: "/v1/journal/weeks",
    });
    expect(weeks.statusCode).toBe(200);
    expect(weeks.json().weeks[0]).toMatchObject({
      weekOffset: 0,
      activeDays: 2,
    });
    await app.close();
  });

  it("updates an existing meal with previewed portion changes", async () => {
    const app = await testApp();
    const created = await app.inject({
      method: "POST",
      url: "/v1/meals",
      headers: { "idempotency-key": "preview-create" },
      payload: mealPayload(new Date().toISOString()),
    });
    expect(created.statusCode).toBe(201);

    const mealId = created.json().id as string;
    const updated = await app.inject({
      method: "PATCH",
      url: `/v1/meals/${mealId}`,
      headers: { "idempotency-key": "preview-update" },
      payload: {
        mealType: "lunch",
        title: "Dal rice",
        items: [
          {
            foodId: "food_dal",
            displayName: "Dal",
            quantity: 2,
            unit: "katori",
            grams: 360,
            nutrition: {
              calories: 360,
              proteinG: 21.6,
              carbsG: 50.4,
              fatG: 10.8,
            },
          },
        ],
      },
    });

    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({
      id: mealId,
      totals: {
        calories: 360,
        proteinG: 21.6,
        carbsG: 50.4,
        fatG: 10.8,
      },
      items: [
        {
          displayName: "Dal",
          foodId: "food_dal",
          quantity: 2,
          grams: 360,
          nutrition: {
            calories: 360,
          },
        },
      ],
    });

    const reloaded = await app.inject({
      method: "GET",
      url: `/v1/meals/${mealId}`,
    });
    expect(reloaded.statusCode).toBe(200);
    expect(reloaded.json()).toMatchObject({
      id: mealId,
      totals: { calories: 360 },
    });
    await app.close();
  });

  it("treats unknown meal item food IDs as custom foods on update", async () => {
    const app = await testApp();
    const created = await app.inject({
      method: "POST",
      url: "/v1/meals",
      headers: { "idempotency-key": "custom-create" },
      payload: mealPayload(new Date().toISOString()),
    });
    expect(created.statusCode).toBe(201);

    const mealId = created.json().id as string;
    expect(created.json().items[0]).not.toHaveProperty("foodId");

    const updated = await app.inject({
      method: "PATCH",
      url: `/v1/meals/${mealId}`,
      headers: { "idempotency-key": "custom-update" },
      payload: {
        mealType: "lunch",
        title: "Custom dal rice",
        items: [
          {
            foodId: "4b6c1d6b-cf07-4a7d-9cca-bc870e083d64",
            displayName: "Custom dal",
            quantity: 1,
            unit: "katori",
            grams: 180,
            nutrition: {
              calories: 180,
              proteinG: 10.8,
              carbsG: 25.2,
              fatG: 5.4,
            },
          },
        ],
      },
    });

    expect(updated.statusCode).toBe(200);
    expect(updated.json().items[0]).toMatchObject({
      displayName: "Custom dal",
      quantity: 1,
      grams: 180,
    });
    expect(updated.json().items[0]).not.toHaveProperty("foodId");

    await app.close();
  });

  it("returns bootstrap data for the first app paint", async () => {
    const app = await testApp();
    const created = await app.inject({
      method: "POST",
      url: "/v1/meals",
      headers: {
        "x-logmyplate-install-id": "bootstrap-install",
        "x-logmyplate-platform": "ios",
        "idempotency-key": "bootstrap-meal",
      },
      payload: mealPayload(new Date().toISOString()),
    });
    expect(created.statusCode).toBe(201);

    const bootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers: {
        "x-logmyplate-install-id": "bootstrap-install",
        "x-logmyplate-platform": "ios",
      },
    });

    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json()).toMatchObject({
      profile: { authMethod: "anonymous" },
      quota: {
        freeRemaining: 3,
        rewardedRemaining: 0,
        premiumRemaining: 0,
      },
      today: { totals: { calories: 180 } },
      engagementPolicy: {
        reviewPrompt: { enabled: false },
        interstitialAds: { enabled: false },
        notifications: { enabled: false },
        streaks: {
          enabled: false,
          scanRewards: { enabled: false },
        },
      },
      weeklySummary: {
        summary: {
          windowDays: 7,
          activeDays: 1,
          mealCount: 1,
        },
      },
      streakSummary: {
        enabled: false,
        currentStreakDays: 1,
        longestStreakDays: 1,
        nextMilestoneDays: 3,
      },
    });
    expect(bootstrap.json().serverTime).toEqual(expect.any(String));
    expect(bootstrap.json().today.meals[0]).toMatchObject({
      id: created.json().id,
      title: "Dal rice",
    });
    expect(bootstrap.json().weeklyRange).toBeUndefined();
    expect(bootstrap.json().weeklySummary.days).toBeUndefined();
    await app.close();
  });

  it("accepts an old-shape health target request unchanged", async () => {
    // The live App Store app posts the original four activity levels and no
    // custom split. It must keep succeeding exactly as before.
    const app = await testApp();
    const installHeaders = {
      "x-logmyplate-install-id": "legacy-target-shape",
      "x-logmyplate-platform": "ios",
    };
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "legacy-target@example.com", password: "secret1" },
    });
    const accountHeaders = {
      ...installHeaders,
      authorization: `Bearer ${signup.json().accessToken}`,
    };

    const saved = await app.inject({
      method: "PUT",
      url: "/v1/profiles/me/health",
      headers: { ...accountHeaders, "idempotency-key": "legacy-target-save" },
      payload: {
        heightCm: 170,
        weightKg: 70,
        ageYears: 28,
        sex: "male",
        activityLevel: "light",
        goal: "maintain",
      },
    });

    expect(saved.statusCode).toBe(200);
    // Maintenance is unchanged between the flat and multiplicative formulas
    // (+0 vs x1.0), so this user's target is byte-identical to before.
    expect(saved.json().healthTarget).toMatchObject({
      dailyCalorieTarget: 2238,
      formula: "mifflin_st_jeor_v2",
    });
    expect(saved.json().healthTarget.customMacroSplit).toBeUndefined();
    await app.close();
  });

  it("accepts the new extra_active level and a custom macro split", async () => {
    const app = await testApp();
    const installHeaders = {
      "x-logmyplate-install-id": "custom-split-account",
      "x-logmyplate-platform": "ios",
    };
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "custom-split@example.com", password: "secret1" },
    });
    const accountHeaders = {
      ...installHeaders,
      authorization: `Bearer ${signup.json().accessToken}`,
    };

    const saved = await app.inject({
      method: "PUT",
      url: "/v1/profiles/me/health",
      headers: { ...accountHeaders, "idempotency-key": "custom-split-save" },
      payload: {
        heightCm: 170,
        weightKg: 70,
        ageYears: 28,
        sex: "male",
        activityLevel: "extra_active",
        goal: "gain_gently",
        customMacroSplit: { carbsPct: 50, fatPct: 20, proteinPct: 30 },
      },
    });

    expect(saved.statusCode).toBe(200);
    expect(saved.json().healthTarget).toMatchObject({
      activityLevel: "extra_active",
      customMacroSplit: { carbsPct: 50, fatPct: 20, proteinPct: 30 },
    });
    // BMR 1627.5 x 1.90 (extra active) x 1.10 (muscle gain) = 3401.475
    expect(saved.json().healthTarget.dailyCalorieTarget).toBe(3401);
    await app.close();
  });

  it("rejects a macro split that does not add up to 100", async () => {
    const app = await testApp();
    const installHeaders = {
      "x-logmyplate-install-id": "bad-split-account",
      "x-logmyplate-platform": "ios",
    };
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "bad-split@example.com", password: "secret1" },
    });

    const saved = await app.inject({
      method: "PUT",
      url: "/v1/profiles/me/health",
      headers: {
        ...installHeaders,
        authorization: `Bearer ${signup.json().accessToken}`,
        "idempotency-key": "bad-split-save",
      },
      payload: {
        heightCm: 170,
        weightKg: 70,
        ageYears: 28,
        sex: "male",
        activityLevel: "light",
        goal: "maintain",
        customMacroSplit: { carbsPct: 50, fatPct: 20, proteinPct: 10 },
      },
    });

    // A partial or inconsistent split would score against a nonsense band.
    expect(saved.statusCode).toBe(400);
    expect(saved.json().error).toBe("invalid_health_target");
    await app.close();
  });

  it("requires an account before saving BMI based daily targets", async () => {
    const app = await testApp();
    const response = await app.inject({
      method: "PUT",
      url: "/v1/profiles/me/health",
      headers: {
        "x-logmyplate-install-id": "anonymous-health-target",
        "x-logmyplate-platform": "ios",
        "idempotency-key": "anonymous-health-target-save",
      },
      payload: {
        heightCm: 170,
        weightKg: 70,
        ageYears: 28,
        sex: "male",
        activityLevel: "light",
        goal: "maintain",
      },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "account_required" });
    await app.close();
  });

  it("requires an account before deactivating or deleting a profile", async () => {
    const app = await testApp();

    const deactivated = await app.inject({
      method: "POST",
      url: "/v1/profiles/me/deactivate",
      headers: {
        "x-logmyplate-install-id": "anonymous-profile-lifecycle",
        "x-logmyplate-platform": "ios",
      },
    });
    const deleted = await app.inject({
      method: "DELETE",
      url: "/v1/profiles/me",
      headers: {
        "x-logmyplate-install-id": "anonymous-profile-lifecycle",
        "x-logmyplate-platform": "ios",
      },
    });

    expect(deactivated.statusCode).toBe(401);
    expect(deactivated.json()).toMatchObject({ error: "account_required" });
    expect(deleted.statusCode).toBe(401);
    expect(deleted.json()).toMatchObject({ error: "account_required" });
    await app.close();
  });

  it("deactivates a profile, revokes sessions, and blocks future login", async () => {
    const app = await testApp();
    const installHeaders = {
      "x-logmyplate-install-id": "deactivate-profile-install",
      "x-logmyplate-platform": "ios",
    };
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "deactivate@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);

    const deactivated = await app.inject({
      method: "POST",
      url: "/v1/profiles/me/deactivate",
      headers: {
        ...installHeaders,
        authorization: `Bearer ${signup.json().accessToken}`,
      },
    });
    expect(deactivated.statusCode).toBe(204);

    const bootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers: {
        ...installHeaders,
        authorization: `Bearer ${signup.json().accessToken}`,
      },
    });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json().profile.authMethod).toBe("anonymous");

    const login = await app.inject({
      method: "POST",
      url: "/v1/auth/email/login",
      headers: installHeaders,
      payload: { email: "deactivate@example.com", password: "secret1" },
    });
    expect(login.statusCode).toBe(403);
    expect(login.json()).toMatchObject({ error: "account_deactivated" });
    await app.close();
  });

  it("deletes profile data and stored profile images end to end", async () => {
    const repository = new InMemoryStore();
    const mealImageStorage = new TestMealImageStorage();
    const app = await buildApp({ repository, mealImageStorage });
    const installHeaders = {
      "x-logmyplate-install-id": "delete-profile-install",
      "x-logmyplate-platform": "ios",
    };
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "delete-profile@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);
    const accountHeaders = {
      ...installHeaders,
      authorization: `Bearer ${signup.json().accessToken}`,
    };

    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { ...accountHeaders, "idempotency-key": "profile-delete-prepare" },
    });
    const scanId = prepared.json().scanId as string;
    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { ...accountHeaders, "idempotency-key": "profile-delete-analyze" },
      payload: {
        hint: "dal rice",
        image: {
          mimeType: "image/jpeg",
          base64: "AQID",
          byteSize: 3,
        },
      },
    });
    expect(analyzed.statusCode).toBe(200);
    expect(analyzed.json().imageStored).toBe(true);

    const analysis = analyzed.json();
    const confirmed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/confirm`,
      headers: { ...accountHeaders, "idempotency-key": "profile-delete-confirm" },
      payload: {
        mealType: analysis.mealType,
        title: analysis.mealName,
        items: analysis.items.map(
          (item: {
            name: string;
            quantity: number;
            unit: string;
            estimatedGrams: number;
            nutrition: unknown;
          }) => ({
            name: item.name,
            quantity: item.quantity,
            unit: item.unit,
            estimatedGrams: item.estimatedGrams,
            nutrition: item.nutrition,
          }),
        ),
      },
    });
    expect(confirmed.statusCode).toBe(201);

    const deleted = await app.inject({
      method: "DELETE",
      url: "/v1/profiles/me",
      headers: accountHeaders,
    });
    expect(deleted.statusCode).toBe(204);
    expect(mealImageStorage.deletes).toHaveLength(1);
    expect(mealImageStorage.deletes[0].objectKey).toContain(`/scans/${scanId}/`);

    const bootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers: accountHeaders,
    });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json().profile.authMethod).toBe("anonymous");
    expect(bootstrap.json().today.meals).toEqual([]);

    const login = await app.inject({
      method: "POST",
      url: "/v1/auth/email/login",
      headers: installHeaders,
      payload: { email: "delete-profile@example.com", password: "secret1" },
    });
    expect(login.statusCode).toBe(404);
    expect(login.json()).toMatchObject({
      error: "account_not_found",
      message: "User does not exist.",
    });

    const recreated = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "delete-profile@example.com", password: "secret1" },
    });
    expect(recreated.statusCode).toBe(201);
    expect(recreated.json().profile).toMatchObject({
      authMethod: "email",
      email: "delete-profile@example.com",
    });
    await app.close();
  });

  it("saves health targets and exposes daily calorie targets in bootstrap", async () => {
    const app = await testApp();
    const installHeaders = {
      "x-logmyplate-install-id": "health-target-account",
      "x-logmyplate-platform": "ios",
    };
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "health@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);

    const accountHeaders = {
      ...installHeaders,
      authorization: `Bearer ${signup.json().accessToken}`,
    };
    const saved = await app.inject({
      method: "PUT",
      url: "/v1/profiles/me/health",
      headers: {
        ...accountHeaders,
        "idempotency-key": "account-health-target-save",
      },
      payload: {
        heightCm: 170,
        weightKg: 70,
        ageYears: 28,
        sex: "male",
        activityLevel: "light",
        goal: "maintain",
      },
    });

    expect(saved.statusCode).toBe(200);
    expect(saved.json().healthTarget).toMatchObject({
      heightCm: 170,
      weightKg: 70,
      ageYears: 28,
      bmi: 24.2,
      bmiCategory: "healthy",
      bmrCalories: 1628,
      dailyCalorieTarget: 2238,
    });

    const bootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers: accountHeaders,
    });

    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json().healthTarget).toMatchObject({
      dailyCalorieTarget: 2238,
    });
    // Light activity and maintain give a 45/30/25 carb/fat/protein split.
    expect(bootstrap.json().today.target).toMatchObject({
      calories: 2238,
      carbsG: 252,
      fatG: 75,
      proteinG: 140,
    });
    expect(bootstrap.json().weeklySummary.target).toMatchObject({
      calories: 2238,
      carbsG: 252,
      fatG: 75,
      proteinG: 140,
    });
    await app.close();
  });

  it("binds anonymous journal data when an email account is created", async () => {
    const app = await testApp();
    const installHeaders = {
      "x-logmyplate-install-id": "install-account-create",
      "x-logmyplate-platform": "ios",
    };

    const meal = await app.inject({
      method: "POST",
      url: "/v1/meals",
      headers: { ...installHeaders, "idempotency-key": "anonymous-meal-before-signup" },
      payload: mealPayload(new Date().toISOString()),
    });
    expect(meal.statusCode).toBe(201);

    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: {
        email: "tester@example.com",
        password: "secret1",
      },
    });
    expect(signup.statusCode).toBe(201);
    expect(signup.json().profile).toMatchObject({
      authMethod: "email",
      email: "tester@example.com",
    });

    const bootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers: {
        authorization: `Bearer ${signup.json().accessToken}`,
        "x-logmyplate-install-id": "install-account-create",
        "x-logmyplate-platform": "ios",
      },
    });

    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json().profile).toMatchObject({
      authMethod: "email",
      email: "tester@example.com",
    });
    expect(bootstrap.json().today.meals[0]).toMatchObject({
      id: meal.json().id,
      title: "Dal rice",
    });
    await app.close();
  });

  it("resets an email password with a delivered code without revealing missing accounts", async () => {
    const passwordResetEmailSender = new TestPasswordResetEmailSender();
    const app = await testApp({ passwordResetEmailSender });

    const missing = await app.inject({
      method: "POST",
      url: "/v1/auth/email/password-reset/request",
      payload: { email: "missing@example.com" },
    });
    expect(missing.statusCode).toBe(202);
    expect(missing.json()).toMatchObject({ status: "accepted" });
    expect(passwordResetEmailSender.deliveries).toHaveLength(0);

    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      payload: { email: "reset@example.com", password: "oldpass1" },
    });
    expect(signup.statusCode).toBe(201);

    const request = await app.inject({
      method: "POST",
      url: "/v1/auth/email/password-reset/request",
      payload: { email: "reset@example.com" },
    });
    expect(request.statusCode).toBe(202);
    expect(passwordResetEmailSender.deliveries).toHaveLength(1);
    expect(passwordResetEmailSender.deliveries[0]).toMatchObject({
      email: "reset@example.com",
    });
    expect(passwordResetEmailSender.deliveries[0].code).toMatch(/^\d{6}$/);

    const rejected = await app.inject({
      method: "POST",
      url: "/v1/auth/email/password-reset/confirm",
      payload: {
        email: "reset@example.com",
        code: "000000",
        password: "newpass1",
      },
    });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json()).toMatchObject({ error: "invalid_password_reset_code" });

    const confirmed = await app.inject({
      method: "POST",
      url: "/v1/auth/email/password-reset/confirm",
      payload: {
        email: "reset@example.com",
        code: passwordResetEmailSender.deliveries[0].code,
        password: "newpass1",
      },
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().profile).toMatchObject({
      authMethod: "email",
      email: "reset@example.com",
    });

    const oldLogin = await app.inject({
      method: "POST",
      url: "/v1/auth/email/login",
      payload: { email: "reset@example.com", password: "oldpass1" },
    });
    expect(oldLogin.statusCode).toBe(401);

    const newLogin = await app.inject({
      method: "POST",
      url: "/v1/auth/email/login",
      payload: { email: "reset@example.com", password: "newpass1" },
    });
    expect(newLogin.statusCode).toBe(200);
    await app.close();
  });

  it("lets an OAuth account with email set an email password through reset", async () => {
    const passwordResetEmailSender = new TestPasswordResetEmailSender();
    const app = await testApp({
      passwordResetEmailSender,
      oauthVerifier: new TestOAuthVerifier({
        "google:google-token-password-reset": {
          provider: "google",
          providerSubject: "google-password-reset-sub",
          email: "oauth-reset@example.com",
          emailVerified: true,
          displayName: "OAuth Reset",
        },
      }),
    });

    const signIn = await app.inject({
      method: "POST",
      url: "/v1/auth/oauth",
      payload: { provider: "google", idToken: "google-token-password-reset" },
    });
    expect(signIn.statusCode).toBe(200);
    expect(signIn.json().profile).toMatchObject({
      authMethod: "google",
      email: "oauth-reset@example.com",
    });

    const request = await app.inject({
      method: "POST",
      url: "/v1/auth/email/password-reset/request",
      payload: { email: "oauth-reset@example.com" },
    });
    expect(request.statusCode).toBe(202);
    expect(passwordResetEmailSender.deliveries).toHaveLength(1);

    const confirmed = await app.inject({
      method: "POST",
      url: "/v1/auth/email/password-reset/confirm",
      payload: {
        email: "oauth-reset@example.com",
        code: passwordResetEmailSender.deliveries[0].code,
        password: "secret2",
      },
    });
    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.json().profile).toMatchObject({
      authMethod: "email",
      email: "oauth-reset@example.com",
    });

    const emailLogin = await app.inject({
      method: "POST",
      url: "/v1/auth/email/login",
      payload: { email: "oauth-reset@example.com", password: "secret2" },
    });
    expect(emailLogin.statusCode).toBe(200);
    await app.close();
  });

  it("binds anonymous journal data when a Google account is created", async () => {
    const app = await testApp({
      oauthVerifier: new TestOAuthVerifier({
        "google:google-token-one-for-tests": {
          provider: "google",
          providerSubject: "google-sub-one",
          email: "google-user@example.com",
          emailVerified: true,
          displayName: "Google User",
        },
      }),
    });
    const installHeaders = {
      "x-logmyplate-install-id": "install-google-create",
      "x-logmyplate-platform": "android",
    };

    const meal = await app.inject({
      method: "POST",
      url: "/v1/meals",
      headers: { ...installHeaders, "idempotency-key": "anonymous-meal-before-google" },
      payload: mealPayload(new Date().toISOString()),
    });
    expect(meal.statusCode).toBe(201);

    const signIn = await app.inject({
      method: "POST",
      url: "/v1/auth/oauth",
      headers: installHeaders,
      payload: { provider: "google", idToken: "google-token-one-for-tests" },
    });
    expect(signIn.statusCode).toBe(200);
    expect(signIn.json().profile).toMatchObject({
      authMethod: "google",
      email: "google-user@example.com",
    });

    const bootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers: {
        ...installHeaders,
        authorization: `Bearer ${signIn.json().accessToken}`,
      },
    });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json().today.meals[0]).toMatchObject({
      id: meal.json().id,
      title: "Dal rice",
    });
    await app.close();
  });

  it("returns the same profile on repeated OAuth login and merges the current anonymous device", async () => {
    const app = await testApp({
      oauthVerifier: new TestOAuthVerifier({
        "apple:apple-token-one-for-tests": {
          provider: "apple",
          providerSubject: "apple-sub-one",
          email: "apple-user@example.com",
          emailVerified: true,
          displayName: "Apple User",
        },
      }),
    });
    const firstSignIn = await app.inject({
      method: "POST",
      url: "/v1/auth/oauth",
      headers: {
        "x-logmyplate-install-id": "install-apple-first",
        "x-logmyplate-platform": "ios",
      },
      payload: {
        provider: "apple",
        idToken: "apple-token-one-for-tests",
        authorizationCode: "apple-code-one",
        nonce: "apple-nonce-one",
      },
    });
    expect(firstSignIn.statusCode).toBe(200);
    const profileId = firstSignIn.json().profile.id;

    const anonymousMeal = await app.inject({
      method: "POST",
      url: "/v1/meals",
      headers: {
        "x-logmyplate-install-id": "install-apple-second",
        "x-logmyplate-platform": "ios",
        "idempotency-key": "anonymous-meal-before-apple-login",
      },
      payload: mealPayload(new Date().toISOString()),
    });
    expect(anonymousMeal.statusCode).toBe(201);

    const secondSignIn = await app.inject({
      method: "POST",
      url: "/v1/auth/oauth",
      headers: {
        "x-logmyplate-install-id": "install-apple-second",
        "x-logmyplate-platform": "ios",
      },
      payload: { provider: "apple", idToken: "apple-token-one-for-tests" },
    });
    expect(secondSignIn.statusCode).toBe(200);
    expect(secondSignIn.json().profile.id).toBe(profileId);
    expect(secondSignIn.json().profile).toMatchObject({
      authMethod: "apple",
      email: "apple-user@example.com",
    });

    const bootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers: {
        authorization: `Bearer ${secondSignIn.json().accessToken}`,
        "x-logmyplate-install-id": "install-apple-second",
        "x-logmyplate-platform": "ios",
      },
    });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json().today.meals[0]).toMatchObject({
      id: anonymousMeal.json().id,
    });
    await app.close();
  });

  it("rejects invalid OAuth tokens", async () => {
    const app = await testApp({ oauthVerifier: new TestOAuthVerifier({}) });
    const response = await app.inject({
      method: "POST",
      url: "/v1/auth/oauth",
      headers: {
        "x-logmyplate-install-id": "install-invalid-oauth",
        "x-logmyplate-platform": "ios",
      },
      payload: { provider: "google", idToken: "invalid-google-token" },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "invalid_oauth_token" });
    await app.close();
  });

  it("keeps registered user journals isolated by account token", async () => {
    const app = await testApp();

    const firstSignup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: {
        "x-logmyplate-install-id": "install-user-a",
        "x-logmyplate-platform": "ios",
      },
      payload: { email: "a@example.com", password: "secret1" },
    });
    expect(firstSignup.statusCode).toBe(201);

    const secondSignup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: {
        "x-logmyplate-install-id": "install-user-b",
        "x-logmyplate-platform": "ios",
      },
      payload: { email: "b@example.com", password: "secret1" },
    });
    expect(secondSignup.statusCode).toBe(201);

    const firstMeal = await app.inject({
      method: "POST",
      url: "/v1/meals",
      headers: {
        authorization: `Bearer ${firstSignup.json().accessToken}`,
        "x-logmyplate-install-id": "install-user-a",
        "x-logmyplate-platform": "ios",
        "idempotency-key": "user-a-meal",
      },
      payload: mealPayload(new Date().toISOString()),
    });
    expect(firstMeal.statusCode).toBe(201);

    const secondBootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers: {
        authorization: `Bearer ${secondSignup.json().accessToken}`,
        "x-logmyplate-install-id": "install-user-b",
        "x-logmyplate-platform": "ios",
      },
    });
    expect(secondBootstrap.statusCode).toBe(200);
    expect(secondBootstrap.json().today.meals).toHaveLength(0);

    const secondMealLookup = await app.inject({
      method: "GET",
      url: `/v1/meals/${firstMeal.json().id}`,
      headers: {
        authorization: `Bearer ${secondSignup.json().accessToken}`,
        "x-logmyplate-install-id": "install-user-b",
        "x-logmyplate-platform": "ios",
      },
    });
    expect(secondMealLookup.statusCode).toBe(404);

    const firstBootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers: {
        authorization: `Bearer ${firstSignup.json().accessToken}`,
        "x-logmyplate-install-id": "install-user-a",
        "x-logmyplate-platform": "ios",
      },
    });
    expect(firstBootstrap.json().today.meals[0]).toMatchObject({
      id: firstMeal.json().id,
    });
    await app.close();
  });

  it("merges the current anonymous device profile when logging into an existing account", async () => {
    const app = await testApp();
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: {
        "x-logmyplate-install-id": "install-existing-account",
        "x-logmyplate-platform": "ios",
      },
      payload: { email: "merge@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);

    const anonymousMeal = await app.inject({
      method: "POST",
      url: "/v1/meals",
      headers: {
        "x-logmyplate-install-id": "install-new-device",
        "x-logmyplate-platform": "ios",
        "idempotency-key": "anonymous-new-device-meal",
      },
      payload: mealPayload(new Date().toISOString()),
    });
    expect(anonymousMeal.statusCode).toBe(201);

    const login = await app.inject({
      method: "POST",
      url: "/v1/auth/email/login",
      headers: {
        "x-logmyplate-install-id": "install-new-device",
        "x-logmyplate-platform": "ios",
      },
      payload: { email: "merge@example.com", password: "secret1" },
    });
    expect(login.statusCode).toBe(200);

    const bootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers: {
        authorization: `Bearer ${login.json().accessToken}`,
        "x-logmyplate-install-id": "install-new-device",
        "x-logmyplate-platform": "ios",
      },
    });

    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json().today.meals[0]).toMatchObject({
      id: anonymousMeal.json().id,
      title: "Dal rice",
    });
    await app.close();
  });

  it("returns to a fresh anonymous profile after logout on the same device", async () => {
    const app = await testApp();
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: {
        "x-logmyplate-install-id": "install-logout",
        "x-logmyplate-platform": "ios",
      },
      payload: { email: "logout@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);

    const meal = await app.inject({
      method: "POST",
      url: "/v1/meals",
      headers: {
        authorization: `Bearer ${signup.json().accessToken}`,
        "x-logmyplate-install-id": "install-logout",
        "x-logmyplate-platform": "ios",
        "idempotency-key": "logout-account-meal",
      },
      payload: mealPayload(new Date().toISOString()),
    });
    expect(meal.statusCode).toBe(201);

    const logout = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: {
        authorization: `Bearer ${signup.json().accessToken}`,
        "x-logmyplate-install-id": "install-logout",
        "x-logmyplate-platform": "ios",
      },
    });
    expect(logout.statusCode).toBe(204);

    const anonymousBootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers: {
        "x-logmyplate-install-id": "install-logout",
        "x-logmyplate-platform": "ios",
      },
    });
    expect(anonymousBootstrap.statusCode).toBe(200);
    expect(anonymousBootstrap.json().profile.authMethod).toBe("anonymous");
    expect(anonymousBootstrap.json().today.meals).toHaveLength(0);

    const login = await app.inject({
      method: "POST",
      url: "/v1/auth/email/login",
      headers: {
        "x-logmyplate-install-id": "install-logout",
        "x-logmyplate-platform": "ios",
      },
      payload: { email: "logout@example.com", password: "secret1" },
    });
    expect(login.statusCode).toBe(200);

    const accountBootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers: {
        authorization: `Bearer ${login.json().accessToken}`,
        "x-logmyplate-install-id": "install-logout",
        "x-logmyplate-platform": "ios",
      },
    });
    expect(accountBootstrap.json().today.meals[0]).toMatchObject({
      id: meal.json().id,
    });
    await app.close();
  });

  it("returns to an anonymous profile when an account-bound install has no session token", async () => {
    const app = await testApp();
    const installHeaders = {
      "x-logmyplate-install-id": "install-missing-session",
      "x-logmyplate-platform": "ios",
    };

    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "missing-session@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);

    const accountMeal = await app.inject({
      method: "POST",
      url: "/v1/meals",
      headers: {
        ...installHeaders,
        authorization: `Bearer ${signup.json().accessToken}`,
        "idempotency-key": "missing-session-account-meal",
      },
      payload: mealPayload(new Date().toISOString()),
    });
    expect(accountMeal.statusCode).toBe(201);

    const anonymousBootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers: installHeaders,
    });
    expect(anonymousBootstrap.statusCode).toBe(200);
    expect(anonymousBootstrap.json()).toMatchObject({
      profile: { authMethod: "anonymous" },
      today: { meals: [] },
    });

    const prepare = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { ...installHeaders, "idempotency-key": "missing-session-prepare" },
    });
    expect(prepare.statusCode).toBe(201);
    await app.close();
  });

  it("does not refresh the lifetime install scan quota after logout", async () => {
    const app = await testApp();
    const installHeaders = {
      "x-logmyplate-install-id": "install-lifetime-quota",
      "x-logmyplate-platform": "ios",
    };
    const analyzeScan = async (key: string) => {
      const imageBytes = Buffer.from(`quota-scan-${key}`);
      const prepared = await app.inject({
        method: "POST",
        url: "/v1/scans/prepare",
        headers: { ...installHeaders, "idempotency-key": `quota-prepare-${key}` },
      });
      expect(prepared.statusCode).toBe(201);

      const analyzed = await app.inject({
        method: "POST",
        url: `/v1/scans/${prepared.json().scanId}/analyze`,
        headers: { ...installHeaders, "idempotency-key": `quota-analyze-${key}` },
        payload: {
          hint: "dal rice",
          image: {
            mimeType: "image/jpeg",
            base64: imageBytes.toString("base64"),
            byteSize: imageBytes.byteLength,
          },
        },
      });
      expect(analyzed.statusCode).toBe(200);
    };

    await analyzeScan("one");
    await analyzeScan("two");
    await analyzeScan("three");

    const exhaustedQuota = await app.inject({
      method: "GET",
      url: "/v1/quota",
      headers: installHeaders,
    });
    expect(exhaustedQuota.json()).toMatchObject({
      freeRemaining: 0,
      rewardedRemaining: 0,
      premiumRemaining: 0,
    });

    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "quota-logout@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);

    const logout = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: {
        ...installHeaders,
        authorization: `Bearer ${signup.json().accessToken}`,
      },
    });
    expect(logout.statusCode).toBe(204);

    const anonymousBootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers: installHeaders,
    });
    expect(anonymousBootstrap.statusCode).toBe(200);
    expect(anonymousBootstrap.json()).toMatchObject({
      profile: { authMethod: "anonymous" },
      quota: {
        freeRemaining: 0,
        rewardedRemaining: 0,
        premiumRemaining: 0,
      },
    });

    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { ...installHeaders, "idempotency-key": "quota-prepare-blocked" },
    });
    const blocked = await app.inject({
      method: "POST",
      url: `/v1/scans/${prepared.json().scanId}/analyze`,
      headers: { ...installHeaders, "idempotency-key": "quota-analyze-blocked" },
      payload: {
        hint: "dal rice",
        image: {
          mimeType: "image/jpeg",
          base64: "AQID",
          byteSize: 3,
        },
      },
    });

    expect(blocked.statusCode).toBe(402);
    expect(blocked.json()).toMatchObject({
      error: "scan_credit_required",
      reason: "needs_rewarded_ad",
      quota: {
        freeRemaining: 0,
        rewardedRemaining: 0,
        premiumRemaining: 0,
      },
    });
    await app.close();
  });

  it("requires an account before rewarded ad scan unlocks", async () => {
    const app = await testApp();
    const response = await app.inject({
      method: "POST",
      url: "/v1/ads/rewarded/complete",
      headers: {
        "x-logmyplate-install-id": "install-anonymous-ad",
        "x-logmyplate-platform": "ios",
        "idempotency-key": "anonymous-ad-complete",
      },
      payload: { provider: "admob", placement: "scan_unlock" },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ error: "account_required" });
    await app.close();
  });

  it("records AdMob SSV callbacks and uses the verified token when required", async () => {
    const app = await testApp({
      rewardedAdVerifier: new TestRewardedAdVerifier(),
      requireRewardedAdServerVerification: true,
    });
    const installHeaders = {
      "x-logmyplate-install-id": "install-rewarded-ssv",
      "x-logmyplate-platform": "ios",
    };
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "ads-ssv@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);
    const profileId = signup.json().profile.id as string;
    const token = "reward-token-ssv-123456";
    const headers = {
      ...installHeaders,
      authorization: `Bearer ${signup.json().accessToken}`,
    };

    const callback = await app.inject({
      method: "GET",
      url:
        `/v1/ads/rewarded/ssv?ad_network=5450213213286189855&ad_unit=1712485313` +
        `&custom_data=${token}&reward_amount=1&reward_item=scan&timestamp=1770000000000` +
        `&transaction_id=txn-ssv-1&user_id=${profileId}&signature=test-signature&key_id=test-key`,
    });
    expect(callback.statusCode).toBe(200);
    expect(callback.json()).toEqual({ ok: true });

    await exhaustFreeScanCredits(app, headers, "rewarded-ssv-exhaust");

    const complete = await app.inject({
      method: "POST",
      url: "/v1/ads/rewarded/complete",
      headers: {
        ...headers,
        "idempotency-key": "rewarded-ssv-complete",
      },
      payload: {
        provider: "admob",
        placement: "scan_unlock",
        verificationToken: token,
      },
    });

    expect(complete.statusCode).toBe(200);
    expect(complete.json()).toMatchObject({
      grantedScan: true,
      adsWatchedToday: 1,
      scansGrantedToday: 1,
      quota: { freeRemaining: 0, rewardedRemaining: 1, premiumRemaining: 0 },
    });
    await app.close();
  });

  it("holds rewarded scan grants when required SSV has not arrived", async () => {
    const app = await testApp({
      rewardedAdVerifier: new TestRewardedAdVerifier(),
      requireRewardedAdServerVerification: true,
    });
    const installHeaders = {
      "x-logmyplate-install-id": "install-rewarded-ssv-pending",
      "x-logmyplate-platform": "ios",
    };
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "ads-ssv-pending@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);
    const profileId = signup.json().profile.id as string;
    const token = "reward-token-missing-123456";
    const headers = {
      ...installHeaders,
      authorization: `Bearer ${signup.json().accessToken}`,
    };

    await exhaustFreeScanCredits(app, headers, "rewarded-ssv-pending-exhaust");

    const response = await app.inject({
      method: "POST",
      url: "/v1/ads/rewarded/complete",
      headers: {
        ...headers,
        "idempotency-key": "rewarded-ssv-pending",
      },
      payload: {
        provider: "admob",
        placement: "scan_unlock",
        verificationToken: token,
      },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: "rewarded_ad_verification_pending" });

    await app.inject({
      method: "GET",
      url:
        `/v1/ads/rewarded/ssv?custom_data=${token}&reward_amount=1&reward_item=scan` +
        `&transaction_id=txn-ssv-late&user_id=${profileId}&signature=test-signature&key_id=test-key`,
    });
    const retry = await app.inject({
      method: "POST",
      url: "/v1/ads/rewarded/complete",
      headers: {
        ...headers,
        "idempotency-key": "rewarded-ssv-pending",
      },
      payload: {
        provider: "admob",
        placement: "scan_unlock",
        verificationToken: token,
      },
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({ grantedScan: true });
    await app.close();
  });

  it("grants one rewarded scan after one completed ad", async () => {
    const app = await testApp();
    const installHeaders = {
      "x-logmyplate-install-id": "install-rewarded-ad",
      "x-logmyplate-platform": "ios",
    };
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "ads@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);
    const headers = {
      ...installHeaders,
      authorization: `Bearer ${signup.json().accessToken}`,
    };

    await exhaustFreeScanCredits(app, headers, "rewarded-ad-one-exhaust");

    const first = await app.inject({
      method: "POST",
      url: "/v1/ads/rewarded/complete",
      headers: { ...headers, "idempotency-key": "rewarded-ad-one" },
      payload: {
        provider: "admob",
        placement: "scan_unlock",
        adUnitId: "ca-app-pub-3940256099942544/1712485313",
      },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      grantedScan: true,
      adsWatchedToday: 1,
      adsNeededForNextScan: 1,
      scansGrantedToday: 1,
      dailyScanLimit: 5,
      quota: { freeRemaining: 0, rewardedRemaining: 1, premiumRemaining: 0 },
    });
    await app.close();
  });

  it("applies RevenueCat premium entitlement to scan quota", async () => {
    const webhookAuthToken = "test-rc-webhook-token";
    const app = await testApp({
      revenueCat: {
        apiBaseUrl: "https://api.revenuecat.com/v1",
        entitlementId: "premium",
        premiumMonthlyScanLimit: 300,
        premiumDailyScanLimit: 10,
        webhookAuthToken,
      },
    });
    const installHeaders = {
      "x-logmyplate-install-id": "install-revenuecat-premium",
      "x-logmyplate-platform": "ios",
    };
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "premium@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);
    const profileId = signup.json().profile.id as string;
    const headers = {
      ...installHeaders,
      authorization: `Bearer ${signup.json().accessToken}`,
    };
    const expirationAtMs = Date.now() + 30 * 24 * 60 * 60 * 1000;

    const webhook = await app.inject({
      method: "POST",
      url: "/v1/subscription/revenuecat/webhook",
      headers: { authorization: `Bearer ${webhookAuthToken}` },
      payload: {
        event: {
          id: "evt-premium-initial",
          type: "INITIAL_PURCHASE",
          app_user_id: profileId,
          entitlement_ids: ["premium"],
          product_id: "com.logmyplate.premium.monthly",
          store: "APP_STORE",
          purchased_at_ms: Date.now(),
          expiration_at_ms: expirationAtMs,
          environment: "SANDBOX",
        },
      },
    });
    expect(webhook.statusCode).toBe(200);

    const subscription = await app.inject({
      method: "GET",
      url: "/v1/subscription",
      headers,
    });
    expect(subscription.statusCode).toBe(200);
    expect(subscription.json()).toMatchObject({
      appUserId: profileId,
      entitlementId: "premium",
      active: true,
      status: "active",
      store: "app_store",
      productId: "com.logmyplate.premium.monthly",
      usage: {
        monthlyLimit: 300,
        dailyLimit: 10,
        usedThisPeriod: 0,
        usedToday: 0,
        premiumRemaining: 10,
      },
    });

    const quota = await app.inject({ method: "GET", url: "/v1/quota", headers });
    expect(quota.statusCode).toBe(200);
    expect(quota.json()).toMatchObject({
      freeRemaining: 3,
      rewardedRemaining: 0,
      premiumRemaining: 10,
    });

    await consumeOneScanCredit(app, headers, "premium-subscription");

    const afterScan = await app.inject({
      method: "GET",
      url: "/v1/subscription",
      headers,
    });
    expect(afterScan.json().usage).toMatchObject({
      usedThisPeriod: 1,
      usedToday: 1,
      premiumRemaining: 9,
    });
    const afterQuota = await app.inject({ method: "GET", url: "/v1/quota", headers });
    expect(afterQuota.json()).toMatchObject({
      freeRemaining: 3,
      rewardedRemaining: 0,
      premiumRemaining: 9,
    });
    await app.close();
  });

  it("does not activate Premium when RevenueCat subscriber has no configured entitlement", () => {
    const entitlement = parseSubscriberEntitlement(
      {
        subscriber: {
          entitlements: {},
          subscriptions: {
            "com.logmyplate.premium.monthly": {
              store: "app_store",
              purchase_date: new Date().toISOString(),
            },
          },
        },
      },
      "profile_without_premium",
      "premium",
    );

    expect(entitlement).toBeUndefined();
  });

  it("grants rewarded ad completion even while scan credits remain", async () => {
    const app = await testApp();
    const installHeaders = {
      "x-logmyplate-install-id": "install-rewarded-has-credit",
      "x-logmyplate-platform": "ios",
    };
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "ads-has-credit@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);

    const response = await app.inject({
      method: "POST",
      url: "/v1/ads/rewarded/complete",
      headers: {
        ...installHeaders,
        authorization: `Bearer ${signup.json().accessToken}`,
        "idempotency-key": "rewarded-has-credit",
      },
      payload: { provider: "admob", placement: "scan_unlock" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      grantedScan: true,
      quota: { freeRemaining: 3, rewardedRemaining: 1, premiumRemaining: 0 },
    });
    await app.close();
  });

  it("caps rewarded ad scan grants at five per day", async () => {
    const app = await testApp();
    const installHeaders = {
      "x-logmyplate-install-id": "install-rewarded-cap",
      "x-logmyplate-platform": "ios",
    };
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "ads-cap@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);
    const headers = {
      ...installHeaders,
      authorization: `Bearer ${signup.json().accessToken}`,
    };

    await exhaustFreeScanCredits(app, headers, "rewarded-cap-exhaust");

    let lastPayload: Record<string, unknown> = {};
    for (let index = 1; index <= 5; index += 1) {
      const response = await app.inject({
        method: "POST",
        url: "/v1/ads/rewarded/complete",
        headers: { ...headers, "idempotency-key": `rewarded-cap-${index}` },
        payload: { provider: "admob", placement: "scan_unlock" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ grantedScan: true });
      lastPayload = response.json();
      await consumeOneScanCredit(app, headers, `rewarded-cap-consume-${index}`);
    }

    const capped = await app.inject({
      method: "POST",
      url: "/v1/ads/rewarded/complete",
      headers: { ...headers, "idempotency-key": "rewarded-cap-6" },
      payload: { provider: "admob", placement: "scan_unlock" },
    });
    expect(capped.statusCode).toBe(200);
    lastPayload = capped.json();

    expect(lastPayload).toMatchObject({
      grantedScan: false,
      adsWatchedToday: 6,
      adsNeededForNextScan: 0,
      scansGrantedToday: 5,
      quota: { freeRemaining: 0, rewardedRemaining: 0, premiumRemaining: 0 },
    });
    await app.close();
  });

  it("uses engagement policy for rewarded ad daily scan limits", async () => {
    const fakeSql = Object.assign(
      () =>
        Promise.resolve([
          {
            value: {
              rewardedAds: {
                dailyScanLimit: 2,
              },
            },
          },
        ]),
      { end: async () => undefined },
    );
    const app = await testApp({
      repository: new InMemoryStore(),
      sql: fakeSql as never,
    });
    const installHeaders = {
      "x-logmyplate-install-id": "install-rewarded-custom-cap",
      "x-logmyplate-platform": "ios",
    };
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "ads-custom-cap@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);
    const headers = {
      ...installHeaders,
      authorization: `Bearer ${signup.json().accessToken}`,
    };

    await exhaustFreeScanCredits(app, headers, "rewarded-custom-cap-exhaust");

    let lastPayload: Record<string, unknown> = {};
    for (let index = 1; index <= 2; index += 1) {
      const response = await app.inject({
        method: "POST",
        url: "/v1/ads/rewarded/complete",
        headers: { ...headers, "idempotency-key": `rewarded-custom-cap-${index}` },
        payload: { provider: "admob", placement: "scan_unlock" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ grantedScan: true });
      lastPayload = response.json();
      await consumeOneScanCredit(app, headers, `rewarded-custom-cap-consume-${index}`);
    }

    const capped = await app.inject({
      method: "POST",
      url: "/v1/ads/rewarded/complete",
      headers: { ...headers, "idempotency-key": "rewarded-custom-cap-3" },
      payload: { provider: "admob", placement: "scan_unlock" },
    });
    expect(capped.statusCode).toBe(200);
    lastPayload = capped.json();

    expect(lastPayload).toMatchObject({
      grantedScan: false,
      adsWatchedToday: 3,
      adsNeededForNextScan: 0,
      scansGrantedToday: 2,
      dailyScanLimit: 2,
      quota: { freeRemaining: 0, rewardedRemaining: 0, premiumRemaining: 0 },
    });
    await app.close();
  });

  it("disables rewarded ad scan unlocks through engagement policy", async () => {
    const fakeSql = Object.assign(
      () =>
        Promise.resolve([
          {
            value: {
              rewardedAds: {
                enabled: false,
                dailyScanLimit: 5,
              },
            },
          },
        ]),
      { end: async () => undefined },
    );
    const app = await testApp({
      repository: new InMemoryStore(),
      sql: fakeSql as never,
    });
    const installHeaders = {
      "x-logmyplate-install-id": "install-rewarded-disabled",
      "x-logmyplate-platform": "ios",
    };
    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "ads-disabled@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);
    const headers = {
      ...installHeaders,
      authorization: `Bearer ${signup.json().accessToken}`,
    };

    const bootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers,
    });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json().engagementPolicy.rewardedAds.enabled).toBe(false);
    expect(bootstrap.json().rewardedAdProgress).toMatchObject({
      adsNeededForNextScan: 0,
      scansGrantedToday: 5,
      dailyScanLimit: 5,
    });

    const response = await app.inject({
      method: "POST",
      url: "/v1/ads/rewarded/complete",
      headers: { ...headers, "idempotency-key": "rewarded-disabled" },
      payload: { provider: "admob", placement: "scan_unlock" },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: "rewarded_ads_disabled" });
    await app.close();
  });

  it("keeps signed-in rewarded scans off the anonymous install after logout", async () => {
    const app = await testApp();
    const installHeaders = {
      "x-logmyplate-install-id": "install-rewarded-logout",
      "x-logmyplate-platform": "ios",
    };

    for (let index = 1; index <= 3; index += 1) {
      const imageBytes = Buffer.from(`logout-reward-scan-${index}`);
      const prepared = await app.inject({
        method: "POST",
        url: "/v1/scans/prepare",
        headers: { ...installHeaders, "idempotency-key": `logout-prepare-${index}` },
      });
      expect(prepared.statusCode).toBe(201);

      const analyzed = await app.inject({
        method: "POST",
        url: `/v1/scans/${prepared.json().scanId}/analyze`,
        headers: { ...installHeaders, "idempotency-key": `logout-analyze-${index}` },
        payload: {
          hint: "dal rice",
          image: {
            mimeType: "image/jpeg",
            base64: imageBytes.toString("base64"),
            byteSize: imageBytes.byteLength,
          },
        },
      });
      expect(analyzed.statusCode).toBe(200);
    }

    const signup = await app.inject({
      method: "POST",
      url: "/v1/auth/email/signup",
      headers: installHeaders,
      payload: { email: "logout-reward@example.com", password: "secret1" },
    });
    expect(signup.statusCode).toBe(201);
    const accountHeaders = {
      ...installHeaders,
      authorization: `Bearer ${signup.json().accessToken}`,
    };

    const rewarded = await app.inject({
      method: "POST",
      url: "/v1/ads/rewarded/complete",
      headers: { ...accountHeaders, "idempotency-key": "logout-rewarded-1" },
      payload: { provider: "admob", placement: "scan_unlock" },
    });
    expect(rewarded.statusCode).toBe(200);

    const accountBootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers: accountHeaders,
    });
    expect(accountBootstrap.statusCode).toBe(200);
    expect(accountBootstrap.json().quota).toMatchObject({
      freeRemaining: 0,
      rewardedRemaining: 1,
      premiumRemaining: 0,
    });

    const logout = await app.inject({
      method: "POST",
      url: "/v1/auth/logout",
      headers: accountHeaders,
    });
    expect(logout.statusCode).toBe(204);

    const anonymousBootstrap = await app.inject({
      method: "GET",
      url: "/v1/app/bootstrap",
      headers: installHeaders,
    });
    expect(anonymousBootstrap.statusCode).toBe(200);
    expect(anonymousBootstrap.json().profile).toMatchObject({ authMethod: "anonymous" });
    expect(anonymousBootstrap.json().quota).toMatchObject({
      freeRemaining: 0,
      rewardedRemaining: 0,
      premiumRemaining: 0,
    });
    await app.close();
  });

  it("passes plate notes into AI analysis", async () => {
    let seenInput: AnalyzeMealImageInput | undefined;
    const aiProvider: AiProvider = {
      async analyzeMealImage(input) {
        seenInput = input;
        const analysis = analyzeWithMockProvider(input.scanId);
        return {
          analysis,
          providerRun: {
            provider: "mock",
            model: "test-provider",
            promptVersion: "test",
            schemaVersion: "scan_v1",
          },
        };
      },
    };
    const repository = new InMemoryStore();
    const app = await buildApp({
      repository,
      aiProvider,
      mealImageStorage: new DisabledStorage(),
    });
    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { "idempotency-key": "hint-prepare" },
    });
    const scanId = prepared.json().scanId as string;

    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { "idempotency-key": "hint-analyze" },
      payload: {
        hint: "dal chawal roti",
        image: {
          mimeType: "image/jpeg",
          base64: "AQID",
          byteSize: 3,
        },
      },
    });

    expect(analyzed.statusCode).toBe(200);
    expect(seenInput).toMatchObject({
      scanId,
      userHint: "dal chawal roti",
      image: {
        mimeType: "image/jpeg",
        base64: "AQID",
        byteSize: 3,
      },
    });
    await expect(repository.getScan(scanId)).resolves.toMatchObject({
      userHint: "dal chawal roti",
      status: "ready_for_review",
    });
    await app.close();
  });

  it("routes food photo prompt keys from request locale and region", async () => {
    const seenInputs: AnalyzeMealImageInput[] = [];
    const aiProvider: AiProvider = {
      async analyzeMealImage(input) {
        seenInputs.push(input);
        return {
          analysis: analyzeWithMockProvider(input.scanId),
          providerRun: {
            provider: "mock",
            model: "test-provider",
            promptVersion: "test",
            schemaVersion: "scan_v1",
          },
        };
      },
    };
    const app = await buildApp({
      repository: new InMemoryStore(),
      aiProvider,
      mealImageStorage: new DisabledStorage(),
    });

    const analyze = async ({
      key,
      headers,
      imageBase64,
    }: {
      key: string;
      headers: Record<string, string>;
      imageBase64: string;
    }) => {
      const prepared = await app.inject({
        method: "POST",
        url: "/v1/scans/prepare",
        headers: { "idempotency-key": `prompt-route-prepare-${key}`, ...headers },
      });
      const scanId = prepared.json().scanId as string;
      const analyzed = await app.inject({
        method: "POST",
        url: `/v1/scans/${scanId}/analyze`,
        headers: { "idempotency-key": `prompt-route-analyze-${key}`, ...headers },
        payload: {
          hint: "meal plate",
          image: {
            mimeType: "image/jpeg",
            base64: imageBase64,
            byteSize: Buffer.from(imageBase64, "base64").byteLength,
          },
        },
      });
      expect(analyzed.statusCode).toBe(200);
    };

    await analyze({
      key: "india",
      headers: {
        "x-logmyplate-region": "IN",
        "x-logmyplate-locale": "en-IN",
        "x-logmyplate-timezone": "IST",
      },
      imageBase64: "AQID",
    });
    await analyze({
      key: "global",
      headers: {
        "x-logmyplate-region": "US",
        "x-logmyplate-locale": "en-US",
        "x-logmyplate-timezone": "PST",
      },
      imageBase64: "BAUG",
    });

    expect(seenInputs).toHaveLength(2);
    expect(seenInputs[0]).toMatchObject({
      promptKey: indiaFoodPhotoPromptKey,
      region: "IN",
      locale: "en-IN",
      timezone: "IST",
    });
    expect(seenInputs[1]).toMatchObject({
      promptKey: globalFoodPhotoPromptKey,
      region: "US",
      locale: "en-US",
      timezone: "PST",
    });
    await app.close();
  });

  it("does not consume scan credit when AI detects no food", async () => {
    const aiProvider: AiProvider = {
      async analyzeMealImage(input) {
        return {
          analysis: {
            scanId: input.scanId,
            status: "ready_for_review",
            mealType: "snack",
            mealName: "No food detected",
            detectedLanguage: "en",
            items: [],
            totals: {
              calories: 0,
              proteinG: 0,
              carbsG: 0,
              fatG: 0,
            },
          },
          providerRun: {
            provider: "mock",
            model: "test-no-food-provider",
            promptVersion: "test",
            schemaVersion: "scan_v1",
          },
        };
      },
    };
    const repository = new InMemoryStore();
    const mealImageStorage = new TestMealImageStorage();
    const app = await buildApp({
      repository,
      aiProvider,
      mealImageStorage,
    });
    const beforeQuota = await app.inject({ method: "GET", url: "/v1/quota" });
    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { "idempotency-key": "no-food-prepare" },
    });
    const scanId = prepared.json().scanId as string;

    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { "idempotency-key": "no-food-analyze" },
      payload: {
        hint: "plate",
        image: {
          mimeType: "image/jpeg",
          base64: "AQID",
          byteSize: 3,
        },
      },
    });
    const afterQuota = await app.inject({ method: "GET", url: "/v1/quota" });

    expect(analyzed.statusCode).toBe(422);
    expect(analyzed.json()).toMatchObject({
      error: "no_food_detected",
      retryable: false,
    });
    expect(afterQuota.json()).toMatchObject(beforeQuota.json());
    // The photo is kept even though no food was found: a rejection nobody can
    // look at afterwards cannot be told apart from a genuine non-food image.
    expect(mealImageStorage.uploads).toHaveLength(1);
    await expect(repository.getScan(scanId)).resolves.toMatchObject({
      status: "failed",
      analyzedResponse: {
        mealName: "No food detected",
        items: [],
      },
    });
    await app.close();
  });

  it("rate limits repeated no-food scan attempts before calling AI again", async () => {
    const previousLimit = process.env.NO_FOOD_SCAN_DAILY_LIMIT;
    process.env.NO_FOOD_SCAN_DAILY_LIMIT = "2";
    let calls = 0;
    const aiProvider: AiProvider = {
      async analyzeMealImage(input) {
        calls += 1;
        return {
          analysis: {
            scanId: input.scanId,
            status: "ready_for_review",
            mealType: "snack",
            mealName: "No food detected",
            detectedLanguage: "en",
            items: [],
            totals: {
              calories: 0,
              proteinG: 0,
              carbsG: 0,
              fatG: 0,
            },
          },
          providerRun: {
            provider: "mock",
            model: "test-no-food-provider",
            promptVersion: "test",
            schemaVersion: "scan_v1",
          },
        };
      },
    };
    const app = await buildApp({
      repository: new InMemoryStore(),
      aiProvider,
      mealImageStorage: new DisabledStorage(),
    });
    // Each attempt uses a *different* photo: the limit counts distinct
    // rejected images, so reusing one would never reach it.
    const analyze = async (key: string, base64: string) => {
      const prepared = await app.inject({
        method: "POST",
        url: "/v1/scans/prepare",
        headers: { "idempotency-key": `no-food-limit-prepare-${key}` },
      });
      return app.inject({
        method: "POST",
        url: `/v1/scans/${prepared.json().scanId}/analyze`,
        headers: { "idempotency-key": `no-food-limit-analyze-${key}` },
        payload: {
          hint: "plate",
          image: {
            mimeType: "image/jpeg",
            base64,
            byteSize: 3,
          },
        },
      });
    };

    try {
      expect((await analyze("one", "AQID")).statusCode).toBe(422);
      expect((await analyze("two", "BAUG")).statusCode).toBe(422);
      const blocked = await analyze("three", "BwgJ");

      expect(blocked.statusCode).toBe(429);
      expect(blocked.json()).toMatchObject({
        error: "no_food_scan_limit_exceeded",
        retryable: false,
      });
      expect(calls).toBe(2);
    } finally {
      if (previousLimit === undefined) {
        delete process.env.NO_FOOD_SCAN_DAILY_LIMIT;
      } else {
        process.env.NO_FOOD_SCAN_DAILY_LIMIT = previousLimit;
      }
      await app.close();
    }
  });

  it("does not spend the no-food limit on retries of the same photo", async () => {
    const previousLimit = process.env.NO_FOOD_SCAN_DAILY_LIMIT;
    process.env.NO_FOOD_SCAN_DAILY_LIMIT = "2";
    const aiProvider: AiProvider = {
      async analyzeMealImage(input) {
        return {
          analysis: {
            scanId: input.scanId,
            status: "ready_for_review",
            mealType: "snack",
            mealName: "No food detected",
            detectedLanguage: "en",
            items: [],
            totals: { calories: 0, proteinG: 0, carbsG: 0, fatG: 0 },
          },
          providerRun: {
            provider: "mock",
            model: "test-no-food-provider",
            promptVersion: "test",
            schemaVersion: "scan_v1",
          },
        };
      },
    };
    const app = await buildApp({
      repository: new InMemoryStore(),
      aiProvider,
      mealImageStorage: new DisabledStorage(),
    });
    const retrySamePhoto = async (key: string) => {
      const prepared = await app.inject({
        method: "POST",
        url: "/v1/scans/prepare",
        headers: { "idempotency-key": `no-food-retry-prepare-${key}` },
      });
      return app.inject({
        method: "POST",
        url: `/v1/scans/${prepared.json().scanId}/analyze`,
        headers: { "idempotency-key": `no-food-retry-analyze-${key}` },
        payload: {
          hint: "roasted chana, almonds, walnuts, pumpkin and sunflower seeds",
          image: { mimeType: "image/jpeg", base64: "AQID", byteSize: 3 },
        },
      });
    };

    try {
      // Three taps of Retry on one stubborn plate. Every attempt must reach
      // the model: the user is not producing new non-food images, and locking
      // them out of scanning for a day over one photo is the bug this guards.
      expect((await retrySamePhoto("one")).statusCode).toBe(422);
      expect((await retrySamePhoto("two")).statusCode).toBe(422);
      expect((await retrySamePhoto("three")).statusCode).toBe(422);
    } finally {
      if (previousLimit === undefined) {
        delete process.env.NO_FOOD_SCAN_DAILY_LIMIT;
      } else {
        process.env.NO_FOOD_SCAN_DAILY_LIMIT = previousLimit;
      }
      await app.close();
    }
  });

  it("requires a concise plate note before analysis", async () => {
    const app = await testApp();
    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { "idempotency-key": "missing-hint-prepare" },
    });
    const scanId = prepared.json().scanId as string;

    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { "idempotency-key": "missing-hint-analyze" },
      payload: {
        image: {
          mimeType: "image/jpeg",
          base64: "AQID",
          byteSize: 3,
        },
      },
    });

    expect(analyzed.statusCode).toBe(400);
    expect(analyzed.json()).toMatchObject({ error: "invalid_scan_image" });
    await app.close();
  });

  it("rejects invalid scan image payloads", async () => {
    const app = await testApp();
    const prepared = await app.inject({
      method: "POST",
      url: "/v1/scans/prepare",
      headers: { "idempotency-key": "invalid-image-prepare" },
    });
    const scanId = prepared.json().scanId as string;

    const analyzed = await app.inject({
      method: "POST",
      url: `/v1/scans/${scanId}/analyze`,
      headers: { "idempotency-key": "invalid-image-analyze" },
      payload: {
        image: {
          mimeType: "image/gif",
          base64: "",
          byteSize: 0,
        },
      },
    });

    expect(analyzed.statusCode).toBe(400);
    expect(analyzed.json()).toMatchObject({ error: "invalid_scan_image" });
    await app.close();
  });

  describe("subscription hardening", () => {
    const TOKEN = "test-webhook-token";
    const rcWithToken = {
      restApiKey: undefined as string | undefined,
      apiBaseUrl: "https://api.revenuecat.com/v1",
      entitlementId: "premium",
      premiumMonthlyScanLimit: 300,
      premiumDailyScanLimit: 10,
      webhookAuthToken: TOKEN,
    };

    const signupProfile = async (app: Awaited<ReturnType<typeof testApp>>, email: string) => {
      const installHeaders = {
        "x-logmyplate-install-id": `install-${email.replace(/[^a-z0-9]/g, "")}`,
        "x-logmyplate-platform": "ios",
      };
      const signup = await app.inject({
        method: "POST",
        url: "/v1/auth/email/signup",
        headers: installHeaders,
        payload: { email, password: "secret1" },
      });
      expect(signup.statusCode).toBe(201);
      return {
        profileId: signup.json().profile.id as string,
        headers: {
          ...installHeaders,
          authorization: `Bearer ${signup.json().accessToken}`,
        },
      };
    };

    const webhookPayload = (
      type: string,
      appUserId: string,
      overrides: Record<string, unknown> = {},
    ) => ({
      method: "POST" as const,
      url: "/v1/subscription/revenuecat/webhook",
      headers: { authorization: `Bearer ${TOKEN}` },
      payload: {
        event: {
          id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          type,
          app_user_id: appUserId,
          entitlement_ids: ["premium"],
          product_id: "com.logmyplate.premium.monthly",
          store: "APP_STORE",
          purchased_at_ms: Date.now(),
          expiration_at_ms: Date.now() + 30 * 24 * 60 * 60 * 1000,
          environment: "SANDBOX",
          ...overrides,
        },
      },
    });

    const sendRCWebhook = (
      app: Awaited<ReturnType<typeof testApp>>,
      type: string,
      appUserId: string,
      overrides: Record<string, unknown> = {},
    ) => app.inject(webhookPayload(type, appUserId, overrides));

    it("1. auth fail-closed: returns 401 when webhookAuthToken is not configured", async () => {
      const app = await testApp({
        revenueCat: { ...rcWithToken, webhookAuthToken: undefined },
      });
      const res = await app.inject({
        method: "POST",
        url: "/v1/subscription/revenuecat/webhook",
        payload: { event: { id: "test", type: "TEST", app_user_id: "u1" } },
      });
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({ error: "invalid_revenuecat_webhook_auth" });
      await app.close();
    });

    it("2. auth required match: rejects wrong auth and accepts correct Bearer token", async () => {
      const app = await testApp({ revenueCat: rcWithToken });
      const { profileId } = await signupProfile(app, "auth-match@example.com");

      const wrong = await app.inject({
        ...webhookPayload("INITIAL_PURCHASE", profileId),
        headers: { authorization: "Bearer wrong-token" },
      });
      expect(wrong.statusCode).toBe(401);

      const correct = await app.inject(webhookPayload("INITIAL_PURCHASE", profileId));
      expect(correct.statusCode).toBe(200);
      expect(correct.json()).toEqual({ received: true });

      const raw = await app.inject({
        ...webhookPayload("INITIAL_PURCHASE", profileId),
        headers: { authorization: TOKEN },
      });
      expect(raw.statusCode).toBe(200);
      await app.close();
    });

    it("3. orphan profile: returns 200 for valid-UUID-but-nonexistent app_user_id", async () => {
      const app = await testApp({ revenueCat: rcWithToken });
      const res = await sendRCWebhook(
        app,
        "INITIAL_PURCHASE",
        "00000000-0000-4000-8000-000000000001",
      );
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ received: true });
      await app.close();
    });

    it("4. out-of-order: rejects EXPIRATION with older period end after RENEWAL", async () => {
      const app = await testApp({ revenueCat: rcWithToken });
      const { profileId, headers } = await signupProfile(app, "outoforder@example.com");
      const now = Date.now();
      const day30 = now + 30 * 24 * 60 * 60 * 1000;
      const day60 = now + 60 * 24 * 60 * 60 * 1000;

      await sendRCWebhook(app, "INITIAL_PURCHASE", profileId, {
        expiration_at_ms: day30,
      });
      let sub = await app.inject({ method: "GET", url: "/v1/subscription", headers });
      expect(sub.json().active).toBe(true);

      await sendRCWebhook(app, "RENEWAL", profileId, { expiration_at_ms: day60 });
      sub = await app.inject({ method: "GET", url: "/v1/subscription", headers });
      expect(sub.json().active).toBe(true);

      await sendRCWebhook(app, "EXPIRATION", profileId, { expiration_at_ms: day30 });
      sub = await app.inject({ method: "GET", url: "/v1/subscription", headers });
      expect(sub.json().active).toBe(true);
      expect(sub.json().status).toBe("active");
      await app.close();
    });

    it("5. billing recovery: transitions billing_issue → active after RENEWAL", async () => {
      const app = await testApp({ revenueCat: rcWithToken });
      const { profileId, headers } = await signupProfile(app, "billing@example.com");

      await sendRCWebhook(app, "INITIAL_PURCHASE", profileId);
      await sendRCWebhook(app, "BILLING_ISSUE", profileId);

      let sub = await app.inject({ method: "GET", url: "/v1/subscription", headers });
      expect(sub.json().status).toBe("billing_issue");

      await sendRCWebhook(app, "RENEWAL", profileId);
      sub = await app.inject({ method: "GET", url: "/v1/subscription", headers });
      expect(sub.json().status).toBe("active");
      expect(sub.json().active).toBe(true);
      await app.close();
    });

    it("6. lifecycle: transitions cancelled → active after UNCANCELLATION", async () => {
      const app = await testApp({ revenueCat: rcWithToken });
      const { profileId, headers } = await signupProfile(app, "lifecycle@example.com");

      await sendRCWebhook(app, "INITIAL_PURCHASE", profileId);
      await sendRCWebhook(app, "CANCELLATION", profileId);

      let sub = await app.inject({ method: "GET", url: "/v1/subscription", headers });
      expect(sub.json().status).toBe("cancelled");
      expect(sub.json().willRenew).toBe(false);

      await sendRCWebhook(app, "UNCANCELLATION", profileId);
      sub = await app.inject({ method: "GET", url: "/v1/subscription", headers });
      expect(sub.json().status).toBe("active");
      expect(sub.json().willRenew).toBe(true);
      await app.close();
    });

    it("7. product change: keeps active with new product id after PRODUCT_CHANGE", async () => {
      const app = await testApp({ revenueCat: rcWithToken });
      const { profileId, headers } = await signupProfile(app, "product-change@example.com");

      await sendRCWebhook(app, "INITIAL_PURCHASE", profileId);
      await sendRCWebhook(app, "PRODUCT_CHANGE", profileId, {
        product_id: "com.logmyplate.premium.yearly",
      });

      const sub = await app.inject({ method: "GET", url: "/v1/subscription", headers });
      expect(sub.json().active).toBe(true);
      expect(sub.json().productId).toBe("com.logmyplate.premium.yearly");
      await app.close();
    });

    it("8. premium scan limits: does not consume premium credit beyond cap", async () => {
      const app = await testApp({ revenueCat: rcWithToken });
      const { profileId, headers } = await signupProfile(app, "scanlimit@example.com");

      await sendRCWebhook(app, "INITIAL_PURCHASE", profileId);

      let sub = await app.inject({ method: "GET", url: "/v1/subscription", headers });
      expect(sub.json().usage.premiumRemaining).toBe(10);

      for (let i = 0; i < 10; i++) {
        await consumeOneScanCredit(app, headers, `scanlimit-${i}`);
      }

      sub = await app.inject({ method: "GET", url: "/v1/subscription", headers });
      expect(sub.json().usage.premiumRemaining).toBe(0);
      expect(sub.json().usage.usedThisPeriod).toBe(10);

      await consumeOneScanCredit(app, headers, "scanlimit-after");
      sub = await app.inject({ method: "GET", url: "/v1/subscription", headers });
      expect(sub.json().usage.premiumRemaining).toBe(0);
      await app.close();
    });

    it("9. expiration: shows active=false when current_period_end is in the past", async () => {
      const app = await testApp({ revenueCat: rcWithToken });
      const { profileId, headers } = await signupProfile(app, "expired@example.com");

      await sendRCWebhook(app, "INITIAL_PURCHASE", profileId, {
        expiration_at_ms: Date.now() - 1000,
      });

      const sub = await app.inject({ method: "GET", url: "/v1/subscription", headers });
      expect(sub.json().active).toBe(false);
      await app.close();
    });

    it("10. sync route: no crash when REST key missing, rejects profile mismatch", async () => {
      const app = await testApp({ revenueCat: rcWithToken });
      const { profileId, headers } = await signupProfile(app, "sync@example.com");

      const sync = await app.inject({
        method: "POST",
        url: "/v1/subscription/revenuecat/sync",
        headers: {
          ...headers,
          "content-type": "application/json",
          "idempotency-key": "sync-test-1",
        },
        payload: {},
      });
      expect(sync.statusCode).toBe(200);

      const mismatch = await app.inject({
        method: "POST",
        url: "/v1/subscription/revenuecat/sync",
        headers: {
          ...headers,
          "content-type": "application/json",
          "idempotency-key": "sync-test-2",
        },
        payload: { appUserId: "some-other-id" },
      });
      expect(mismatch.statusCode).toBe(403);
      expect(mismatch.json()).toMatchObject({ error: "subscription_profile_mismatch" });
      await app.close();
    });
  });

  describe("meal health score (Parts A-E)", () => {
    const setUpAccount = async (
      app: Awaited<ReturnType<typeof testApp>>,
      slug: string,
      health?: Record<string, unknown>,
    ) => {
      const installHeaders = {
        "x-logmyplate-install-id": `${slug}-install`,
        "x-logmyplate-platform": "ios",
      };
      const signup = await app.inject({
        method: "POST",
        url: "/v1/auth/email/signup",
        headers: installHeaders,
        payload: { email: `${slug}@example.com`, password: "secret1" },
      });
      expect(signup.statusCode).toBe(201);
      const accountHeaders = {
        ...installHeaders,
        authorization: `Bearer ${signup.json().accessToken}`,
      };

      if (health) {
        const saved = await app.inject({
          method: "PUT",
          url: "/v1/profiles/me/health",
          headers: { ...accountHeaders, "idempotency-key": `${slug}-health` },
          payload: health,
        });
        expect(saved.statusCode).toBe(200);
      }
      return accountHeaders;
    };

    const logAMeal = async (
      app: Awaited<ReturnType<typeof testApp>>,
      accountHeaders: Record<string, string>,
      slug: string,
    ) => {
      const prepared = await app.inject({
        method: "POST",
        url: "/v1/scans/prepare",
        headers: { ...accountHeaders, "idempotency-key": `${slug}-prepare` },
      });
      const scanId = prepared.json().scanId as string;

      const analyzed = await app.inject({
        method: "POST",
        url: `/v1/scans/${scanId}/analyze`,
        headers: { ...accountHeaders, "idempotency-key": `${slug}-analyze` },
        payload: {
          hint: "dal rice roti sabzi",
          image: { mimeType: "image/jpeg", base64: "AQID", byteSize: 3 },
        },
      });
      const analysis = analyzed.json();

      const confirmed = await app.inject({
        method: "POST",
        url: `/v1/scans/${scanId}/confirm`,
        headers: { ...accountHeaders, "idempotency-key": `${slug}-confirm` },
        payload: {
          mealType: analysis.mealType,
          title: analysis.mealName,
          items: analysis.items.map((item: AnalyzedTestItem) => ({
            name: item.name,
            quantity: item.quantity,
            unit: item.unit,
            estimatedGrams: item.estimatedGrams,
            nutrition: item.nutrition,
          })),
        },
      });
      expect(confirmed.statusCode).toBe(201);
      return confirmed.json();
    };

    const healthPayload = {
      heightCm: 175,
      weightKg: 70,
      ageYears: 30,
      sex: "male",
      activityLevel: "moderate",
      goal: "maintain",
    };

    it("rates today as stars, never as a number", async () => {
      const app = await testApp();
      const headers = await setUpAccount(app, "rating-stars", healthPayload);
      await logAMeal(app, headers, "rating-stars");

      const today = await app.inject({
        method: "GET",
        url: "/v1/journal/today",
        headers,
      });
      expect(today.statusCode).toBe(200);

      const rating = today.json().rating;
      expect(rating.stars).toBeGreaterThanOrEqual(1);
      expect(rating.stars).toBeLessThanOrEqual(5);
      expect(rating.level).toBe("daily");
      expect(rating.message).toBeTruthy();
      // The 0-100 score is internal. It must not be reachable from the wire.
      expect(rating).not.toHaveProperty("score");
      await app.close();
    });

    it("marks today provisional, because the day is still in progress", async () => {
      const app = await testApp();
      const headers = await setUpAccount(app, "rating-provisional", healthPayload);
      await logAMeal(app, headers, "rating-provisional");

      const today = await app.inject({ method: "GET", url: "/v1/journal/today", headers });
      // Someone who has logged only breakfast is not having a one-star day; the
      // app needs this flag to frame the card as live rather than final.
      expect(today.json().rating.provisional).toBe(true);
      await app.close();
    });

    it("shows a rating from the very first meal", async () => {
      const app = await testApp();
      const headers = await setUpAccount(app, "rating-first-meal", healthPayload);

      const before = await app.inject({ method: "GET", url: "/v1/journal/today", headers });
      // Nothing logged yet: an untracked day is not a bad day, so no rating.
      expect(before.json().rating).toBeUndefined();

      await logAMeal(app, headers, "rating-first-meal");
      const after = await app.inject({ method: "GET", url: "/v1/journal/today", headers });
      expect(after.json().rating).toBeDefined();
      await app.close();
    });

    it("still rates a user who has set no health target", async () => {
      const app = await testApp();
      const headers = await setUpAccount(app, "rating-no-target");
      const confirmed = await logAMeal(app, headers, "rating-no-target");

      // The rating asks how healthy the food is, which does not depend on
      // anyone's height. Requiring a profile would have left most users with a
      // blank home screen for no reason.
      expect(confirmed.meal.rating).toBeDefined();

      const today = await app.inject({ method: "GET", url: "/v1/journal/today", headers });
      expect(today.json().rating).toBeDefined();
      expect(today.json().meals[0].rating).toBeDefined();
      await app.close();
    });

    it("shows a lower rating to a user who selected a condition", async () => {
      // The stored score stays universal; the condition changes only what this
      // user is shown. Same food, same server, two different screens.
      const plainApp = await testApp();
      const plainHeaders = await setUpAccount(plainApp, "rating-plain", healthPayload);
      const plain = await logAMeal(plainApp, plainHeaders, "rating-plain");

      const diabeticApp = await testApp();
      const diabeticHeaders = await setUpAccount(diabeticApp, "rating-diabetic", {
        ...healthPayload,
        healthFocus: ["diabetes"],
      });
      const diabetic = await logAMeal(diabeticApp, diabeticHeaders, "rating-diabetic");

      expect(plain.meal.rating).toBeDefined();
      expect(diabetic.meal.rating).toBeDefined();
      // The mock meal carries sugar, so diabetes must not read higher than none.
      expect(diabetic.meal.rating.stars).toBeLessThanOrEqual(plain.meal.rating.stars);

      await plainApp.close();
      await diabeticApp.close();
    });

    it("makes the day the average of its meals, so they cannot contradict", async () => {
      const app = await testApp();
      const headers = await setUpAccount(app, "rating-average", healthPayload);
      await logAMeal(app, headers, "rating-average");

      const today = await app.inject({ method: "GET", url: "/v1/journal/today", headers });
      const body = today.json();
      const mealStars = body.meals.map(
        (meal: { rating?: { stars: number } }) => meal.rating?.stars,
      );

      // With one meal logged, the day must read exactly as that meal does.
      expect(mealStars).toHaveLength(1);
      expect(body.rating.stars).toBe(mealStars[0]);
      await app.close();
    });

    it("keeps the per-meal rating available on the meal itself", async () => {
      const app = await testApp();
      const headers = await setUpAccount(app, "rating-meal", healthPayload);
      const confirmed = await logAMeal(app, headers, "rating-meal");

      expect(confirmed.meal.rating.level).toBe("meal");
      expect(confirmed.meal.rating).not.toHaveProperty("score");

      // The explanation behind the stars travels as words only.
      const reasons = confirmed.meal.rating.reasons as Array<{
        tone: string;
        code: string;
        text: string;
      }>;
      expect(reasons.length).toBeGreaterThan(0);
      for (const reason of reasons) {
        expect(["good", "watch"]).toContain(reason.tone);
        expect(reason.text).not.toMatch(/\d/);
      }

      const meal = await app.inject({
        method: "GET",
        url: `/v1/meals/${confirmed.mealId}`,
        headers,
      });
      expect(meal.json().rating.stars).toBe(confirmed.meal.rating.stars);
      await app.close();
    });

    it("still sends plateScore alongside the new rating", async () => {
      const app = await testApp();
      const headers = await setUpAccount(app, "rating-comdat", healthPayload);
      const confirmed = await logAMeal(app, headers, "rating-compat");

      // Builds already in testers' hands read plateScore and know nothing about
      // `rating`. Both travel until those builds are gone.
      expect(confirmed.meal.plateScore).toBeDefined();
      expect(confirmed.meal.rating).toBeDefined();
      await app.close();
    });

    it("rates the week from daily scores, skipping untracked days", async () => {
      const app = await testApp();
      const headers = await setUpAccount(app, "rating-weekly", healthPayload);
      await logAMeal(app, headers, "rating-weekly");

      const range = await app.inject({
        method: "GET",
        url: "/v1/journal/range?days=7",
        headers,
      });
      expect(range.statusCode).toBe(200);

      const summary = range.json().summary;
      expect(summary.rating.level).toBe("weekly");
      expect(summary.rating).not.toHaveProperty("score");
      // A week is an average of meals and has no reasons of its own.
      expect(summary.rating.reasons).toEqual([]);

      const days = range.json().days;
      const rated = days.filter((day: { rating?: unknown }) => day.rating);
      // Six of the seven days have nothing logged. They are excluded from the
      // week, not scored zero.
      expect(rated).toHaveLength(1);
      // The internal daily score must not leak out with the days either.
      expect(days[0]).not.toHaveProperty("dailyScore");
      await app.close();
    });

    /**
     * Captures what the route actually hands to persistence.
     *
     * `cookingMethod` is deliberately absent from the meal contract, so asserting
     * on an API response would pass whether or not anything was written. This
     * watches the seam the wiring is responsible for; the storage itself is the
     * migration's job and the matching is covered by the domain tests.
     */
    class CreateMealSpy extends InMemoryStore {
      lastCreateMeal?: CreateMealInput;

      override async createMeal(input: CreateMealInput) {
        this.lastCreateMeal = input;
        return super.createMeal(input);
      }
    }

    it("persists the cooking method the client never sends back", async () => {
      const repository = new CreateMealSpy();
      const app = await testApp({ repository });
      const headers = await setUpAccount(app, "rating-cooking", healthPayload);
      await logAMeal(app, headers, "rating-cooking");

      // confirmScanRequest carries name, portion and nutrition only, so without
      // server-side recovery every one of these would be undefined and the Part
      // B and Part C cooking modifiers would be inert on every stored meal.
      const methods = repository.lastCreateMeal?.items.map((item) => item.cookingMethod);
      expect(methods).toEqual(["sauced_creamy", "steamed", "baked", "fried"]);
      await app.close();
    });

    it("leaves the cooking method unset for a meal logged by hand", async () => {
      const repository = new CreateMealSpy();
      const app = await testApp({ repository });
      const headers = await setUpAccount(app, "rating-nocooking", healthPayload);

      // A manual meal never had an analysis to recover from.
      const created = await app.inject({
        method: "POST",
        url: "/v1/meals",
        headers: { ...headers, "idempotency-key": "rating-nocooking-create" },
        payload: {
          mealType: "lunch",
          title: "Manual plate",
          items: [
            {
              displayName: "Rice",
              quantity: 1,
              unit: "bowl",
              grams: 150,
              nutrition: { calories: 210, proteinG: 4.2, carbsG: 45.1, fatG: 0.7 },
            },
          ],
        },
      });
      expect(created.statusCode).toBe(201);

      // Absent, not "unknown": the scorer skips the modifier rather than
      // applying a neutral one it was never told about.
      expect(repository.lastCreateMeal?.items[0].cookingMethod).toBeUndefined();
      await app.close();
    });
  });

  describe("barcode scanning", () => {
    it("successfully scans a valid barcode, consumes 1 scan credit, and returns reviewable analysis", async () => {
      const mockBarcodeProvider = new MockBarcodeFoodProvider();
      mockBarcodeProvider.setProduct("8901058852393", {
        id: "food_barcode_8901058852393",
        canonicalName: "Maggi 2-Minute Noodles Masala",
        region: "GLOBAL",
        aliases: ["Maggi"],
        source: "open_food_facts",
        barcode: "8901058852393",
        nutritionPer100g: {
          calories: 427,
          proteinG: 8,
          carbsG: 63.5,
          fatG: 15.7,
          fiberG: 3.6,
          sodiumMg: 1160,
        },
        portions: [{ unit: "serving", grams: 70, confidence: 0.95 }],
      });

      const app = await testApp({ barcodeFoodProvider: mockBarcodeProvider });
      const headers = { "x-install-id": "barcode-install-1" };

      // Prepare scan
      const prepared = await app.inject({
        method: "POST",
        url: "/v1/scans/prepare",
        headers: { ...headers, "idempotency-key": "prep-barcode-1" },
      });
      expect(prepared.statusCode).toBe(201);
      const scanId = prepared.json().scanId;

      // Scan barcode
      const scanned = await app.inject({
        method: "POST",
        url: `/v1/scans/${scanId}/barcode`,
        headers: { ...headers, "idempotency-key": "scan-barcode-1" },
        payload: { barcode: "8901058852393" },
      });

      expect(scanned.statusCode).toBe(200);
      const body = scanned.json();
      expect(body.status).toBe("ready_for_review");
      expect(body.mealName).toBe("Maggi 2-Minute Noodles Masala");
      expect(body.items).toHaveLength(1);
      expect(body.items[0].name).toBe("Maggi 2-Minute Noodles Masala");
      expect(body.items[0].estimatedGrams).toBe(70);
      expect(body.items[0].preparation).toBe("packaged");
      expect(body.totals.calories).toBe(Math.round(427 * 0.7 * 10) / 10);
      expect(body.plateScore).toBeDefined();

      // Check quota decremented by 1
      const quota = await app.inject({
        method: "GET",
        url: "/v1/quota",
        headers,
      });
      expect(quota.json().freeRemaining).toBe(2);

      await app.close();
    });

    it("returns 422 no_food_detected when barcode is unknown, without consuming credit", async () => {
      const mockBarcodeProvider = new MockBarcodeFoodProvider();
      const app = await testApp({ barcodeFoodProvider: mockBarcodeProvider });
      const headers = { "x-install-id": "barcode-install-2" };

      const prepared = await app.inject({
        method: "POST",
        url: "/v1/scans/prepare",
        headers: { ...headers, "idempotency-key": "prep-barcode-2" },
      });
      const scanId = prepared.json().scanId;

      const scanned = await app.inject({
        method: "POST",
        url: `/v1/scans/${scanId}/barcode`,
        headers: { ...headers, "idempotency-key": "scan-barcode-2" },
        payload: { barcode: "999999999999" },
      });

      expect(scanned.statusCode).toBe(422);
      expect(scanned.json().error).toBe("no_food_detected");

      // Verify quota is intact (still 3 free scans remaining)
      const quota = await app.inject({
        method: "GET",
        url: "/v1/quota",
        headers,
      });
      expect(quota.json().freeRemaining).toBe(3);

      await app.close();
    });

    it("returns 402 scan_credit_required when user quota is exhausted", async () => {
      const mockBarcodeProvider = new MockBarcodeFoodProvider();
      mockBarcodeProvider.setProduct("1234567890", {
        id: "food_test",
        canonicalName: "Snack Bar",
        region: "GLOBAL",
        aliases: [],
        source: "open_food_facts",
        barcode: "1234567890",
        nutritionPer100g: { calories: 200, proteinG: 5, carbsG: 30, fatG: 5 },
        portions: [{ unit: "serving", grams: 50, confidence: 0.9 }],
      });

      const app = await testApp({ barcodeFoodProvider: mockBarcodeProvider });
      const headers = { "x-install-id": "barcode-install-exhaust" };

      // Exhaust free credits
      await exhaustFreeScanCredits(app, headers, "barcode-exhaust");

      const prepared = await app.inject({
        method: "POST",
        url: "/v1/scans/prepare",
        headers: { ...headers, "idempotency-key": "prep-barcode-exhausted" },
      });
      const scanId = prepared.json().scanId;

      const scanned = await app.inject({
        method: "POST",
        url: `/v1/scans/${scanId}/barcode`,
        headers: { ...headers, "idempotency-key": "scan-barcode-exhausted" },
        payload: { barcode: "1234567890" },
      });

      expect(scanned.statusCode).toBe(402);
      expect(scanned.json().error).toBe("scan_credit_required");

      await app.close();
    });

    it("returns 400 for invalid barcode payload", async () => {
      const app = await testApp();
      const prepared = await app.inject({
        method: "POST",
        url: "/v1/scans/prepare",
        headers: { "idempotency-key": "prep-bad-barcode" },
      });
      const scanId = prepared.json().scanId;

      const scanned = await app.inject({
        method: "POST",
        url: `/v1/scans/${scanId}/barcode`,
        headers: { "idempotency-key": "scan-bad-barcode" },
        payload: { barcode: "123" }, // too short (< 8 chars)
      });

      expect(scanned.statusCode).toBe(400);
      expect(scanned.json().error).toBe("invalid_barcode");

      await app.close();
    });
  });
});
