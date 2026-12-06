import { MAX_DRIFT_MS, type PushRequest } from "sync-core";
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

  it("handles LWW field merge, idempotent op_id replay, clock drift rejection, and out-of-order parent category (ADR-0009)", async () => {
    const { user } = await auth.register("push1@example.com", "StrongPassword123!");
    const devA = "01950000-0000-7000-8000-111111111111";
    const devB = "01950000-0000-7000-8000-222222222222";

    const wallet = makeWalletPayload();
    const childCatId = "01950000-0000-7000-8000-000000000011";
    const parentCatId = "01950000-0000-7000-8000-000000000010";
    const txId = "01950000-0000-7000-8000-000000000020";

    // Lô 1: đẩy ví + danh mục CON trước khi danh mục CHA tồn tại (ADR-0009)
    const batch1: PushRequest = {
      deviceId: devA,
      ops: [
        {
          opId: "01950000-0000-7000-8000-a00000000001",
          entity: "wallet",
          payload: wallet,
        },
        {
          opId: "01950000-0000-7000-8000-a00000000002",
          entity: "category",
          payload: makeCategoryPayload({
            id: childCatId,
            parent_id: parentCatId,
            name: "Cà phê",
          }),
        },
      ],
    };

    const res1 = await sync.push(user.id, batch1);
    expect(res1.results).toEqual([
      { opId: "01950000-0000-7000-8000-a00000000001", status: "applied", serverVersion: 1 },
      { opId: "01950000-0000-7000-8000-a00000000002", status: "applied", serverVersion: 2 },
    ]);

    // Idempotency replay: cùng opId trả kết quả cũ và KHÔNG tăng counter
    const replay1 = await sync.push(user.id, batch1);
    expect(replay1.results).toEqual(res1.results);
    const counterAfterReplay = await ctx.prisma.userSyncCounter.findUniqueOrThrow({
      where: { userId: user.id },
    });
    expect(Number(counterAfterReplay.lastVersion)).toBe(2);

    // Lô 2: danh mục CHA đến sau + giao dịch từ thiết bị A + thiết bị B sửa khác trường + 1 op lệch +3 ngày
    const hlcA = makeHlc(1000, 0, "dev-a");
    const hlcANoteWin = makeHlc(5000, 0, "dev-a");
    const hlcBAmountWin = makeHlc(6000, 0, "dev-b");
    const hlcFarFuture = `${String(Date.now() + MAX_DRIFT_MS + 3 * 86_400_000).padStart(15, "0")}-0000-dev-bad`;

    await sync.push(user.id, {
      deviceId: devA,
      ops: [
        {
          opId: "01950000-0000-7000-8000-a00000000003",
          entity: "category",
          payload: makeCategoryPayload({ id: parentCatId, parent_id: null, name: "Ăn uống" }),
        },
        {
          opId: "01950000-0000-7000-8000-a00000000004",
          entity: "transaction",
          payload: {
            id: txId,
            wallet_id: wallet.id,
            to_wallet_id: null,
            category_id: childCatId,
            type: "expense",
            amount_minor: 35_000,
            occurred_at: "2026-12-06T08:00:00.000Z",
            occurred_local_date: "2026-12-06",
            note: "Latte",
            deleted_at: null,
            created_at: "2026-12-06T08:00:00.000Z",
            updated_at: "2026-12-06T08:01:00.000Z",
            field_clock: {
              wallet_id: hlcA,
              to_wallet_id: hlcA,
              category_id: hlcA,
              type: hlcA,
              amount_minor: hlcA,
              occurred_at: hlcA,
              occurred_local_date: hlcA,
              note: hlcANoteWin,
            },
          },
        },
      ],
    });

    const batch3 = await sync.push(user.id, {
      deviceId: devB,
      ops: [
        {
          opId: "01950000-0000-7000-8000-b00000000005",
          entity: "transaction",
          payload: {
            id: txId,
            wallet_id: wallet.id,
            to_wallet_id: null,
            category_id: childCatId,
            type: "expense",
            amount_minor: 49_000,
            occurred_at: "2026-12-06T08:00:00.000Z",
            occurred_local_date: "2026-12-06",
            note: "Ghi chú cũ",
            deleted_at: null,
            created_at: "2026-12-06T08:00:00.000Z",
            updated_at: "2026-12-06T08:02:00.000Z",
            field_clock: {
              wallet_id: hlcA,
              to_wallet_id: hlcA,
              category_id: hlcA,
              type: hlcA,
              amount_minor: hlcBAmountWin,
              occurred_at: hlcA,
              occurred_local_date: hlcA,
              note: makeHlc(500, 0, "dev-b"),
            },
          },
        },
        {
          opId: "01950000-0000-7000-8000-b00000000006",
          entity: "wallet",
          payload: makeWalletPayload({
            id: "01950000-0000-7000-8000-000000000099",
            name: "Future wallet",
            field_clock: { name: hlcFarFuture },
          }),
        },
      ],
    });

    expect(batch3.results[0]).toMatchObject({ status: "applied", serverVersion: 5 });
    expect(batch3.results[1]?.status).toBe("rejected");
    if (batch3.results[1]?.status === "rejected") {
      expect(batch3.results[1].reason).toContain("CLOCK_TOO_FAR_AHEAD");
    }

    const savedTx = await ctx.prisma.transaction.findUniqueOrThrow({
      where: { userId_id: { userId: user.id, id: txId } },
    });
    expect(savedTx.note).toBe("Latte");
    expect(Number(savedTx.amountMinor)).toBe(49_000);
  });

  it("allows multiple users to push identical deterministic v5 seed IDs (ADR-0010) and resolves concurrent live budgets deterministically", async () => {
    const u1 = await auth.register("seed1@example.com", "StrongPassword123!");
    const u2 = await auth.register("seed2@example.com", "StrongPassword123!");
    const seedWalletId = "8438f73f-13bc-50f9-9d5f-7dc782c6f455";
    const catId = "01950000-0000-7000-8000-000000000010";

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

    // Two live budgets for same (category_id, period): smaller id wins
    await sync.push(u1.user.id, {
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
      where: { userId_id: { userId: u1.user.id, id: "01950000-0000-7000-8000-0000000000b1" } },
    });
    const b2 = await ctx.prisma.budget.findUniqueOrThrow({
      where: { userId_id: { userId: u1.user.id, id: "01950000-0000-7000-8000-0000000000b2" } },
    });
    expect(b1.deletedAt).toBeNull();
    expect(b2.deletedAt).not.toBeNull();
  });
});
