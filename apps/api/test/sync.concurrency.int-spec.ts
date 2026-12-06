import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AuthService } from "../src/auth/auth.service";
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
});
