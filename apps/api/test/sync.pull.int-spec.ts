import { recordSchemas } from "sync-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AuthService } from "../src/auth/auth.service";
import { SyncService } from "../src/sync/sync.service";
import {
  closeTestContext,
  createTestContext,
  makeCategoryPayload,
  makeHlc,
  makeWalletPayload,
  resetTestState,
  type TestContext,
} from "./helpers/test-app";

describe("SyncService.pull integration (pagination, schema parity, no user_id leak)", () => {
  let ctx: TestContext;
  let auth: AuthService;
  let sync: SyncService;

  beforeAll(async () => {
    ctx = await createTestContext();
    auth = ctx.app.get(AuthService);
    sync = ctx.app.get(SyncService);
  });

  beforeEach(async () => {
    await resetTestState(ctx.prisma, ctx.redis);
  });

  afterAll(async () => {
    await closeTestContext(ctx);
  });

  it("paginates strictly by per-user server_version, strips user_id, and matches sync-core Zod schemas", async () => {
    const { user } = await auth.register("pull@example.com", "StrongPassword123!");
    const wallet = makeWalletPayload();
    const cat = makeCategoryPayload();
    const hlc = makeHlc(100, 0, "dev-a");

    await sync.push(user.id, {
      deviceId: "01950000-0000-7000-8000-444444444444",
      ops: [
        { opId: "01950000-0000-7000-8000-d00000000001", entity: "wallet", payload: wallet },
        { opId: "01950000-0000-7000-8000-d00000000002", entity: "category", payload: cat },
        {
          opId: "01950000-0000-7000-8000-d00000000003",
          entity: "budget",
          payload: {
            id: "01950000-0000-7000-8000-000000000030",
            category_id: cat.id,
            period: "2026-12",
            limit_minor: 1_500_000,
            deleted_at: null,
            created_at: "2026-12-06T00:00:00.000Z",
            updated_at: "2026-12-06T00:00:00.000Z",
            field_clock: { limit_minor: hlc },
          },
        },
        {
          opId: "01950000-0000-7000-8000-d00000000004",
          entity: "transaction",
          payload: {
            id: "01950000-0000-7000-8000-000000000040",
            wallet_id: wallet.id,
            to_wallet_id: null,
            category_id: cat.id,
            type: "expense",
            amount_minor: 45_000,
            occurred_at: "2026-12-06T23:30:00.000Z",
            occurred_local_date: "2026-12-07",
            note: "Ăn đêm",
            deleted_at: null,
            created_at: "2026-12-06T23:30:00.000Z",
            updated_at: "2026-12-06T23:30:00.000Z",
            field_clock: { amount_minor: hlc, note: hlc },
          },
        },
        {
          opId: "01950000-0000-7000-8000-d00000000005",
          entity: "transaction",
          payload: {
            id: "01950000-0000-7000-8000-000000000041",
            wallet_id: wallet.id,
            to_wallet_id: null,
            category_id: cat.id,
            type: "expense",
            amount_minor: 15_000,
            occurred_at: "2026-12-06T12:00:00.000Z",
            occurred_local_date: "2026-12-06",
            note: "Tombstone tx",
            deleted_at: "2026-12-06T12:05:00.000Z",
            created_at: "2026-12-06T12:00:00.000Z",
            updated_at: "2026-12-06T12:05:00.000Z",
            field_clock: { amount_minor: hlc, note: hlc },
          },
        },
      ],
    });

    const page1 = await sync.pull(user.id, 0, 2);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBe(2);
    expect(page1.changes.map((c) => c.record.server_version)).toEqual([1, 2]);

    const page2 = await sync.pull(user.id, page1.nextCursor, 2);
    expect(page2.hasMore).toBe(true);
    expect(page2.nextCursor).toBe(4);
    expect(page2.changes.map((c) => c.record.server_version)).toEqual([3, 4]);

    const page3 = await sync.pull(user.id, page2.nextCursor, 2);
    expect(page3.hasMore).toBe(false);
    expect(page3.nextCursor).toBe(5);
    expect(page3.changes.map((c) => c.record.server_version)).toEqual([5]);
    expect(page3.changes[0]?.record.deleted_at).toBe("2026-12-06T12:05:00.000Z");

    for (const ch of [...page1.changes, ...page2.changes, ...page3.changes]) {
      expect(ch.record).not.toHaveProperty("user_id");
      expect(() => recordSchemas[ch.entity].parse(ch.record)).not.toThrow();
    }
  });
});
