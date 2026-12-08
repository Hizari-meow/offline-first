import { describe, expect, it } from "vitest";
import { scrubTelemetryBreadcrumb, scrubTelemetryEvent } from "../src";

describe("Telemetry PII & financial data scrubber", () => {
  it("strips amounts, notes, wallet/category names, emails, JWTs, passwords, IPs, and age keys", () => {
    const jwt = [
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
      "eyJzdWIiOiIxMjM0In0",
      "signaturepart123",
    ].join(".");
    const ageKey = `AGE-SECRET-KEY-1${"Q".repeat(58)}`;

    const rawEvent = {
      event_id: "evt-123",
      level: "error",
      message: `Auth fail for alice@example.com with Bearer ${jwt} and ${ageKey}`,
      user: {
        id: "user-uuid-1",
        email: "alice@example.com",
        ip_address: "203.0.113.42",
        username: "alice",
      },
      request: {
        url: "https://api.example.com/sync/push?token=supersecret&cursor=10",
        method: "POST",
        cookies: "session=abc123",
        headers: {
          authorization: `Bearer ${jwt}`,
          cookie: "sid=xyz",
          "x-forwarded-for": "203.0.113.42",
          "content-type": "application/json",
        },
        data: JSON.stringify({
          deviceId: "dev-1",
          ops: [
            {
              opId: "op-1",
              entity: "transaction",
              payload: {
                amount_minor: 150000,
                note: "Trả nợ anh Ba",
                wallet_name: "Ví Vietcombank",
              },
            },
          ],
        }),
      },
      extra: {
        password: "MySecretPassword!",
        refreshToken: "rt-secret-value",
        amount_minor: 990000,
        limit_minor: 5000000,
        note: "Lương tháng 12",
        dbUrl: "postgresql://user:superpass123@db.neon.tech:5432/expense",
        walletName: "Tiền mặt",
        categoryName: "Ăn uống",
      },
    };

    const scrubbed = scrubTelemetryEvent(rawEvent);
    const serialized = JSON.stringify(scrubbed);

    expect(scrubbed.event_id).toBe("evt-123");
    expect(scrubbed.user).toEqual({ id: "user-uuid-1" });
    expect(scrubbed.request.cookies).toBe("[REDACTED]");
    expect(scrubbed.request.headers.authorization).toBe("[REDACTED]");
    expect(scrubbed.request.headers["x-forwarded-for"]).toBe("[REDACTED]");

    expect(serialized).not.toContain("alice@example.com");
    expect(serialized).not.toContain(jwt);
    expect(serialized).not.toContain(ageKey);
    expect(serialized).not.toContain("203.0.113.42");
    expect(serialized).not.toContain("MySecretPassword!");
    expect(serialized).not.toContain("rt-secret-value");
    expect(serialized).not.toContain("150000");
    expect(serialized).not.toContain("990000");
    expect(serialized).not.toContain("5000000");
    expect(serialized).not.toContain("Trả nợ anh Ba");
    expect(serialized).not.toContain("Lương tháng 12");
    expect(serialized).not.toContain("Ví Vietcombank");
    expect(serialized).not.toContain("Tiền mặt");
    expect(serialized).not.toContain("Ăn uống");
    expect(serialized).not.toContain("superpass123");
    expect(serialized).not.toContain("session=abc123");
  });

  it("handles circular references and scrubs breadcrumbs without throwing", () => {
    const extra: Record<string, unknown> = { note: "Bí mật cá nhân", okTag: "sync" };
    extra.self = extra;

    const crumb = scrubTelemetryBreadcrumb({
      category: "http",
      message: "Called /auth/login for bob@example.com",
      data: extra,
    });

    expect(crumb.message).toBe("Called /auth/login for [REDACTED_EMAIL]");
    expect(crumb.data.note).toBe("[REDACTED]");
    expect(crumb.data.okTag).toBe("sync");
    expect(crumb.data.self).toBe("[Circular]");
  });
});
