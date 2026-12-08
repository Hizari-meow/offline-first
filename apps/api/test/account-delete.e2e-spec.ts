import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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

describe("Account deletion (DELETE /me) E2E", () => {
  let ctx: TestContext;
  let sync: SyncService;

  beforeAll(async () => {
    ctx = await createTestContext();
    sync = ctx.app.get(SyncService);
  });

  beforeEach(async () => {
    await resetTestState(ctx.prisma, ctx.redis);
  });

  afterAll(async () => {
    await closeTestContext(ctx);
  });

  it("rejects DELETE /me when password is missing or wrong and leaves all 10 tables untouched", async () => {
    const server = ctx.app.getHttpServer();
    const reg = await request(server)
      .post("/auth/register")
      .send({ email: "keepme@example.com", password: "StrongPassword123!" })
      .expect(201);
    const token: string = reg.body.accessToken;
    const userId: string = reg.body.user.id;
    const deviceId = "01950000-0000-7000-8000-000000000099";

    await request(server)
      .post("/devices")
      .set("Authorization", `Bearer ${token}`)
      .send({ deviceId, platform: "android", pushToken: "push-keep" })
      .expect(200);

    await sync.push(userId, {
      deviceId,
      ops: [
        {
          opId: "01950000-0000-7000-8000-a00000000091",
          entity: "wallet",
          payload: makeWalletPayload({
            id: "01950000-0000-7000-8000-000000000199",
            name: "Ví giữ lại",
          }),
        },
      ],
    });

    await request(server)
      .delete("/me")
      .set("Authorization", `Bearer ${token}`)
      .send({})
      .expect(400);
    await request(server)
      .delete("/me")
      .set("Authorization", `Bearer ${token}`)
      .send({ password: "WrongPassword999!" })
      .expect(403);

    expect(await ctx.prisma.user.count({ where: { id: userId } })).toBe(1);
    expect(await ctx.prisma.wallet.count({ where: { userId } })).toBe(1);
    expect(await ctx.prisma.processedOp.count({ where: { userId } })).toBe(1);
    expect(await ctx.prisma.device.count({ where: { userId } })).toBe(1);
    expect(await ctx.prisma.refreshToken.count({ where: { userId } })).toBe(1);
    expect(await ctx.prisma.userSyncCounter.count({ where: { userId } })).toBe(1);
    await request(server).get("/me").set("Authorization", `Bearer ${token}`).expect(200);
  });

  it("deletes all data of User A across all 10 tables, revokes tokens, and leaves User B untouched", async () => {
    const server = ctx.app.getHttpServer();

    const regA = await request(server)
      .post("/auth/register")
      .send({ email: "usera@example.com", password: "StrongPassword123!" })
      .expect(201);
    const regB = await request(server)
      .post("/auth/register")
      .send({ email: "userb@example.com", password: "StrongPassword123!" })
      .expect(201);

    // Xoay refresh token của A để tạo chuỗi self-FK replaced_by trong refresh_tokens
    const rotA = await request(server)
      .post("/auth/refresh")
      .send({ refreshToken: regA.body.refreshToken })
      .expect(200);
    const tokenA: string = rotA.body.accessToken;
    const rtA2: string = rotA.body.refreshToken;
    const userAId: string = regA.body.user.id;
    const userBId: string = regB.body.user.id;

    // Tạo dữ liệu trên cả devices, wallets, categories, budgets, transactions, processed_ops, user_sync_counters cho cả A và B
    for (const [label, userId, token] of [
      ["a", userAId, tokenA],
      ["b", userBId, String(regB.body.accessToken)],
    ] as const) {
      const deviceId = `01950000-0000-7000-8000-00000000000${label}`;
      await request(server)
        .post("/devices")
        .set("Authorization", `Bearer ${token}`)
        .send({ deviceId, platform: "android", pushToken: `push-${label}` })
        .expect(200);

      const walletId = `01950000-0000-7000-8000-00000000010${label}`;
      const catId = `01950000-0000-7000-8000-00000000020${label}`;
      const budgetId = `01950000-0000-7000-8000-00000000030${label}`;
      const txId = `01950000-0000-7000-8000-00000000040${label}`;

      await sync.push(userId, {
        deviceId,
        ops: [
          {
            opId: `01950000-0000-7000-8000-a0000000001${label}`,
            entity: "wallet",
            payload: makeWalletPayload({ id: walletId, name: `Ví ${label}` }),
          },
          {
            opId: `01950000-0000-7000-8000-a0000000002${label}`,
            entity: "category",
            payload: makeCategoryPayload({ id: catId, name: `Mục ${label}` }),
          },
          {
            opId: `01950000-0000-7000-8000-a0000000003${label}`,
            entity: "budget",
            payload: {
              id: budgetId,
              category_id: catId,
              period: "2026-12",
              limit_minor: 1_000_000,
              deleted_at: null,
              created_at: "2026-12-06T00:00:00.000Z",
              updated_at: "2026-12-06T00:00:00.000Z",
              field_clock: { limit_minor: makeHlc(10, 0, "d") },
            },
          },
          {
            opId: `01950000-0000-7000-8000-a0000000004${label}`,
            entity: "transaction",
            payload: {
              id: txId,
              wallet_id: walletId,
              to_wallet_id: null,
              category_id: catId,
              type: "expense",
              amount_minor: 50_000,
              occurred_at: "2026-12-06T03:00:00.000Z",
              occurred_local_date: "2026-12-06",
              note: `Tx ${label}`,
              deleted_at: null,
              created_at: "2026-12-06T00:00:00.000Z",
              updated_at: "2026-12-06T00:00:00.000Z",
              field_clock: { amount_minor: makeHlc(20, 0, "d") },
            },
          },
        ],
      });
    }

    // User A gửi thiếu mật khẩu (400) hoặc sai mật khẩu (403) -> KHÔNG xóa bất kỳ bảng nào
    await request(server)
      .delete("/me")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({})
      .expect(400);

    await request(server)
      .delete("/me")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ password: "WrongPassword999!" })
      .expect(403);

    expect(await ctx.prisma.user.count({ where: { id: userAId } })).toBe(1);
    expect(await ctx.prisma.wallet.count({ where: { userId: userAId } })).toBe(1);
    expect(await ctx.prisma.category.count({ where: { userId: userAId } })).toBe(1);
    expect(await ctx.prisma.budget.count({ where: { userId: userAId } })).toBe(1);
    expect(await ctx.prisma.transaction.count({ where: { userId: userAId } })).toBe(1);
    expect(await ctx.prisma.processedOp.count({ where: { userId: userAId } })).toBe(4);
    expect(await ctx.prisma.device.count({ where: { userId: userAId } })).toBe(1);
    expect(
      await ctx.prisma.refreshToken.count({ where: { userId: userAId } }),
    ).toBeGreaterThanOrEqual(1);
    expect(await ctx.prisma.userSyncCounter.count({ where: { userId: userAId } })).toBe(1);
    await request(server).get("/me").set("Authorization", `Bearer ${tokenA}`).expect(200);

    // User A xác nhận đúng mật khẩu khi gọi DELETE /me
    const delRes = await request(server)
      .delete("/me")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({ password: "StrongPassword123!" })
      .expect(200);
    expect(delRes.body).toEqual({ deleted: true });

    // Token cũ (cả access token còn hạn lẫn refresh token) của A đều bị từ chối ngay lập tức
    await request(server).get("/me").set("Authorization", `Bearer ${tokenA}`).expect(401);
    await request(server).get("/sync/pull").set("Authorization", `Bearer ${tokenA}`).expect(401);
    await request(server).post("/auth/refresh").send({ refreshToken: rtA2 }).expect(401);
    await request(server)
      .post("/auth/login")
      .send({ email: "usera@example.com", password: "StrongPassword123!" })
      .expect(401);

    // Kiểm tra MỌI bảng cho User A đều = 0 dòng
    expect(await ctx.prisma.user.count({ where: { id: userAId } })).toBe(0);
    expect(await ctx.prisma.wallet.count({ where: { userId: userAId } })).toBe(0);
    expect(await ctx.prisma.category.count({ where: { userId: userAId } })).toBe(0);
    expect(await ctx.prisma.budget.count({ where: { userId: userAId } })).toBe(0);
    expect(await ctx.prisma.transaction.count({ where: { userId: userAId } })).toBe(0);
    expect(await ctx.prisma.processedOp.count({ where: { userId: userAId } })).toBe(0);
    expect(await ctx.prisma.device.count({ where: { userId: userAId } })).toBe(0);
    expect(await ctx.prisma.refreshToken.count({ where: { userId: userAId } })).toBe(0);
    expect(await ctx.prisma.userSyncCounter.count({ where: { userId: userAId } })).toBe(0);

    // Kiểm tra toàn bộ dữ liệu của User B ở MỌI bảng còn nguyên vẹn 100%
    expect(await ctx.prisma.user.count({ where: { id: userBId } })).toBe(1);
    expect(await ctx.prisma.wallet.count({ where: { userId: userBId } })).toBe(1);
    expect(await ctx.prisma.category.count({ where: { userId: userBId } })).toBe(1);
    expect(await ctx.prisma.budget.count({ where: { userId: userBId } })).toBe(1);
    expect(await ctx.prisma.transaction.count({ where: { userId: userBId } })).toBe(1);
    expect(await ctx.prisma.processedOp.count({ where: { userId: userBId } })).toBe(4);
    expect(await ctx.prisma.device.count({ where: { userId: userBId } })).toBe(1);
    expect(await ctx.prisma.refreshToken.count({ where: { userId: userBId } })).toBe(1);
    expect(await ctx.prisma.userSyncCounter.count({ where: { userId: userBId } })).toBe(1);

    await request(server)
      .get("/me")
      .set("Authorization", `Bearer ${regB.body.accessToken}`)
      .expect(200);
  });
});
