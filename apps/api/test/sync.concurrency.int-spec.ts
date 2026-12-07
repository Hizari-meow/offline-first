import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthService } from "../src/auth/auth.service";
import { EntityRepo } from "../src/sync/entity.repo";
import { SyncService } from "../src/sync/sync.service";
import {
  closeTestContext,
  createTestContext,
  makeWalletPayload,
  resetTestState,
  type TestContext,
} from "./helpers/test-app";

describe("SyncService concurrency integration (per-user locked counter)", () => {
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

  it("serializes parallel pushes of the same user without version gaps or duplicates", async () => {
    const { user } = await auth.register("concurrent@example.com", "StrongPassword123!");
    const deviceId = "01950000-0000-7000-8000-555555555555";

    const pushPromises = Array.from({ length: 6 }, (_, i) => {
      const idx = String(i + 1).padStart(2, "0");
      return sync.push(user.id, {
        deviceId,
        ops: [
          {
            opId: `01950000-0000-7000-8000-e000000000${idx}`,
            entity: "wallet",
            payload: makeWalletPayload({
              id: `01950000-0000-7000-8000-f000000000${idx}`,
              name: `Ví ${i + 1}`,
            }),
          },
        ],
      });
    });

    const responses = await Promise.all(pushPromises);
    const versions = responses.map((r) => {
      const item = r.results[0];
      expect(item?.status).toBe("applied");
      return item?.status === "applied" ? item.serverVersion : -1;
    });

    expect(versions.slice().sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);

    const pulled = await sync.pull(user.id, 0, 50);
    expect(pulled.changes.map((c) => c.record.server_version)).toEqual([1, 2, 3, 4, 5, 6]);

    // Pull từ mọi cursor trung gian đều trả đủ phần đuôi không hở
    for (let cursor = 0; cursor <= 6; cursor += 1) {
      const tail = await sync.pull(user.id, cursor, 50);
      expect(tail.changes.map((c) => c.record.server_version)).toEqual(
        [1, 2, 3, 4, 5, 6].filter((v) => v > cursor),
      );
    }
  });

  it("keeps versions serialized even when transaction overlap is forced via pg_sleep", async () => {
    const { user } = await auth.register("overlap@example.com", "StrongPassword123!");
    const repo = ctx.app.get(EntityRepo);
    const original = repo.assertReferencesBelongToUser.bind(repo);

    // Chèn trễ bên trong transaction (ngay sau điểm đọc last_version):
    // Nếu bỏ `SELECT ... FOR UPDATE`, hai request cùng đọc version=0 và đụng unique / trùng version.
    const spy = vi
      .spyOn(repo, "assertReferencesBelongToUser")
      .mockImplementation(async (tx, uId, entity, rec) => {
        await original(tx, uId, entity, rec);
        await tx.$executeRawUnsafe("SELECT pg_sleep(0.15)");
      });

    try {
      const [r1, r2] = await Promise.all([
        sync.push(user.id, {
          deviceId: "01950000-0000-7000-8000-555555555551",
          ops: [
            {
              opId: "01950000-0000-7000-8000-e10000000001",
              entity: "wallet",
              payload: makeWalletPayload({
                id: "01950000-0000-7000-8000-f10000000001",
                name: "Ví A",
              }),
            },
          ],
        }),
        sync.push(user.id, {
          deviceId: "01950000-0000-7000-8000-555555555552",
          ops: [
            {
              opId: "01950000-0000-7000-8000-e10000000002",
              entity: "wallet",
              payload: makeWalletPayload({
                id: "01950000-0000-7000-8000-f10000000002",
                name: "Ví B",
              }),
            },
          ],
        }),
      ]);

      const versions = [r1.results[0], r2.results[0]]
        .map((item) => {
          expect(item?.status).toBe("applied");
          return item?.status === "applied" ? item.serverVersion : -1;
        })
        .sort((a, b) => a - b);

      expect(versions).toEqual([1, 2]);
    } finally {
      spy.mockRestore();
    }
  });
});
