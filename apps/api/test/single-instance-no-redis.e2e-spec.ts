import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  closeTestContext,
  createTestContext,
  resetTestState,
  type TestContext,
} from "./helpers/test-app";

describe("Single-instance mode without Redis (ADR-0015)", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext({ disableRedis: true, trustProxyHops: 1 });
  });

  beforeEach(async () => {
    await resetTestState(ctx.prisma, ctx.redis, ctx.storage);
  });

  afterAll(async () => {
    await closeTestContext(ctx);
  });

  it("boots cleanly with REDIS_URL unset, reports redis=disabled on /health, and enforces rate limit in memory", async () => {
    expect(ctx.redis.isEnabled()).toBe(false);
    const server = ctx.app.getHttpServer();

    const health = await request(server).get("/health").expect(200);
    expect(health.body).toEqual({
      status: "ok",
      db: "up",
      redis: "disabled",
      syncCoreVersion: "0.1.0",
      entities: ["transaction", "wallet", "category", "budget"],
      transactionValid: true,
    });

    // Giới hạn per-IP trên /auth/login (limit=10) vẫn hoạt động qua bộ nhớ cục bộ
    let hit429 = false;
    for (let i = 0; i < 12; i += 1) {
      const res = await request(server)
        .post("/auth/login")
        .set("X-Forwarded-For", "198.51.100.99")
        .send({ email: `mem-rate-${i}@example.com`, password: "WrongPassword123!" });
      if (res.status === 429) {
        hit429 = true;
        break;
      }
      expect(res.status).toBe(401);
    }
    expect(hit429).toBe(true);
  });
});
