import { MAX_DRIFT_MS, resolveEffectiveLiveBudgets } from "sync-core";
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

describe("SyncService.push integration (real Postgres)", () => {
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

  it("replays identical op_id idempotently without incrementing server_version", async () => {
    const { user } = await auth.register("idem@example.com", "StrongPassword123!");
    const devA = "01950000-0000-7000-8000-111111111111";
    const batch = {
      deviceId: devA,
      ops: [
        {
          opId: "01950000-0000-7000-8000-a00000000001",
          entity: "wallet" as const,
          payload: makeWalletPayload(),
        },
      ],
    };

    const first = await sync.push(user.id, batch);
    expect(first.results).toEqual([
      { opId: "01950000-0000-7000-8000-a00000000001", status: "applied", serverVersion: 1 },
    ]);

    const replay = await sync.push(user.id, batch);
    expect(replay.results).toEqual(first.results);

    const counter = await ctx.prisma.userSyncCounter.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(Number(counter.lastVersion)).toBe(1);
  });

  it("merges concurrent field edits on the same transaction using per-field LWW HLC", async () => {
    const { user } = await auth.register("lww@example.com", "StrongPassword123!");
    const devA = "01950000-0000-7000-8000-111111111111";
    const devB = "01950000-0000-7000-8000-222222222222";
    const wallet = makeWalletPayload();
    const cat = makeCategoryPayload();
    const txId = "01950000-0000-7000-8000-000000000020";

    const hlcBase = makeHlc(1000, 0, "dev-a");
    const hlcANoteWin = makeHlc(5000, 0, "dev-a");
    const hlcBAmountWin = makeHlc(6000, 0, "dev-b");

    await sync.push(user.id, {
      deviceId: devA,
      ops: [
        { opId: "01950000-0000-7000-8000-a00000000001", entity: "wallet", payload: wallet },
        { opId: "01950000-0000-7000-8000-a00000000002", entity: "category", payload: cat },
        {
          opId: "01950000-0000-7000-8000-a00000000003",
          entity: "transaction",
          payload: {
            id: txId,
            wallet_id: wallet.id,
            to_wallet_id: null,
            category_id: cat.id,
            type: "expense",
            amount_minor: 35_000,
            occurred_at: "2026-12-06T08:00:00.000Z",
            occurred_local_date: "2026-12-06",
            note: "Latte",
            deleted_at: null,
            created_at: "2026-12-06T08:00:00.000Z",
            updated_at: "2026-12-06T08:01:00.000Z",
            field_clock: {
              wallet_id: hlcBase,
              to_wallet_id: hlcBase,
              category_id: hlcBase,
              type: hlcBase,
              amount_minor: hlcBase,
              occurred_at: hlcBase,
              occurred_local_date: hlcBase,
              note: hlcANoteWin,
            },
          },
        },
      ],
    });

    const resB = await sync.push(user.id, {
      deviceId: devB,
      ops: [
        {
          opId: "01950000-0000-7000-8000-b00000000004",
          entity: "transaction",
          payload: {
            id: txId,
            wallet_id: wallet.id,
            to_wallet_id: null,
            category_id: cat.id,
            type: "expense",
            amount_minor: 49_000,
            occurred_at: "2026-12-06T08:00:00.000Z",
            occurred_local_date: "2026-12-06",
            note: "Ghi chú cũ",
            deleted_at: null,
            created_at: "2026-12-06T08:00:00.000Z",
            updated_at: "2026-12-06T08:02:00.000Z",
            field_clock: {
              wallet_id: hlcBase,
              to_wallet_id: hlcBase,
              category_id: hlcBase,
              type: hlcBase,
              amount_minor: hlcBAmountWin,
              occurred_at: hlcBase,
              occurred_local_date: hlcBase,
              note: makeHlc(500, 0, "dev-b"),
            },
          },
        },
      ],
    });

    expect(resB.results[0]).toMatchObject({ status: "applied", serverVersion: 4 });
    const savedTx = await ctx.prisma.transaction.findUniqueOrThrow({
      where: { userId_id: { userId: user.id, id: txId } },
    });
    expect(savedTx.note).toBe("Latte");
    expect(Number(savedTx.amountMinor)).toBe(49_000);
  });

  it("partially rejects CLOCK_TOO_FAR_AHEAD op while still applying valid sibling ops in batch", async () => {
    const { user } = await auth.register("partial@example.com", "StrongPassword123!");
    const devA = "01950000-0000-7000-8000-111111111111";
    const hlcFarFuture = `${String(Date.now() + MAX_DRIFT_MS + 3 * 86_400_000).padStart(15, "0")}-0000-dev-bad`;

    const res = await sync.push(user.id, {
      deviceId: devA,
      ops: [
        {
          opId: "01950000-0000-7000-8000-a00000000010",
          entity: "wallet",
          payload: makeWalletPayload({
            id: "01950000-0000-7000-8000-000000000099",
            name: "Future wallet",
            field_clock: { name: hlcFarFuture },
          }),
        },
        {
          opId: "01950000-0000-7000-8000-a00000000011",
          entity: "wallet",
          payload: makeWalletPayload({ name: "Ví hợp lệ" }),
        },
      ],
    });

    expect(res.results[0]?.status).toBe("rejected");
    if (res.results[0]?.status === "rejected") {
      expect(res.results[0].reason).toContain("CLOCK_TOO_FAR_AHEAD");
    }
    expect(res.results[1]).toEqual({
      opId: "01950000-0000-7000-8000-a00000000011",
      status: "applied",
      serverVersion: 1,
    });
  });

  it("accepts child category pushed before its parent category (ADR-0009)", async () => {
    const { user } = await auth.register("catorder@example.com", "StrongPassword123!");
    const devA = "01950000-0000-7000-8000-111111111111";
    const parentCatId = "01950000-0000-7000-8000-000000000010";
    const childCatId = "01950000-0000-7000-8000-000000000011";

    const first = await sync.push(user.id, {
      deviceId: devA,
      ops: [
        {
          opId: "01950000-0000-7000-8000-a00000000020",
          entity: "category",
          payload: makeCategoryPayload({ id: childCatId, parent_id: parentCatId, name: "Cà phê" }),
        },
      ],
    });
    expect(first.results[0]).toEqual({
      opId: "01950000-0000-7000-8000-a00000000020",
      status: "applied",
      serverVersion: 1,
    });

    const second = await sync.push(user.id, {
      deviceId: devA,
      ops: [
        {
          opId: "01950000-0000-7000-8000-a00000000021",
          entity: "category",
          payload: makeCategoryPayload({ id: parentCatId, parent_id: null, name: "Ăn uống" }),
        },
      ],
    });
    expect(second.results[0]).toEqual({
      opId: "01950000-0000-7000-8000-a00000000021",
      status: "applied",
      serverVersion: 2,
    });
  });

  it("forbids pushing a transaction referencing another user's wallet (tenant isolation)", async () => {
    const u1 = await auth.register("owner1@example.com", "StrongPassword123!");
    const u2 = await auth.register("attacker@example.com", "StrongPassword123!");
    const dev = "01950000-0000-7000-8000-111111111111";
    const u1Wallet = makeWalletPayload({ id: "01950000-0000-7000-8000-0000000000aa" });

    await sync.push(u1.user.id, {
      deviceId: dev,
      ops: [{ opId: "01950000-0000-7000-8000-a00000000030", entity: "wallet", payload: u1Wallet }],
    });

    const attack = await sync.push(u2.user.id, {
      deviceId: dev,
      ops: [
        {
          opId: "01950000-0000-7000-8000-a00000000031",
          entity: "transaction",
          payload: {
            id: "01950000-0000-7000-8000-0000000000bb",
            wallet_id: u1Wallet.id,
            to_wallet_id: null,
            category_id: null,
            type: "expense",
            amount_minor: 50_000,
            occurred_at: "2026-12-06T08:00:00.000Z",
            occurred_local_date: "2026-12-06",
            note: "Cross tenant",
            deleted_at: null,
            created_at: "2026-12-06T08:00:00.000Z",
            updated_at: "2026-12-06T08:00:00.000Z",
            field_clock: { amount_minor: makeHlc(100, 0, "dev-x") },
          },
        },
      ],
    });

    expect(attack.results[0]?.status).toBe("rejected");
    if (attack.results[0]?.status === "rejected") {
      expect(attack.results[0].reason).toContain("FORBIDDEN_REFERENCE:transaction.wallet_id");
    }
  });

  it("allows multiple users to push identical deterministic v5 seed IDs (ADR-0010)", async () => {
    const u1 = await auth.register("seed1@example.com", "StrongPassword123!");
    const u2 = await auth.register("seed2@example.com", "StrongPassword123!");
    const seedWalletId = "8438f73f-13bc-50f9-9d5f-7dc782c6f455";

    const pushSeed = (userId: string) =>
      sync.push(userId, {
        deviceId: "01950000-0000-7000-8000-333333333333",
        ops: [
          {
            opId: "01950000-0000-7000-8000-c00000000001",
            entity: "wallet",
            payload: makeWalletPayload({ id: seedWalletId }),
          },
        ],
      });

    const r1 = await pushSeed(u1.user.id);
    const r2 = await pushSeed(u2.user.id);
    expect(r1.results[0]).toEqual({
      opId: "01950000-0000-7000-8000-c00000000001",
      status: "applied",
      serverVersion: 1,
    });
    expect(r2.results[0]).toEqual({
      opId: "01950000-0000-7000-8000-c00000000001",
      status: "applied",
      serverVersion: 1,
    });
  });

  it("preserves concurrent live budgets without synthetic server overwrites and deduplicates at read time via min(id) (ADR-0013)", async () => {
    const { user } = await auth.register("budgetconflict@example.com", "StrongPassword123!");
    const catId = "01950000-0000-7000-8000-000000000010";

    await sync.push(user.id, {
      deviceId: "01950000-0000-7000-8000-333333333333",
      ops: [
        {
          opId: "01950000-0000-7000-8000-c00000000002",
          entity: "category",
          payload: makeCategoryPayload({ id: catId }),
        },
        {
          opId: "01950000-0000-7000-8000-c00000000003",
          entity: "budget",
          payload: {
            id: "01950000-0000-7000-8000-0000000000b2",
            category_id: catId,
            period: "2026-12",
            limit_minor: 3_000_000,
            deleted_at: null,
            created_at: "2026-12-06T00:00:00.000Z",
            updated_at: "2026-12-06T00:00:00.000Z",
            field_clock: { limit_minor: makeHlc(100, 0, "a") },
          },
        },
        {
          opId: "01950000-0000-7000-8000-c00000000004",
          entity: "budget",
          payload: {
            id: "01950000-0000-7000-8000-0000000000b1",
            category_id: catId,
            period: "2026-12",
            limit_minor: 4_000_000,
            deleted_at: null,
            created_at: "2026-12-06T00:01:00.000Z",
            updated_at: "2026-12-06T00:01:00.000Z",
            field_clock: { limit_minor: makeHlc(200, 0, "b") },
          },
        },
      ],
    });

    const b1 = await ctx.prisma.budget.findUniqueOrThrow({
      where: { userId_id: { userId: user.id, id: "01950000-0000-7000-8000-0000000000b1" } },
    });
    const b2 = await ctx.prisma.budget.findUniqueOrThrow({
      where: { userId_id: { userId: user.id, id: "01950000-0000-7000-8000-0000000000b2" } },
    });
    // Server giữ nguyên dữ liệu gốc (không bịa tombstone hay updated_at mới)
    expect(b1.deletedAt).toBeNull();
    expect(b2.deletedAt).toBeNull();
    expect(b2.updatedAt.toISOString()).toBe("2026-12-06T00:00:00.000Z");

    const effective = resolveEffectiveLiveBudgets([
      { id: b2.id, category_id: b2.categoryId, period: b2.period, deleted_at: null },
      { id: b1.id, category_id: b1.categoryId, period: b1.period, deleted_at: null },
    ]);
    expect(effective.map((b) => b.id)).toEqual(["01950000-0000-7000-8000-0000000000b1"]);
  });
});
