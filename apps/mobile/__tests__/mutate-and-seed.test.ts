import { SEED_HLC, seedEntityId } from "../src/domain";
import { migrate } from "../src/db/migrations";
import { listBudgetProgress } from "../src/db/queries";
import { readRecord } from "../src/db/records";
import { SCHEMA_V1 } from "../src/db/schema";
import { wrapSerializedDbClient } from "../src/db/serialize";
import { seedDefaults } from "../src/db/seed";
import { createClock } from "../src/sync/clock";
import { initDeviceId } from "../src/sync/device";
import { mutate, mutateBatch } from "../src/sync/mutate";
import { createInMemoryDb, createMemorySecureStore } from "./helpers/in-memory-sqlite";

const UUID_V7_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("sqlite migrations, deviceId, seed, and mutate outbox", () => {
  it("runs versioned migration idempotently up to PRAGMA user_version = 2", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      const v1 = await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
      expect(v1?.user_version).toBe(2);

      await migrate(db);
      const v2 = await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
      expect(v2?.user_version).toBe(2);
    } finally {
      db.close();
    }
  });

  it("treats SecureStore as authoritative device_id source and syncs copy into sync_state", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      const secureStore = createMemorySecureStore();

      const id1 = await initDeviceId(db, secureStore);
      expect(id1).toMatch(UUID_V7_REGEX);

      const copy1 = await db.getFirstAsync<{ value: string }>(
        "SELECT value FROM sync_state WHERE key = 'device_id'",
      );
      expect(copy1?.value).toBe(id1);

      // Giả lập sync_state bị lệch hoặc bị xóa -> lần mở app kế tiếp luôn ghi đè lại từ SecureStore
      await db.runAsync(
        "INSERT INTO sync_state (key, value) VALUES ('device_id', 'tampered') ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      );
      const id2 = await initDeviceId(db, secureStore);
      expect(id2).toBe(id1);
      const copy2 = await db.getFirstAsync<{ value: string }>(
        "SELECT value FROM sync_state WHERE key = 'device_id'",
      );
      expect(copy2?.value).toBe(id1);
    } finally {
      db.close();
    }
  });

  it("seeds deterministic UUIDv5 records with SEED_HLC and does not flip has_user_mutations", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      await seedDefaults(db);

      const cashId = seedEntityId("default:wallet:cash");
      const foodId = seedEntityId("default:category:food");
      const coffeeId = seedEntityId("default:category:food:coffee");

      const cash = await readRecord(db, "wallet", cashId);
      expect(cash).not.toBeNull();
      expect(cash?.archived).toBe(false);
      expect(cash?.field_clock).toEqual({
        name: SEED_HLC,
        currency: SEED_HLC,
        opening_balance_minor: SEED_HLC,
        archived: SEED_HLC,
      });

      const coffee = await readRecord(db, "category", coffeeId);
      expect(coffee?.parent_id).toBe(foodId);

      const outboxCount = await db.getFirstAsync<{ n: number }>(
        "SELECT COUNT(*) AS n FROM outbox WHERE status = 'pending'",
      );
      expect(outboxCount?.n).toBeGreaterThan(0);

      const userFlag = await db.getFirstAsync<{ value: string }>(
        "SELECT value FROM sync_state WHERE key = 'has_user_mutations'",
      );
      expect(userFlag).toBeNull();

      // Gọi seedDefaults lần 2 không ghi đè hay nhân đôi
      await seedDefaults(db);
      const walletsCount = await db.getFirstAsync<{ n: number }>(
        "SELECT COUNT(*) AS n FROM wallets",
      );
      expect(walletsCount?.n).toBe(1);
    } finally {
      db.close();
    }
  });

  it("writes record + outbox atomically, converts boolean archived, and only updates changed field_clock entries", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      const secureStore = createMemorySecureStore();
      const deviceId = await initDeviceId(db, secureStore);
      let tickNow = 1_796_500_000_000;
      const clock = createClock(deviceId, () => {
        tickNow += 1000;
        return tickNow;
      });

      const walletId = await mutate(
        db,
        clock,
        "wallet",
        { name: "Ví chính", currency: "VND", opening_balance_minor: 500000, archived: false },
        { origin: "user" },
      );
      expect(walletId).toMatch(UUID_V7_REGEX);

      const created = await readRecord(db, "wallet", walletId);
      expect(created?.archived).toBe(false);
      expect(created?.field_clock.name).toContain(`-${deviceId}`);
      const initialNameClock = created?.field_clock.name;
      const initialCurrencyClock = created?.field_clock.currency;

      const userFlag = await db.getFirstAsync<{ value: string }>(
        "SELECT value FROM sync_state WHERE key = 'has_user_mutations'",
      );
      expect(userFlag?.value).toBe("1");

      const firstOutbox = await db.getFirstAsync<{
        op_id: string;
        created_at: number;
        payload: string;
      }>("SELECT op_id, created_at, payload FROM outbox WHERE entity_id = ?", walletId);
      expect(firstOutbox).not.toBeNull();
      const firstPayload = JSON.parse(firstOutbox!.payload) as Record<string, unknown>;
      expect(firstPayload.archived).toBe(false);

      // Sửa riêng `name` khi outbox đang 'pending' -> coalescing phải giữ nguyên created_at gốc
      await mutate(db, clock, "wallet", { id: walletId, name: "Tiền mặt" }, { origin: "user" });

      const updated = await readRecord(db, "wallet", walletId);
      expect(updated?.name).toBe("Tiền mặt");
      expect(updated?.field_clock.name).not.toBe(initialNameClock);
      expect(updated?.field_clock.currency).toBe(initialCurrencyClock);

      const pendingRows = await db.getAllAsync<{
        op_id: string;
        created_at: number;
        payload: string;
      }>(
        "SELECT op_id, created_at, payload FROM outbox WHERE entity_id = ? AND status = 'pending'",
        walletId,
      );
      expect(pendingRows).toHaveLength(1);
      expect(pendingRows[0]?.created_at).toBe(firstOutbox?.created_at);
      expect(pendingRows[0]?.op_id).not.toBe(firstOutbox?.op_id);
    } finally {
      db.close();
    }
  });

  it("never overwrites a 'sending' outbox op and keeps a 'pending' op alongside it", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      const clock = createClock("dev-1", () => 1_796_500_000_000);
      const walletId = await mutate(
        db,
        clock,
        "wallet",
        { name: "Bank", currency: "VND", opening_balance_minor: 0, archived: false },
        { origin: "user" },
      );

      // Giả lập SyncEngine đã chuyển op sang 'sending'
      await db.runAsync("UPDATE outbox SET status = 'sending' WHERE entity_id = ?", walletId);

      // Người dùng sửa lại tên ví trong lúc op cũ đang gửi
      await mutate(db, clock, "wallet", { id: walletId, name: "VCB" }, { origin: "user" });

      const rows = await db.getAllAsync<{ status: string; payload: string }>(
        "SELECT status, payload FROM outbox WHERE entity_id = ? ORDER BY status",
        walletId,
      );
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.status).sort()).toEqual(["pending", "sending"]);
      const sendingPayload = JSON.parse(rows.find((r) => r.status === "sending")!.payload);
      const pendingPayload = JSON.parse(rows.find((r) => r.status === "pending")!.payload);
      expect(sendingPayload.name).toBe("Bank");
      expect(pendingPayload.name).toBe("VCB");
    } finally {
      db.close();
    }
  });

  it("keeps has_user_mutations off when only cascade operations run, and rolls back batch on error", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      const clock = createClock("dev-1", () => 1_796_500_000_000);

      await mutateBatch(db, clock, [
        {
          entity: "wallet",
          patch: { name: "Cascade", currency: "VND", opening_balance_minor: 0, archived: false },
          origin: "cascade",
        },
      ]);
      const flag = await db.getFirstAsync<{ value: string }>(
        "SELECT value FROM sync_state WHERE key = 'has_user_mutations'",
      );
      expect(flag).toBeNull();

      // Kiểm tra tính nguyên tử: lệnh thứ 2 lỗi CHECK (amount_minor = 0) -> lệnh 1 cũng phải rollback
      await expect(
        mutateBatch(db, clock, [
          {
            entity: "wallet",
            patch: {
              name: "ShouldRollback",
              currency: "VND",
              opening_balance_minor: 0,
              archived: false,
            },
            origin: "user",
          },
          {
            entity: "transaction",
            patch: {
              wallet_id: "w-1",
              to_wallet_id: null,
              category_id: null,
              type: "expense",
              amount_minor: 0,
              occurred_at: "2026-12-01T00:00:00.000Z",
              occurred_local_date: "2026-12-01",
              note: null,
            },
            origin: "user",
          },
        ]),
      ).rejects.toThrow();

      const rolledBack = await db.getFirstAsync<{ id: string }>(
        "SELECT id FROM wallets WHERE name = 'ShouldRollback'",
      );
      expect(rolledBack).toBeNull();
    } finally {
      db.close();
    }
  });

  it("serializes concurrent write transactions & runAsync in FIFO order and configures busy_timeout on each txn", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      const serialized = wrapSerializedDbClient(db);
      let activeWriters = 0;
      let maxActiveWriters = 0;
      const order: string[] = [];
      let seenTimeout: number | undefined;

      await Promise.all([
        serialized.withExclusiveTransactionAsync(async (txn) => {
          activeWriters += 1;
          maxActiveWriters = Math.max(maxActiveWriters, activeWriters);
          const timeoutRow = await txn.getFirstAsync<{ timeout: number }>("PRAGMA busy_timeout");
          seenTimeout = timeoutRow?.timeout;
          await new Promise((r) => setTimeout(r, 15));
          order.push("tx1");
          activeWriters -= 1;
        }),
        serialized
          .runAsync(
            `INSERT INTO sync_state (key, value) VALUES ('fifo_test', '1')
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          )
          .then(() => {
            order.push("run2");
          }),
        serialized.withExclusiveTransactionAsync(async () => {
          activeWriters += 1;
          maxActiveWriters = Math.max(maxActiveWriters, activeWriters);
          await new Promise((r) => setTimeout(r, 5));
          order.push("tx3");
          activeWriters -= 1;
        }),
        serialized
          .execAsync(
            `INSERT INTO sync_state (key, value) VALUES ('fifo_test_2', '2')
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          )
          .then(() => {
            order.push("exec4");
          }),
        serialized.withExclusiveTransactionAsync(async () => {
          activeWriters += 1;
          maxActiveWriters = Math.max(maxActiveWriters, activeWriters);
          order.push("tx5");
          activeWriters -= 1;
        }),
      ]);

      expect(maxActiveWriters).toBe(1);
      expect(order).toEqual(["tx1", "run2", "tx3", "exec4", "tx5"]);
      expect(seenTimeout).toBe(5000);
    } finally {
      db.close();
    }
  });

  it("migrates existing SQLite V1 data to V2, dropping budgets_unique_live while preserving rows (ADR-0013)", async () => {
    const db = createInMemoryDb();
    try {
      await db.execAsync(`${SCHEMA_V1}\nPRAGMA user_version = 1;`);

      const walletId = "01950000-0000-7000-8000-0000000000a1";
      const catId = "01950000-0000-7000-8000-0000000000c1";
      const txId = "01950000-0000-7000-8000-0000000000d1";
      const budgetHighId = "01950000-0000-7000-8000-0000000000b2";
      const budgetLowId = "01950000-0000-7000-8000-0000000000b1";

      await db.runAsync(
        `INSERT INTO wallets (id, name, currency, opening_balance_minor, archived, field_clock, created_at, updated_at, deleted_at, server_version)
         VALUES (?, 'Ví V1', 'VND', 500000, 0, '{}', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', NULL, 1)`,
        walletId,
      );
      await db.runAsync(
        `INSERT INTO categories (id, parent_id, name, type, icon, color, field_clock, created_at, updated_at, deleted_at, server_version)
         VALUES (?, NULL, 'Ăn uống', 'expense', NULL, '#E11D48', '{}', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', NULL, 2)`,
        catId,
      );
      await db.runAsync(
        `INSERT INTO transactions (id, wallet_id, to_wallet_id, category_id, type, amount_minor, occurred_at, occurred_local_date, note, field_clock, created_at, updated_at, deleted_at, server_version)
         VALUES (?, ?, NULL, ?, 'expense', 250000, '2026-12-05T03:00:00.000Z', '2026-12-05', 'Dữ liệu từ V1', '{}', '2026-12-05T03:00:00.000Z', '2026-12-05T03:00:00.000Z', NULL, 3)`,
        txId,
        walletId,
        catId,
      );
      await db.runAsync(
        `INSERT INTO budgets (id, category_id, period, limit_minor, field_clock, created_at, updated_at, deleted_at, server_version)
         VALUES (?, ?, '2026-12', 2000000, '{}', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', NULL, 4)`,
        budgetHighId,
        catId,
      );

      // Ở V1, budgets_unique_live chặn thêm bản ghi trùng (category_id, period)
      await expect(
        db.runAsync(
          `INSERT INTO budgets (id, category_id, period, limit_minor, field_clock, created_at, updated_at, deleted_at, server_version)
           VALUES (?, ?, '2026-12', 1000000, '{}', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z', NULL, 5)`,
          budgetLowId,
          catId,
        ),
      ).rejects.toThrow(/UNIQUE/i);

      await migrate(db);

      const ver = await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
      expect(ver?.user_version).toBe(2);

      const legacyIdx = await db.getFirstAsync<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'budgets_unique_live'",
      );
      expect(legacyIdx).toBeNull();

      // Bảo toàn toàn bộ dữ liệu V1 đã có và cho phép nạp bản ghi trùng để khử trùng lúc đọc
      await expect(
        db.runAsync(
          `INSERT INTO budgets (id, category_id, period, limit_minor, field_clock, created_at, updated_at, deleted_at, server_version)
           VALUES (?, ?, '2026-12', 1000000, '{}', '2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00.000Z', NULL, 5)`,
          budgetLowId,
          catId,
        ),
      ).resolves.toBeDefined();

      const progress = await listBudgetProgress(db, "2026-12");
      expect(progress).toHaveLength(1);
      expect(progress[0]).toMatchObject({
        id: budgetLowId,
        limit_minor: 1_000_000,
        spent_minor: 250_000,
      });
    } finally {
      db.close();
    }
  });
});
