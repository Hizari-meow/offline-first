import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { AppModule } from "../../src/app.module";
import { configureNestApp } from "../../src/bootstrap";
import { getEnv } from "../../src/config/env";
import { PrismaService } from "../../src/prisma/prisma.service";
import { RedisThrottlerStorage } from "../../src/redis/redis-throttler.storage";
import { RedisService } from "../../src/redis/redis.service";

export interface TestContext {
  app: INestApplication;
  prisma: PrismaService;
  redis: RedisService;
  storage: RedisThrottlerStorage;
}

export interface CreateTestContextOptions {
  trustProxyHops?: number;
  disableRedis?: boolean;
}

export function ensureTestEnv(): void {
  process.env.DATABASE_URL ??= "postgresql://expense:dev_password_change_me@localhost:5432/expense";
  process.env.DIRECT_DATABASE_URL ??= process.env.DATABASE_URL;
  process.env.REDIS_URL ??= "redis://localhost:16379";
  process.env.JWT_ACCESS_SECRET ??= "test_jwt_access_secret_min_32_characters_long";
  process.env.TRUST_PROXY_HOPS ??= "0";
}

export async function createTestContext(options?: CreateTestContextOptions): Promise<TestContext> {
  ensureTestEnv();
  const prevRedisUrl = process.env.REDIS_URL;
  const prevTrustProxyHops = process.env.TRUST_PROXY_HOPS;

  if (options?.disableRedis) {
    process.env.REDIS_URL = "";
  }
  if (options?.trustProxyHops !== undefined) {
    process.env.TRUST_PROXY_HOPS = String(options.trustProxyHops);
  }

  try {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    const env = getEnv();
    const app = moduleRef.createNestApplication();
    configureNestApp(app, env);
    await app.init();

    const prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    const storage = app.get(RedisThrottlerStorage);
    await resetTestState(prisma, redis, storage);

    return { app, prisma, redis, storage };
  } finally {
    if (prevRedisUrl === undefined) {
      delete process.env.REDIS_URL;
    } else {
      process.env.REDIS_URL = prevRedisUrl;
    }
    if (prevTrustProxyHops === undefined) {
      delete process.env.TRUST_PROXY_HOPS;
    } else {
      process.env.TRUST_PROXY_HOPS = prevTrustProxyHops;
    }
  }
}

export async function resetTestState(
  prisma: PrismaService,
  redis: RedisService,
  storage?: RedisThrottlerStorage,
): Promise<void> {
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE users RESTART IDENTITY CASCADE`);
  if (redis.isEnabled()) {
    await redis.getClient().flushdb();
  }
  storage?.resetMemoryFallback();
}

export async function closeTestContext(ctx: TestContext | undefined): Promise<void> {
  if (!ctx) return;
  await ctx.app.close();
}

export function makeHlc(wallOffsetMs = 0, counter = 0, nodeId = "dev-test"): string {
  const wall = 1_765_000_000_000 + wallOffsetMs;
  return `${String(wall).padStart(15, "0")}-${counter.toString(16).padStart(4, "0")}-${nodeId}`;
}

export function makeWalletPayload(overrides: Record<string, unknown> = {}) {
  const hlc = makeHlc(0, 0, "dev-a");
  return {
    id: "01950000-0000-7000-8000-000000000001",
    name: "Tiền mặt",
    currency: "VND",
    opening_balance_minor: 500_000,
    archived: false,
    deleted_at: null,
    created_at: "2026-12-06T00:00:00.000Z",
    updated_at: "2026-12-06T00:00:00.000Z",
    field_clock: {
      name: hlc,
      currency: hlc,
      opening_balance_minor: hlc,
      archived: hlc,
    },
    ...overrides,
  };
}

export function makeCategoryPayload(overrides: Record<string, unknown> = {}) {
  const hlc = makeHlc(0, 1, "dev-a");
  return {
    id: "01950000-0000-7000-8000-000000000010",
    parent_id: null,
    name: "Ăn uống",
    type: "expense",
    icon: "restaurant",
    color: "#E11D48",
    deleted_at: null,
    created_at: "2026-12-06T00:00:00.000Z",
    updated_at: "2026-12-06T00:00:00.000Z",
    field_clock: {
      parent_id: hlc,
      name: hlc,
      type: hlc,
      icon: hlc,
      color: hlc,
    },
    ...overrides,
  };
}
