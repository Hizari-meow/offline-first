import type { AddressInfo } from "node:net";
import { HybridLogicalClock, type SyncRecord } from "sync-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemoryDb,
  createMemorySecureStore,
} from "../../mobile/__tests__/helpers/in-memory-sqlite";
import {
  ensureUnpushedRecordsInOutbox,
  evaluateLoginDataPolicy,
} from "../../mobile/src/auth/onboarding-policy";
import { createAuthSession, type AuthSession } from "../../mobile/src/auth/session";
import { migrate } from "../../mobile/src/db/migrations";
import { listWalletBalances } from "../../mobile/src/db/queries/balances";
import { listTransactionsPage } from "../../mobile/src/db/queries/transactions";
import { readRecord } from "../../mobile/src/db/records";
import { seedDefaults } from "../../mobile/src/db/seed";
import type { DbClient } from "../../mobile/src/db/types";
import { seedEntityId } from "../../mobile/src/domain";
import { SyncEngine, type SyncStatus } from "../../mobile/src/sync/engine";
import { createHttpSyncApi } from "../../mobile/src/sync/httpApi";
import { initDeviceId } from "../../mobile/src/sync/device";
import { mutate } from "../../mobile/src/sync/mutate";
import { createSqliteSyncStore } from "../../mobile/src/sync/sqliteStore";
import {
  closeTestContext,
  createTestContext,
  resetTestState,
  type TestContext,
} from "./helpers/test-app";

interface TestDeviceHarness {
  db: DbClient & { close(): void };
  secureStore: ReturnType<typeof createMemorySecureStore>;
  deviceId: string;
  clock: HybridLogicalClock;
  session: AuthSession;
  store: ReturnType<typeof createSqliteSyncStore>;
  engine: SyncEngine;
  statuses: SyncStatus[];
  setOnline: (online: boolean) => void;
  setNowOffsetMs: (offsetMs: number) => void;
  getRefreshHttpCalls: () => number;
  setDropPushAfterServerCommit: (drop: boolean) => void;
}

async function createDeviceHarness(baseUrl: string, seedOffsetMs = 0): Promise<TestDeviceHarness> {
  const db = createInMemoryDb();
  const secureStore = createMemorySecureStore();
  await migrate(db);
  const deviceId = await initDeviceId(db, secureStore);

  let nowOffsetMs = seedOffsetMs;
  const now = () => Date.now() + nowOffsetMs;
  const clock = new HybridLogicalClock(deviceId, now);

  let online = true;
  let dropPushAfterServerCommit = false;
  let refreshHttpCalls = 0;
  const statuses: SyncStatus[] = [];

  const wrappedFetch: typeof fetch = async (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith("/auth/refresh")) {
      refreshHttpCalls += 1;
    }
    const res = await fetch(input, init);
    if (dropPushAfterServerCommit && url.endsWith("/sync/push")) {
      dropPushAfterServerCommit = false;
      throw new TypeError("Simulated network drop right after server committed /sync/push");
    }
    return res;
  };

  const session = createAuthSession({
    baseUrl,
    secureStore,
    fetchImpl: wrappedFetch,
  });
  const store = createSqliteSyncStore(db, clock, now);
  const api = createHttpSyncApi({ baseUrl, session, fetchImpl: wrappedFetch });
  const engine = new SyncEngine({
    api,
    store,
    deviceId,
    isOnline: async () => online,
    onStatus: (s) => statuses.push(s),
    pushBatchSize: 3, // ép chia nhiều lô nhỏ để kiểm chứng thứ tự entity qua nhiều HTTP batches
    pullPageSize: 4,
  });
  await engine.init();

  return {
    db,
    secureStore,
    deviceId,
    clock,
    session,
    store,
    engine,
    statuses,
    setOnline: (v) => {
      online = v;
    },
    setNowOffsetMs: (v) => {
      nowOffsetMs = v;
    },
    getRefreshHttpCalls: () => refreshHttpCalls,
    setDropPushAfterServerCommit: (v) => {
      dropPushAfterServerCommit = v;
    },
  };
}

