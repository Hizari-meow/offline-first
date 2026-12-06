import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { AppModule } from "../../src/app.module";
import { PrismaService } from "../../src/prisma/prisma.service";
import { RedisService } from "../../src/redis/redis.service";

export interface TestContext {
  app: INestApplication;
  prisma: PrismaService;
  redis: RedisService;
}

export function ensureTestEnv(): void {
  process.env.DATABASE_URL ??= "postgresql://expense:dev_password_change_me@localhost:5432/expense";
  process.env.REDIS_URL ??= "redis://localhost:16379";
  process.env.JWT_ACCESS_SECRET ??= "test_jwt_access_secret_min_32_characters_long";
  process.env.TRUST_PROXY ??= "false";
}

export async function createTestContext(): Promise<TestContext> {
  ensureTestEnv();
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleRef.createNestApplication();
  await app.init();

  const prisma = app.get(PrismaService);
  const redis = app.get(RedisService);
  await resetTestState(prisma, redis);

  return { app, prisma, redis };
}

export async function resetTestState(prisma: PrismaService, redis: RedisService): Promise<void> {
  await prisma.$executeRawUnsafe(`TRUNCATE TABLE users RESTART IDENTITY CASCADE`);
  await redis.getClient().flushdb();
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
