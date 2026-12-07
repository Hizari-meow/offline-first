import type { AddressInfo } from "node:net";
import { HybridLogicalClock, type SyncRecord } from "sync-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createInMemoryDb,
  createMemorySecureStore,
} from "../../mobile/__tests__/helpers/in-memory-sqlite";
import {
  clearLocalUserData,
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
    pushBatchSize: 3,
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

  it("adopts offline UUIDv5 seeds and user transactions on register without rejected ops (ADR-0006, ADR-0010)", async () => {
    const devA = await createDeviceHarness(baseUrl);
    const devB = await createDeviceHarness(baseUrl);
    try {
      await seedDefaults(devA.db);
      const seedWalletId = seedEntityId("default:wallet:cash");
      const seedCoffeeCatId = seedEntityId("default:category:food:coffee");
      await mutate(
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

      const regA = await devA.session.register("adopt@example.com", "StrongPassword123!");
      const apiA = createHttpSyncApi({ baseUrl, session: devA.session });
      expect(await evaluateLoginDataPolicy(devA.db, apiA, regA.id)).toBe("ready");
      await ensureUnpushedRecordsInOutbox(devA.db);
      await devA.engine.syncNow();
      expect(await devA.store.listFailedOutboxItems()).toEqual([]);

      const userB = await devB.session.login("adopt@example.com", "StrongPassword123!");
      const apiB = createHttpSyncApi({ baseUrl, session: devB.session });
      expect(await evaluateLoginDataPolicy(devB.db, apiB, userB.id)).toBe("ready");
      await devB.engine.syncNow();
      expect(
        (await listWalletBalances(devB.db)).find((w) => w.id === seedWalletId)?.balance_minor,
      ).toBe(-45_000);
    } finally {
      devA.engine.dispose();
      devB.engine.dispose();
      devA.db.close();
      devB.db.close();
    }
  });

  it("merges concurrent edits to different fields across two devices via real HTTP sync", async () => {
    const devA = await createDeviceHarness(baseUrl);
    const devB = await createDeviceHarness(baseUrl);
    try {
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
          note: "Gốc",
        },
        { origin: "user" },
      );

      const regA = await devA.session.register("fields@example.com", "StrongPassword123!");
      await evaluateLoginDataPolicy(
        devA.db,
        createHttpSyncApi({ baseUrl, session: devA.session }),
        regA.id,
      );
      await devA.engine.syncNow();

      const userB = await devB.session.login("fields@example.com", "StrongPassword123!");
      await evaluateLoginDataPolicy(
        devB.db,
        createHttpSyncApi({ baseUrl, session: devB.session }),
        userB.id,
      );
      await devB.engine.syncNow();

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
      await devA.engine.syncNow();

      const txOnA = (await readRecord(devA.db, "transaction", txId)) as SyncRecord;
      const txOnB = (await readRecord(devB.db, "transaction", txId)) as SyncRecord;
      expect(txOnA.note).toBe("Sửa note từ A");
      expect(txOnA.amount_minor).toBe(60_000);
      expect(txOnB).toEqual(txOnA);
    } finally {
      devA.engine.dispose();
      devB.engine.dispose();
      devA.db.close();
      devB.db.close();
    }
  });

  it("retries idempotently when network drops after server commits /sync/push", async () => {
    const devA = await createDeviceHarness(baseUrl);
    try {
      const regA = await devA.session.register("drop@example.com", "StrongPassword123!");
      await evaluateLoginDataPolicy(
        devA.db,
        createHttpSyncApi({ baseUrl, session: devA.session }),
        regA.id,
      );

      const walletId = await mutate(
        devA.db,
        devA.clock,
        "wallet",
        { name: "Ví test drop", currency: "VND", opening_balance_minor: 100_000, archived: false },
        { origin: "user" },
      );
      await devA.engine.syncNow();

      await mutate(
        devA.db,
        devA.clock,
        "transaction",
        {
          wallet_id: walletId,
          to_wallet_id: null,
          category_id: null,
          type: "expense",
          amount_minor: 20_000,
          occurred_at: "2026-12-06T04:00:00.000Z",
          occurred_local_date: "2026-12-06",
          note: "Đứt mạng giữa response",
        },
        { origin: "user" },
      );

      devA.setDropPushAfterServerCommit(true);
      await expect(devA.engine.syncNow()).rejects.toThrow("network");
      const counterAfterServerCommit = await ctx.prisma.userSyncCounter.findUniqueOrThrow({
        where: { userId: regA.id },
      });

      await devA.engine.syncNow();
      const counterAfterRetry = await ctx.prisma.userSyncCounter.findUniqueOrThrow({
        where: { userId: regA.id },
      });
      expect(counterAfterRetry.lastVersion).toBe(counterAfterServerCommit.lastVersion);
      expect((await listTransactionsPage(devA.db)).items).toHaveLength(1);
    } finally {
      devA.engine.dispose();
      devA.db.close();
    }
  });

  it("pauses push on clock drift > 24h, preserves outbox, and catches up when clock recovers (ADR-0008)", async () => {
    const devA = await createDeviceHarness(baseUrl);
    const devB = await createDeviceHarness(baseUrl);
    try {
      const regA = await devA.session.register("drift@example.com", "StrongPassword123!");
      await evaluateLoginDataPolicy(
        devA.db,
        createHttpSyncApi({ baseUrl, session: devA.session }),
        regA.id,
      );
      const userB = await devB.session.login("drift@example.com", "StrongPassword123!");
      await evaluateLoginDataPolicy(
        devB.db,
        createHttpSyncApi({ baseUrl, session: devB.session }),
        userB.id,
      );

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

      devB.setNowOffsetMs(0);
      await devB.engine.syncNow();
      expect(await readRecord(devB.db, "wallet", walletOnHealthyA)).not.toBeNull();
      expect(
        await ctx.prisma.wallet.findUnique({
          where: { userId_id: { userId: regA.id, id: localWalletOnSlowB } },
        }),
      ).not.toBeNull();
    } finally {
      devA.engine.dispose();
      devB.engine.dispose();
      devA.db.close();
      devB.db.close();
    }
  });

  it("prevents cross-account data leakage when switching from Account 1 to Account 2", async () => {
    const devA = await createDeviceHarness(baseUrl);
    try {
      await seedDefaults(devA.db);
      const u1 = await devA.session.register("acc1@example.com", "StrongPassword123!");
      await evaluateLoginDataPolicy(
        devA.db,
        createHttpSyncApi({ baseUrl, session: devA.session }),
        u1.id,
      );
      const secretWallet = await mutate(
        devA.db,
        devA.clock,
        "wallet",
        {
          name: "Ví bí mật Acc1",
          currency: "VND",
          opening_balance_minor: 9_000_000,
          archived: false,
        },
        { origin: "user" },
      );
      await devA.engine.syncNow();

      await devA.session.logout();
      await clearLocalUserData(devA.db, true);

      const u2 = await devA.session.register("acc2@example.com", "StrongPassword123!");
      const policy = await evaluateLoginDataPolicy(
        devA.db,
        createHttpSyncApi({ baseUrl, session: devA.session }),
        u2.id,
      );
      expect(policy).toBe("ready");
      await devA.engine.syncNow();

      expect(
        await ctx.prisma.wallet.findUnique({
          where: { userId_id: { userId: u2.id, id: secretWallet } },
        }),
      ).toBeNull();
      expect(await readRecord(devA.db, "wallet", secretWallet)).toBeNull();
    } finally {
      devA.engine.dispose();
      devA.db.close();
    }
  });

  it("performs single-flight refresh and full ADR-0012 recovery: reuse detection -> auth_required + intact outbox -> same-account re-login syncs without Merge/Discard prompt", async () => {
    const devA = await createDeviceHarness(baseUrl);
    try {
      await seedDefaults(devA.db);
      const user = await devA.session.register("adr0012@example.com", "StrongPassword123!");
      const apiA = createHttpSyncApi({ baseUrl, session: devA.session });
      expect(await evaluateLoginDataPolicy(devA.db, apiA, user.id)).toBe("ready");
      await devA.engine.syncNow();

      // 1) Kiểm chứng single-flight với 2 request đồng thời khi access token hỏng
      const rt1 = await devA.secureStore.getItemAsync("expense_tracker_refresh_token");
      expect(rt1).toBeTruthy();
      await devA.secureStore.setItemAsync("expense_tracker_access_token", "invalid.jwt.token");
      await devA.session.restore();

      const refreshBefore = devA.getRefreshHttpCalls();
      await Promise.all([
        apiA.pull({ since: 0, limit: 10 }),
        apiA.push({ deviceId: devA.deviceId, ops: [] }),
      ]);
      expect(devA.getRefreshHttpCalls() - refreshBefore).toBe(1);

      // 2) Kích hoạt reuse detection thật trên server bằng RT1 đã bị xoay sang RT2
      const staleRefreshRes = await fetch(`${baseUrl}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refreshToken: rt1 }),
      });
      expect(staleRefreshRes.status).toBe(401);

      // User ghi thêm ví mới offline rồi sync (access token cũng buộc hết hạn để kích hoạt refresh với RT2 đã bị thu hồi)
      const pendingWalletId = await mutate(
        devA.db,
        devA.clock,
        "wallet",
        {
          name: "Ví chờ phục hồi",
          currency: "VND",
          opening_balance_minor: 333_000,
          archived: false,
        },
        { origin: "user" },
      );
      await devA.secureStore.setItemAsync("expense_tracker_access_token", "expired.jwt.token");
      await devA.session.restore();

      await expect(devA.engine.syncNow()).rejects.toThrow();
      expect(devA.statuses[devA.statuses.length - 1]).toBe("auth_required");

      // Dữ liệu SQLite & outbox vẫn còn nguyên sau reuse logout
      expect(await readRecord(devA.db, "wallet", pendingWalletId)).not.toBeNull();
      const pendingBeforeRelogin = await devA.store.takePendingOps(20);
      await devA.store.releaseSending();
      expect(pendingBeforeRelogin.some((o) => o.payload.id === pendingWalletId)).toBe(true);

      // Đăng nhập lại CÙNG tài khoản: evaluateLoginDataPolicy trả "ready" (KHÔNG hỏi Merge/Discard) và đẩy được op chờ lên Postgres!
      const reloginUser = await devA.session.login("adr0012@example.com", "StrongPassword123!");
      const policy = await evaluateLoginDataPolicy(devA.db, apiA, reloginUser.id);
      expect(policy).toBe("ready");

      await devA.engine.syncNow();
      expect(devA.statuses[devA.statuses.length - 1]).toBe("idle");
      const syncedWallet = await ctx.prisma.wallet.findUnique({
        where: { userId_id: { userId: user.id, id: pendingWalletId } },
      });
      expect(syncedWallet?.name).toBe("Ví chờ phục hồi");
    } finally {
      devA.engine.dispose();
      devA.db.close();
    }
  });
});
