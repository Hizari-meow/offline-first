import { describe, expect, it, vi } from "vitest";
import { getEnv } from "../src/config/env";
import { RedisThrottlerStorage } from "../src/redis/redis-throttler.storage";
import type { RedisService } from "../src/redis/redis.service";

describe("Production env validation & Redis outage resilience (ADR-0011)", () => {
  it("refuses to boot in production when JWT_ACCESS_SECRET is missing, too short, or a default placeholder", () => {
    expect(() =>
      getEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://u:p@db:5432/expense",
        REDIS_URL: "redis://redis:6379",
      }),
    ).toThrow();

    expect(() =>
      getEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://u:p@db:5432/expense",
        REDIS_URL: "redis://redis:6379",
        JWT_ACCESS_SECRET: "short-secret-under-32",
      }),
    ).toThrow(/32 characters/i);

    expect(() =>
      getEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://u:p@db:5432/expense",
        REDIS_URL: "redis://redis:6379",
        JWT_ACCESS_SECRET: "dev_jwt_access_secret_min_32_characters_long",
      }),
    ).toThrow(/placeholder/i);

    expect(
      getEnv({
        NODE_ENV: "production",
        DATABASE_URL: "postgresql://u:p@db:5432/expense",
        REDIS_URL: "redis://redis:6379",
        JWT_ACCESS_SECRET: "9f3a7d1e8c4b2a6f0e5d9c1b7a3f8e2d4c6a0b9e",
      }).NODE_ENV,
    ).toBe("production");
  });

  it("ADR-0011: fails open and logs a structured warning when Redis is unreachable", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const brokenRedis = {
        getClient() {
          return {
            eval: vi.fn().mockRejectedValue(new Error("ECONNREFUSED 127.0.0.1:6379")),
          };
        },
      } as unknown as RedisService;

      const storage = new RedisThrottlerStorage(brokenRedis);
      const record = await storage.increment("ip-1", 60_000, 10, 0, "default");

      expect(record.isBlocked).toBe(false);
      expect(record.totalHits).toBe(1);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("Redis unavailable"));
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("ADR-0011: throttles Redis outage warning logs to at most once every 10 seconds", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const nowSpy = vi.spyOn(Date, "now");
    try {
      const brokenRedis = {
        getClient() {
          return {
            eval: vi.fn().mockRejectedValue(new Error("ECONNREFUSED")),
          };
        },
      } as unknown as RedisService;

      const storage = new RedisThrottlerStorage(brokenRedis);

      nowSpy.mockReturnValue(1_000_000);
      await storage.increment("ip-1", 60_000, 10, 0, "default");

      nowSpy.mockReturnValue(1_001_000);
      await storage.increment("ip-2", 60_000, 10, 0, "default");

      nowSpy.mockReturnValue(1_009_999);
      await storage.increment("ip-3", 60_000, 10, 0, "default");

      expect(warnSpy).toHaveBeenCalledTimes(1);

      nowSpy.mockReturnValue(1_010_000);
      await storage.increment("ip-4", 60_000, 10, 0, "default");

      expect(warnSpy).toHaveBeenCalledTimes(2);
      expect(warnSpy).toHaveBeenLastCalledWith(expect.stringContaining("suppressed=2"));
    } finally {
      nowSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });
});
