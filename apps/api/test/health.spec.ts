import "reflect-metadata";
import { RequestMethod } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { describe, expect, it } from "vitest";
import { AppModule } from "../src/app.module";
import { HealthController } from "../src/health/health.controller";
import { HealthService } from "../src/health/health.service";

describe("NestJS AppModule with Vitest + SWC decorators & sync-core", () => {
  it("emits constructor parameter metadata and resolves NestJS DI via decorators", async () => {
    const paramTypes = Reflect.getMetadata(
      "design:paramtypes",
      HealthController,
    ) as unknown[];
    expect(paramTypes).toEqual([HealthService]);

    const routePath = Reflect.getMetadata("path", HealthController) as string;
    expect(routePath).toBe("health");

    const method = Reflect.getMetadata(
      "method",
      HealthController.prototype.getHealth,
    ) as RequestMethod;
    expect(method).toBe(RequestMethod.GET);

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    const app = moduleRef.createNestApplication();
    await app.init();
    try {
      const controller = app.get(HealthController);
      expect(controller.getHealth()).toEqual({
        status: "ok",
        syncCoreVersion: "0.1.0",
        entities: ["transaction", "wallet", "category", "budget"],
        transactionValid: true,
      });
    } finally {
      await app.close();
    }
  });
});
