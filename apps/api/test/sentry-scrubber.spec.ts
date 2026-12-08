import { describe, expect, it } from "vitest";
import { buildApiSentryOptions } from "../src/observability/sentry";

describe("API Sentry options & PII scrubber", () => {
  it("disables default dataCollection PII and scrubs auth + sync financial fields before sending", () => {
    const opts = buildApiSentryOptions("https://public@example.ingest.sentry.io/1", "production");
    expect(opts.dataCollection).toEqual({
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: {
        document: false,
        variables: false,
      },
    });
    expect(opts.enabled).toBe(true);
    expect(opts.tracesSampleRate).toBe(0);

    const sanitized = opts.beforeSend?.(
      {
        event_id: "api-evt-1",
        user: { id: "u-1", email: "user@example.com", ip_address: "198.51.100.5" },
        request: {
          url: "https://api.example.com/auth/login",
          method: "POST",
          headers: { authorization: "Bearer secret.jwt.token" },
          data: { email: "user@example.com", password: "Password123!" },
        },
        extra: {
          amount_minor: 450000,
          note: "Chi tiêu nhạy cảm",
        },
      } as never,
      {},
    );

    const json = JSON.stringify(sanitized);
    expect(json).toContain("u-1");
    expect(json).not.toContain("user@example.com");
    expect(json).not.toContain("198.51.100.5");
    expect(json).not.toContain("secret.jwt.token");
    expect(json).not.toContain("Password123!");
    expect(json).not.toContain("450000");
    expect(json).not.toContain("Chi tiêu nhạy cảm");
  });
});
