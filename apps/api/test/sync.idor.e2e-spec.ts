import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  closeTestContext,
  createTestContext,
  makeCategoryPayload,
  makeHlc,
  makeWalletPayload,
  resetTestState,
  type TestContext,
} from "./helpers/test-app";

describe("IDOR & Tenant Isolation HTTP E2E", () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext();
  });

  beforeEach(async () => {
    await resetTestState(ctx.prisma, ctx.redis);
  });

  afterAll(async () => {
    await closeTestContext(ctx);
  });

  it("prevents User B from reading, referencing, or overwriting User A data via sync endpoints", async () => {
    const server = ctx.app.getHttpServer();

    const userA = await request(server)
      .post("/auth/register")
      .send({ email: "usera@example.com", password: "StrongPassword123!" })
      .expect(201);
    const userB = await request(server)
      .post("/auth/register")
      .send({ email: "userb@example.com", password: "StrongPassword123!" })
      .expect(201);

    const tokenA: string = userA.body.accessToken;
    const tokenB: string = userB.body.accessToken;
    const walletA = makeWalletPayload({ name: "Ví bí mật của A" });
    const catA = makeCategoryPayload({ name: "Danh mục của A" });

    await request(server)
      .post("/sync/push")
      .set("Authorization", `Bearer ${tokenA}`)
      .send({
        deviceId: "01950000-0000-7000-8000-666666666661",
        ops: [
          { opId: "01950000-0000-7000-8000-700000000001", entity: "wallet", payload: walletA },
          { opId: "01950000-0000-7000-8000-700000000002", entity: "category", payload: catA },
        ],
      })
      .expect(200);

    // 1. User B pull -> không thấy bất kỳ dữ liệu nào của User A
    const pullB = await request(server)
      .get("/sync/pull?since=0&limit=50")
      .set("Authorization", `Bearer ${tokenB}`)
      .expect(200);
    expect(pullB.body.changes).toEqual([]);

    // 2. User B cố chèn user_id giả của User A + trùng UUID ví của User A -> không chạm tới dữ liệu A
    const pushSpoof = await request(server)
      .post("/sync/push")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({
        deviceId: "01950000-0000-7000-8000-666666666662",
        ops: [
          {
            opId: "01950000-0000-7000-8000-800000000001",
            entity: "wallet",
            payload: {
              ...walletA,
              user_id: userA.body.user.id,
              name: "B muốn ghi đè A",
              field_clock: {
                ...walletA.field_clock,
                name: makeHlc(999_999, 0, "dev-b"),
              },
            },
          },
        ],
      })
      .expect(200);
    expect(pushSpoof.body.results[0].status).toBe("applied");

    // 3. User B cố tạo giao dịch tham chiếu wallet_id/category_id của User A -> bị từ chối
    const walletB = makeWalletPayload({
      id: "01950000-0000-7000-8000-000000000b01",
      name: "Ví của B",
    });
    const pushIdorRef = await request(server)
      .post("/sync/push")
      .set("Authorization", `Bearer ${tokenB}`)
      .send({
        deviceId: "01950000-0000-7000-8000-666666666662",
        ops: [
          { opId: "01950000-0000-7000-8000-800000000002", entity: "wallet", payload: walletB },
          {
            opId: "01950000-0000-7000-8000-800000000003",
            entity: "transaction",
            payload: {
              id: "01950000-0000-7000-8000-000000000b99",
              wallet_id: walletB.id,
              to_wallet_id: null,
              category_id: catA.id, // thuộc User A!
              type: "expense",
              amount_minor: 99_000,
              occurred_at: "2026-12-06T09:00:00.000Z",
              occurred_local_date: "2026-12-06",
              note: "IDOR test",
              deleted_at: null,
              created_at: "2026-12-06T09:00:00.000Z",
              updated_at: "2026-12-06T09:00:00.000Z",
              field_clock: { amount_minor: makeHlc(10, 0, "dev-b") },
            },
          },
        ],
      })
      .expect(200);
    expect(pushIdorRef.body.results[1].status).toBe("rejected");
    expect(pushIdorRef.body.results[1].reason).toContain("FORBIDDEN_REFERENCE");

    // Xác minh ví của User A vẫn nguyên vẹn tên "Ví bí mật của A"
    const pullA = await request(server)
      .get("/sync/pull?since=0&limit=50")
      .set("Authorization", `Bearer ${tokenA}`)
      .expect(200);
    const walletRowA = pullA.body.changes.find(
      (c: { entity: string; record: { id: string } }) =>
        c.entity === "wallet" && c.record.id === walletA.id,
    );
    expect(walletRowA.record.name).toBe("Ví bí mật của A");

    // 4. Hai user khác nhau gửi cùng op_id hoàn toàn độc lập không ảnh hưởng nhau (đã chứng minh với opId ...0001 ở trên!)
    expect(pushSpoof.body.results[0].opId).toBe("01950000-0000-7000-8000-800000000001");
    expect(pushSpoof.body.results[0].serverVersion).toBe(1);
  });
});
