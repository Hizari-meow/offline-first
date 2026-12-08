import { seedEntityId } from "../src/domain";
import { migrate } from "../src/db/migrations";
import { seedDefaults } from "../src/db/seed";
import { saveTransaction } from "../src/features/transactions/actions";
import { createClock } from "../src/sync/clock";
import { createAuthSession } from "../src/auth/session";
import {
  applyDiscardChoice,
  applyMergeChoice,
  clearLocalUserData,
  ensureUnpushedRecordsInOutbox,
  evaluateLoginDataPolicy,
} from "../src/auth/onboarding-policy";
import { SyncEngine, type SyncStatus } from "../src/sync/engine";
import { createHttpSyncApi } from "../src/sync/httpApi";
import { createSqliteSyncStore } from "../src/sync/sqliteStore";
import { createInMemoryDb, createMemorySecureStore } from "./helpers/in-memory-sqlite";

const BASE_MS = 1_765_000_000_000;

describe("Mobile Auth single-flight, sqliteStore failed ops, and ADR-0006/0010 Adopt policy", () => {
  it("single-flight refresh: 5 concurrent 401 requests trigger only ONE /auth/refresh call, plus late 401 reuses new token", async () => {
    const secureStore = createMemorySecureStore({
      expense_tracker_access_token: "expired-at-1",
      expense_tracker_refresh_token: "rt-1",
      expense_tracker_user_id: "01950000-0000-7000-8000-000000000001",
      expense_tracker_user_email: "alice@example.com",
    });

    let refreshCallCount = 0;
    const fetchMock = jest.fn(async (input: string, init?: RequestInit): Promise<Response> => {
      if (input.endsWith("/auth/refresh")) {
        refreshCallCount += 1;
        await new Promise((r) => setTimeout(r, 15));
        return new Response(JSON.stringify({ accessToken: "fresh-at-2", refreshToken: "rt-2" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (authHeader === "Bearer fresh-at-2") {
        return new Response(JSON.stringify({ changes: [], nextCursor: 0, hasMore: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ message: "Unauthorized" }), { status: 401 });
    });

    const session = createAuthSession({
      baseUrl: "http://api.local",
      secureStore,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const api = createHttpSyncApi({
      baseUrl: "http://api.local",
      session,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    // 5 request bắn song song gặp 401 cùng lúc
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) => api.pull({ since: i, limit: 10 })),
    );
    expect(results).toHaveLength(5);
    expect(refreshCallCount).toBe(1);

    // Một request đến trễ mang failedAccessToken cũ ("expired-at-1") cũng không gọi refresh lần 2
    const reusedToken = await session.refreshSingleFlight("expired-at-1");
    expect(reusedToken).toBe("fresh-at-2");
    expect(refreshCallCount).toBe(1);
    expect(await secureStore.getItemAsync("expense_tracker_refresh_token")).toBe("rt-2");
  });

  it("tracks rejected ops as failed in outbox and supports retry (with fresh HLC) and discard", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      let ms = BASE_MS;
      const clock = createClock("01950000-0000-7000-8000-000000000010", () => (ms += 1000));
      const store = createSqliteSyncStore(db, clock);

      // Tạo ví local qua seed -> có outbox
      await seedDefaults(db);

      const pending = await store.takePendingOps(20);
      expect(pending.length).toBeGreaterThan(0);
      const firstOp = pending[0]!;

      await store.markFailed(firstOp.opId, "CLOCK_TOO_FAR_AHEAD:name");
      await store.markApplied(pending.slice(1).map((o) => o.opId));

      const failed = await store.listFailedOutboxItems();
      expect(failed).toHaveLength(1);
      expect(failed[0]).toMatchObject({
        opId: firstOp.opId,
        entity: firstOp.entity,
        lastError: "CLOCK_TOO_FAR_AHEAD:name",
      });

      // Thử lại op bị failed -> đổi opId mới, cập nhật payload + HLC mới, chuyển về pending
      const newOpId = await store.retryFailedOp(firstOp.opId);
      expect(newOpId).not.toBe(firstOp.opId);
      expect(await store.listFailedOutboxItems()).toHaveLength(0);

      const retried = await store.takePendingOps(10);
      expect(retried).toHaveLength(1);
      expect(retried[0]?.opId).toBe(newOpId);

      // Bỏ op bị failed
      await store.markFailed(newOpId, "FORBIDDEN_REFERENCE");
      expect(await store.listFailedOutboxItems()).toHaveLength(1);
      await store.discardFailedOp(newOpId);
      expect(await store.listFailedOutboxItems()).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it("ADR-0006 & ADR-0010: ensures seed wallets/categories enter outbox before transactions during Adopt/Merge and supports Discard", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      await seedDefaults(db);
      const clock = createClock("01950000-0000-7000-8000-000000000020", () => BASE_MS + 5000);

      const cashId = seedEntityId("default:wallet:cash");
      const foodId = seedEntityId("default:category:food");
      await saveTransaction(
        {
          wallet_id: cashId,
          to_wallet_id: null,
          category_id: foodId,
          type: "expense",
          amount_minor: 30_000,
          occurred_at: "2026-12-06T08:00:00.000Z",
          occurred_local_date: "2026-12-06",
          note: "Phở dùng ví seed",
        },
        { db, clock },
      );

      // Giả lập tình huống outbox của seed bị thiếu mất dòng ví seed (vd sau khi từng xóa nhầm/migrate) -> ensureUnpushedRecordsInOutbox phải bù lại
      await db.runAsync("DELETE FROM outbox WHERE entity = 'wallet' AND entity_id = ?", cashId);
      await ensureUnpushedRecordsInOutbox(db);

      const store = createSqliteSyncStore(db, clock);
      const ordered = await store.takePendingOps(50);
      const walletIndex = ordered.findIndex(
        (o) => o.entity === "wallet" && o.payload.id === cashId,
      );
      const categoryIndex = ordered.findIndex(
        (o) => o.entity === "category" && o.payload.id === foodId,
      );
      const txIndex = ordered.findIndex((o) => o.entity === "transaction");

      expect(walletIndex).toBeGreaterThanOrEqual(0);
      expect(categoryIndex).toBeGreaterThanOrEqual(0);
      expect(txIndex).toBeGreaterThan(walletIndex);
      expect(txIndex).toBeGreaterThan(categoryIndex);

      // Tài khoản server đã có dữ liệu + local có has_user_mutations=1 -> evaluate trả needs_choice
      const decision = await evaluateLoginDataPolicy(
        db,
        {
          pull: async () => ({
            changes: [
              {
                entity: "wallet",
                record: {
                  id: "01950000-0000-7000-8000-000000000888",
                  name: "Ví server",
                  currency: "VND",
                  opening_balance_minor: 0,
                  archived: false,
                  created_at: "2026-12-06T00:00:00.000Z",
                  updated_at: "2026-12-06T00:00:00.000Z",
                  deleted_at: null,
                  field_clock: {},
                  server_version: 1,
                },
              },
            ],
            nextCursor: 1,
            hasMore: false,
          }),
        },
        "user-1",
      );
      expect(decision).toBe("needs_choice");

      await applyMergeChoice(db, "user-1");
      const ownerRow = await db.getFirstAsync<{ value: string }>(
        "SELECT value FROM sync_state WHERE key = 'owner_user_id'",
      );
      expect(ownerRow?.value).toBe("user-1");

      await applyDiscardChoice(db, "user-2");
      const remainingTx = await db.getFirstAsync<{ n: number }>(
        "SELECT COUNT(*) AS n FROM transactions",
      );
      expect(remainingTx?.n).toBe(0);
      const statuses: SyncStatus[] = [];
      const engine = new SyncEngine({
        api: {
          push: async () => ({ results: [] }),
          pull: async () => ({ changes: [], nextCursor: 0, hasMore: false }),
        },
        store,
        deviceId: "01950000-0000-7000-8000-000000000020",
        isOnline: async () => true,
        onStatus: (s) => statuses.push(s),
      });
      await engine.syncNow();
      expect(statuses).toContain("idle");
    } finally {
      db.close();
    }
  });

  it("ADR-0012: saveTokens persists to SecureStore before updating RAM token, and reuse/expired refresh transitions SyncEngine to auth_required without dropping outbox", async () => {
    let resolveStore!: () => void;
    const baseStore = createMemorySecureStore();

    const slowStore = {
      async getItemAsync(k: string) {
        return baseStore.getItemAsync(k);
      },
      async setItemAsync(k: string, v: string) {
        if (k === "expense_tracker_refresh_token" && v === "rt-new") {
          await new Promise<void>((resolve) => {
            resolveStore = resolve;
          });
        }
        await baseStore.setItemAsync(k, v);
      },
      async deleteItemAsync(k: string) {
        await baseStore.deleteItemAsync(k);
      },
    };

    const sessionForWriteOrder = createAuthSession({
      baseUrl: "http://api.local",
      secureStore: slowStore,
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            accessToken: "at-new",
            refreshToken: "rt-new",
            user: { id: "u-1", email: "alice@example.com" },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as unknown as typeof fetch,
    });

    const loginPromise = sessionForWriteOrder.login("alice@example.com", "StrongPassword123!");
    await new Promise((r) => setTimeout(r, 10));
    // Trước khi SecureStore ghi xong RT mới, RAM KHÔNG được chứa AT mới
    expect(await sessionForWriteOrder.getAccessToken()).toBeNull();
    resolveStore();
    await loginPromise;
    expect(await sessionForWriteOrder.getAccessToken()).toBe("at-new");

    // Kiểm chứng SyncEngine khi refresh trả 401 REFRESH_TOKEN_REUSED: outbox giữ nguyên, syncStatus -> "auth_required"
    const db = createInMemoryDb();
    try {
      await migrate(db);
      let ms = BASE_MS;
      const clock = createClock("01950000-0000-7000-8000-000000000021", () => (ms += 1000));
      const store = createSqliteSyncStore(db, clock);
      await seedDefaults(db);

      const reuseSession = createAuthSession({
        baseUrl: "http://api.local",
        secureStore: createMemorySecureStore({
          expense_tracker_access_token: "expired-at",
          expense_tracker_refresh_token: "reused-rt",
          expense_tracker_user_id: "01950000-0000-7000-8000-000000000001",
          expense_tracker_user_email: "alice@example.com",
        }),
        fetchImpl: (async () =>
          new Response(JSON.stringify({ message: "REFRESH_TOKEN_REUSED" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          })) as unknown as typeof fetch,
      });
      const api = createHttpSyncApi({
        baseUrl: "http://api.local",
        session: reuseSession,
        fetchImpl: (async () =>
          new Response(JSON.stringify({ message: "Unauthorized" }), {
            status: 401,
          })) as unknown as typeof fetch,
      });

      const statuses: SyncStatus[] = [];
      const engine = new SyncEngine({
        api,
        store,
        deviceId: "01950000-0000-7000-8000-000000000021",
        isOnline: async () => true,
        onStatus: (s) => statuses.push(s),
      });

      await expect(engine.syncNow()).rejects.toThrow(/hết hạn|Session/i);
      expect(statuses[statuses.length - 1]).toBe("auth_required");
      const remainingOutbox = await db.getFirstAsync<{ n: number }>(
        "SELECT COUNT(*) AS n FROM outbox WHERE status = 'pending'",
      );
      expect(remainingOutbox?.n).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  });

  it("deleteAccount clears tokens on 200 DELETE /me and clearLocalUserData wipes user data & outbox", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      let ms = BASE_MS;
      const clock = createClock("01950000-0000-7000-8000-000000000099", () => (ms += 1000));
      await seedDefaults(db);
      await saveTransaction(
        {
          wallet_id: seedEntityId("default:wallet:cash"),
          to_wallet_id: null,
          category_id: seedEntityId("default:category:food:coffee"),
          type: "expense",
          amount_minor: 25_000,
          occurred_at: "2026-12-06T03:00:00.000Z",
          occurred_local_date: "2026-12-06",
          note: "Chờ xóa",
        },
        { db, clock },
      );

      const secureStore = createMemorySecureStore({
        expense_tracker_access_token: "at-valid",
        expense_tracker_refresh_token: "rt-valid",
        expense_tracker_user_id: "u-del-1",
        expense_tracker_user_email: "del@example.com",
      });
      const fetchMock = jest.fn(async (_url: string, init?: RequestInit) => {
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { password?: string };
        if (parsed.password !== "StrongPass123!") {
          return new Response(JSON.stringify({ message: "Mật khẩu xác nhận không đúng" }), {
            status: 403,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      });
      const session = createAuthSession({
        baseUrl: "http://api.local",
        secureStore,
        fetchImpl: fetchMock as unknown as typeof fetch,
      });

      await expect(session.deleteAccount("WrongPass!")).rejects.toThrow(
        "Mật khẩu xác nhận không đúng",
      );
      expect(await session.getAccessToken()).toBe("at-valid");
      expect(await secureStore.getItemAsync("expense_tracker_refresh_token")).toBe("rt-valid");

      await session.deleteAccount("StrongPass123!");
      expect(fetchMock).toHaveBeenLastCalledWith("http://api.local/me", {
        method: "DELETE",
        headers: {
          Authorization: "Bearer at-valid",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ password: "StrongPass123!" }),
      });
      expect(await session.getAccessToken()).toBeNull();
      expect(await secureStore.getItemAsync("expense_tracker_refresh_token")).toBeNull();

      expect(
        (
          await db.getFirstAsync<{ n: number }>(
            "SELECT COUNT(*) AS n FROM outbox WHERE entity = 'transaction'",
          )
        )?.n,
      ).toBe(1);

      await clearLocalUserData(db, true);
      expect(
        (
          await db.getFirstAsync<{ n: number }>(
            "SELECT COUNT(*) AS n FROM transactions WHERE deleted_at IS NULL",
          )
        )?.n,
      ).toBe(0);
      expect(
        (
          await db.getFirstAsync<{ n: number }>(
            "SELECT COUNT(*) AS n FROM outbox WHERE entity = 'transaction'",
          )
        )?.n,
      ).toBe(0);
      expect(
        await db.getFirstAsync<{ value: string }>(
          "SELECT value FROM sync_state WHERE key = 'has_user_mutations'",
        ),
      ).toBeNull();

      await clearLocalUserData(db, false);
      expect((await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM outbox"))?.n).toBe(
        0,
      );
    } finally {
      db.close();
    }
  });
});