describe("Two real mobile SyncEngines <-> real NestJS API + Postgres integration", () => {
  let ctx: TestContext;
  let baseUrl: string;

  beforeAll(async () => {
    ctx = await createTestContext();
    await ctx.app.listen(0, "127.0.0.1");
    const addr = ctx.app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(async () => {
    await resetTestState(ctx.prisma, ctx.redis);
  });

  afterAll(async () => {
    await closeTestContext(ctx);
  });

  it("converges two offline devices, pushes UUIDv5 seeds before referencing tx (ADR-0010), handles idempotent retry, and respects ADR-0008 drift pause", async () => {
    const devA = await createDeviceHarness(baseUrl);
    const devB = await createDeviceHarness(baseUrl);

    try {
      // 1) ADR-0006 + ADR-0010: Thiết bị A dùng offline -> seedDefaults() + tạo giao dịch trỏ vào ví & danh mục seed UUID v5
      await seedDefaults(devA.db);
      const seedWalletId = seedEntityId("default:wallet:cash");
      const seedCoffeeCatId = seedEntityId("default:category:food:coffee");
      const txId = await mutate(
        devA.db,
        devA.clock,
        "transaction",
        {
          wallet_id: seedWalletId,
          to_wallet_id: null,
          category_id: seedCoffeeCatId,
          type: "expense",
          amount_minor: 45_000,
          occurred_at: "2026-12-06T03:00:00.000Z",
          occurred_local_date: "2026-12-06",
          note: "Cà phê ban đầu",
        },
        { origin: "user" },
      );

      // Đăng ký tài khoản mới và Adopt toàn bộ seed + giao dịch qua pushBatchSize = 3
      const regA = await devA.session.register("twodev@example.com", "StrongPassword123!");
      const apiA = createHttpSyncApi({ baseUrl, session: devA.session });
      expect(await evaluateLoginDataPolicy(devA.db, apiA, regA.id)).toBe("ready");
      await ensureUnpushedRecordsInOutbox(devA.db);
      await devA.engine.syncNow();

      // 0 op bị rejected dù chia thành nhiều batch nhờ thứ tự wallet -> category -> budget -> transaction
      expect(await devA.store.listFailedOutboxItems()).toEqual([]);

      // Thiết bị B đăng nhập cùng tài khoản & kéo về
      const userB = await devB.session.login("twodev@example.com", "StrongPassword123!");
      const apiB = createHttpSyncApi({ baseUrl, session: devB.session });
      expect(await evaluateLoginDataPolicy(devB.db, apiB, userB.id)).toBe("ready");
      await devB.engine.syncNow();

      const balancesB = await listWalletBalances(devB.db);
      expect(balancesB.find((w) => w.id === seedWalletId)?.balance_minor).toBe(-45_000);

      // 2) Hai thiết bị offline sửa 2 trường khác nhau của cùng 1 giao dịch -> hội tụ
      devA.setOnline(false);
      devB.setOnline(false);

      await mutate(
        devA.db,
        devA.clock,
        "transaction",
        { id: txId, note: "Sửa note từ A" },
        { origin: "user" },
      );
      await mutate(
        devB.db,
        devB.clock,
        "transaction",
        { id: txId, amount_minor: 60_000 },
        { origin: "user" },
      );

      devA.setOnline(true);
      devB.setOnline(true);
      await devA.engine.syncNow();
      await devB.engine.syncNow();
      await devA.engine.syncNow(); // vòng bù cho A nhận thay đổi của B

      const txOnA = (await readRecord(devA.db, "transaction", txId)) as SyncRecord;
      const txOnB = (await readRecord(devB.db, "transaction", txId)) as SyncRecord;
      expect(txOnA.note).toBe("Sửa note từ A");
      expect(txOnA.amount_minor).toBe(60_000);
      expect(txOnB).toEqual(txOnA);
      expect(
        (await listWalletBalances(devA.db)).find((w) => w.id === seedWalletId)?.balance_minor,
      ).toBe(-60_000);
      expect(
        (await listWalletBalances(devB.db)).find((w) => w.id === seedWalletId)?.balance_minor,
      ).toBe(-60_000);

      // 3) Idempotency: đứt mạng ngay sau khi server đã commit push -> gửi lại không nhân đôi & không tăng version lần 2
      const tx2Id = await mutate(
        devA.db,
        devA.clock,
        "transaction",
        {
          wallet_id: seedWalletId,
          to_wallet_id: null,
          category_id: seedCoffeeCatId,
          type: "expense",
          amount_minor: 20_000,
          occurred_at: "2026-12-06T04:00:00.000Z",
          occurred_local_date: "2026-12-06",
          note: "Đứt mạng giữa response",
        },
        { origin: "user" },
      );
      expect(tx2Id).toBeTruthy();

      devA.setDropPushAfterServerCommit(true);
      await expect(devA.engine.syncNow()).rejects.toThrow("network");
      const counterAfterServerCommit = await ctx.prisma.userSyncCounter.findUniqueOrThrow({
        where: { userId: regA.id },
      });

      // Vòng kế tiếp A gửi lại chính opId cũ -> counter KHÔNG tăng thêm và outbox được dọn sạch
      await devA.engine.syncNow();
      const counterAfterRetry = await ctx.prisma.userSyncCounter.findUniqueOrThrow({
        where: { userId: regA.id },
      });
      expect(counterAfterRetry.lastVersion).toBe(counterAfterServerCommit.lastVersion);
      expect((await listTransactionsPage(devA.db)).items).toHaveLength(2);

      // 4) ADR-0008: Đồng hồ thiết bị B chậm 48h -> B nhận pull bị lệch, bật cờ bền TẠM DỪNG push;
      //    sau đó B tiếp tục tạo dữ liệu mới -> push vẫn tạm dừng (outbox giữ nguyên, chưa lên server);
      //    cuối cùng chỉnh đúng giờ -> tự gỡ cờ, lùi cursor kéo bù bản ghi của A và đẩy outbox của B.
      const walletOnHealthyA = await mutate(
        devA.db,
        devA.clock,
        "wallet",
        { name: "Ví mới của A", currency: "VND", opening_balance_minor: 250_000, archived: false },
        { origin: "user" },
      );
      await devA.engine.syncNow();

      devB.setNowOffsetMs(-48 * 3_600_000);
      await devB.engine.syncNow();
      expect(devB.statuses[devB.statuses.length - 1]).toBe("paused_clock_drift");
      expect(await readRecord(devB.db, "wallet", walletOnHealthyA)).toBeNull();

      // Trong lúc đang bị lệch đồng hồ, B tiếp tục ghi ví mới và gọi sync -> push BỊ TẠM DỪNG, ví chưa lên server
      const localWalletOnSlowB = await mutate(
        devB.db,
        devB.clock,
        "wallet",
        {
          name: "Ví tạo khi B sai giờ",
          currency: "VND",
          opening_balance_minor: 100_000,
          archived: false,
        },
        { origin: "user" },
      );
      await devB.engine.syncNow();
      expect(devB.statuses[devB.statuses.length - 1]).toBe("paused_clock_drift");
      expect(
        await ctx.prisma.wallet.findUnique({
          where: { userId_id: { userId: regA.id, id: localWalletOnSlowB } },
        }),
      ).toBeNull();
      expect(await readRecord(devB.db, "wallet", walletOnHealthyA)).toBeNull();

      // Chỉnh đồng hồ B trở lại giờ chuẩn -> B tự gỡ cờ, lùi cursor kéo lại ví của A VÀ đẩy ví của B lên server
      devB.setNowOffsetMs(0);
      await devB.engine.syncNow();
      expect(await readRecord(devB.db, "wallet", walletOnHealthyA)).not.toBeNull();
      expect(
        await ctx.prisma.wallet.findUnique({
          where: { userId_id: { userId: regA.id, id: localWalletOnSlowB } },
        }),
      ).not.toBeNull();

      // 5) Single-flight refresh E2E trên NestJS thật: đặt access token hỏng nhưng refresh token hợp lệ ->
      //    bắn đồng thời 2 request pull/push -> chỉ gọi /auth/refresh đúng 1 lần và không bị thu hồi family!
      const rtBefore = await devA.secureStore.getItemAsync("expense_tracker_refresh_token");
      expect(rtBefore).toBeTruthy();
      // Xoá cache accessToken bằng restore với access_token không hợp lệ ở SecureStore
      await devA.secureStore.setItemAsync("expense_tracker_access_token", "invalid.jwt.token");
      await devA.session.restore();

      const refreshCallsBefore = devA.getRefreshHttpCalls();
      await Promise.all([
        apiA.pull({ since: 0, limit: 10 }),
        apiA.push({ deviceId: devA.deviceId, ops: [] }),
      ]);
      expect(devA.getRefreshHttpCalls() - refreshCallsBefore).toBe(1);
    } finally {
      devA.engine.dispose();
      devB.engine.dispose();
      devA.db.close();
      devB.db.close();
    }
  });
});
