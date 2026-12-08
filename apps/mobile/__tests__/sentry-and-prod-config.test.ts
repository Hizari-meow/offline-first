import { createAuthSession } from "../src/auth/session";
import { resolveApiBaseUrl } from "../src/config/api-url";
import { buildMobileSentryOptions } from "../src/observability/sentry";
import { SyncEngine } from "../src/sync/engine";
import { createHttpSyncApi, RetryableError } from "../src/sync/httpApi";
import type { SyncStore } from "../src/sync/types";
import { createMemorySecureStore } from "./helpers/in-memory-sqlite";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const eas = require("../eas.json") as {
  build: Record<
    string,
    {
      android?: { buildType?: string; credentialsSource?: string };
      env?: Record<string, string>;
    }
  >;
};

describe("Stage 7 Mobile Sentry scrubber, HTTPS production guard, EAS config & cold-start tolerance", () => {
  it("disables PII/screenshots/viewHierarchy in Sentry options and scrubs financial & auth data", () => {
    const opts = buildMobileSentryOptions(
      "https://public@example.ingest.sentry.io/2",
      "production",
    );
    expect(opts.sendDefaultPii).toBe(false);
    expect(opts.attachScreenshot).toBe(false);
    expect(opts.attachViewHierarchy).toBe(false);
    expect(opts.enabled).toBe(true);

    const scrubbed = opts.beforeSend?.(
      {
        event_id: "mob-evt-1",
        message: "Sync failed for alice@example.com",
        user: { id: "user-mob-1", email: "alice@example.com", ip_address: "203.0.113.5" },
        extra: {
          amount_minor: 250000,
          limit_minor: 3000000,
          note: "Tiền thuê nhà",
          password: "UserPassword!123",
          refreshToken: "rt-mobile-secret",
        },
      } as never,
      {},
    );

    const serialized = JSON.stringify(scrubbed);
    expect(serialized).toContain("user-mob-1");
    expect(serialized).not.toContain("alice@example.com");
    expect(serialized).not.toContain("203.0.113.5");
    expect(serialized).not.toContain("250000");
    expect(serialized).not.toContain("3000000");
    expect(serialized).not.toContain("Tiền thuê nhà");
    expect(serialized).not.toContain("UserPassword!123");
    expect(serialized).not.toContain("rt-mobile-secret");
  });

  it("enforces HTTPS EXPO_PUBLIC_API_URL in production builds while permitting loopback in non-prod E2E release", () => {
    expect(() => resolveApiBaseUrl({ EXPO_PUBLIC_APP_ENV: "production" }, false)).toThrow(
      /required/i,
    );

    expect(() =>
      resolveApiBaseUrl(
        { EXPO_PUBLIC_APP_ENV: "production", EXPO_PUBLIC_API_URL: "http://api.example.com" },
        false,
      ),
    ).toThrow(/https:\/\//i);

    expect(() =>
      resolveApiBaseUrl(
        { EXPO_PUBLIC_APP_ENV: "production", EXPO_PUBLIC_API_URL: "http://localhost:3000" },
        false,
      ),
    ).toThrow(/https:\/\//i);

    expect(
      resolveApiBaseUrl(
        { EXPO_PUBLIC_APP_ENV: "production", EXPO_PUBLIC_API_URL: "https://api.example.com/" },
        false,
      ),
    ).toBe("https://api.example.com");

    // CI Android Emulator E2E release APK (không phải profile production) dùng loopback adb reverse
    expect(resolveApiBaseUrl({ EXPO_PUBLIC_API_URL: "http://localhost:3000" }, false)).toBe(
      "http://localhost:3000",
    );

    // Release build không phải profile production nhưng trỏ ra host ngoài bằng HTTP vẫn bị chặn
    expect(() =>
      resolveApiBaseUrl({ EXPO_PUBLIC_API_URL: "http://api.example.com" }, false),
    ).toThrow(/https:\/\//i);
  });

  it("verifies eas.json production profiles never set EXPO_E2E_CLEARTEXT and use remote credentials", () => {
    for (const profile of ["production-apk", "production"] as const) {
      const cfg = eas.build[profile]!;
      expect(cfg).toBeDefined();
      expect(cfg.android?.credentialsSource).toBe("remote");
      expect(cfg.env?.EXPO_PUBLIC_APP_ENV).toBe("production");
      expect(cfg.env?.EXPO_E2E_CLEARTEXT).toBeUndefined();
    }
    expect(eas.build["production-apk"]!.android?.buildType).toBe("apk");
    expect(eas.build.production!.android?.buildType).toBe("app-bundle");
  });

  it("survives sleeping server timeout / slow cold-start 503 and converges on retry without losing outbox", async () => {
    const secureStore = createMemorySecureStore({
      expense_tracker_access_token: "valid-at",
      expense_tracker_refresh_token: "valid-rt",
      expense_tracker_user_id: "u-1",
      expense_tracker_user_email: "u@example.com",
    });

    let call = 0;
    const abortableSlowFetch = (_url: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        call += 1;
        if (call === 1) {
          // Request đầu treo lâu hơn timeout -> bị AbortController ngắt giống Render đang wake up
          init?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
          return;
        }
        if (call === 2) {
          // Request 2 nhận 503 đang boot container
          resolve(new Response("booting", { status: 503 }));
          return;
        }
        // Request 3 thành công sau khi container thức dậy
        resolve(
          new Response(JSON.stringify({ changes: [], nextCursor: 0, hasMore: false }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      });

    const session = createAuthSession({
      baseUrl: "https://api.example.com",
      secureStore,
      fetchImpl: abortableSlowFetch as typeof fetch,
    });
    const api = createHttpSyncApi({
      baseUrl: "https://api.example.com",
      session,
      fetchImpl: abortableSlowFetch as typeof fetch,
      requestTimeoutMs: 40,
    });

    // Request 1 ném RetryableError("timeout"), Request 2 ném RetryableError("http_503")
    await expect(api.pull({ since: 0, limit: 10 })).rejects.toBeInstanceOf(RetryableError);
    await expect(api.pull({ since: 0, limit: 10 })).rejects.toBeInstanceOf(RetryableError);

    const statuses: string[] = [];
    const fakeStore: SyncStore = {
      takePendingOps: jest.fn(async () => []),
      markApplied: jest.fn(async () => undefined),
      markFailed: jest.fn(async () => undefined),
      releaseSending: jest.fn(async () => undefined),
      getCursor: jest.fn(async () => 0),
      applyPull: jest.fn(async () => undefined),
      isPushAllowed: jest.fn(async () => true),
      listFailedOutboxItems: jest.fn(async () => []),
      retryFailedOp: jest.fn(async () => "new-op"),
      discardFailedOp: jest.fn(async () => undefined),
    };

    const engine = new SyncEngine({
      api,
      store: fakeStore,
      deviceId: "dev-cold-1",
      isOnline: async () => true,
      onStatus: (s) => statuses.push(s),
    });

    await engine.syncNow();
    expect(statuses).toEqual(["syncing", "idle"]);
    expect(await secureStore.getItemAsync("expense_tracker_refresh_token")).toBe("valid-rt");
  });
});
