import { RequestMethod } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { HealthController } from "../src/health/health.controller";
import { HealthService } from "../src/health/health.service";
import { closeTestContext, createTestContext, type TestContext } from "./helpers/test-app";

describe("Health HTTP E2E & NestJS DI metadata", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext();
  });

  afterAll(async () => {
    await closeTestContext(ctx);
  });

  it("preserves NestJS decorator metadata via SWC and responds 200 OK on GET /health", async () => {
    const paramTypes = Reflect.getMetadata("design:paramtypes", HealthController) as unknown[];
    expect(paramTypes).toEqual([HealthService]);
    expect(Reflect.getMetadata("path", HealthController)).toBe("health");
    expect(Reflect.getMetadata("method", HealthController.prototype.getHealth)).toBe(
      RequestMethod.GET,
    );

    const res = await request(ctx.app.getHttpServer()).get("/health").expect(200);
    expect(res.body).toEqual({
      status: "ok",
      db: "up",
      redis: "up",
      syncCoreVersion: "0.1.0",
      entities: ["transaction", "wallet", "category", "budget"],
      transactionValid: true,
    });
  });
});
