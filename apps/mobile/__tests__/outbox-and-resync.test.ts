import {
  HybridLogicalClock,
  MAX_DRIFT_MS,
  formatHlc,
  outboxOpSchema,
  recordSchemas,
  type DriftWarning,
  type EntityName,
  type PulledChange,
} from "sync-core";
import { migrate } from "../src/db/migrations";
import { readRecord } from "../src/db/records";
import { seedDefaults } from "../src/db/seed";
import { saveCategory } from "../src/features/categories/actions";
import { saveTransaction } from "../src/features/transactions/actions";
import { saveWallet } from "../src/features/wallets/actions";
import { upsertBudget } from "../src/features/budgets/actions";
import { createClock } from "../src/sync/clock";
import { mutate } from "../src/sync/mutate";
import {
  applyPullBatch,
  fullResync,
  getCursor,
  isPushAllowed,
  reconcileClockDriftState,
} from "../src/sync/sync-state";
import { createInMemoryDb } from "./helpers/in-memory-sqlite";

const BASE_MS = 1_765_000_000_000;

describe("Outbox -> sync-core schema contract & ADR-0008 clock drift / fullResync", () => {
  it("validates every outbox payload across all 4 entities with sync-core recordSchemas and outboxOpSchema", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      await seedDefaults(db);

      const clock = createClock("01950000-0000-7000-8000-000000000099", () => BASE_MS);
      const ctx = { db, clock };

      const walletId = await saveWallet(
        { name: "Ngân hàng", currency: "VND", opening_balance_minor: 1_000_000 },
        ctx,
      );
      const secondWalletId = await saveWallet(
        { name: "Tiết kiệm", currency: "VND", opening_balance_minor: 500_000 },
        ctx,
      );
      const categoryId = await saveCategory(
        { name: "Khác", type: "expense", parent_id: null, icon: "tag", color: "#111111" },
        ctx,
      );
      await upsertBudget(
        { category_id: categoryId, period: "2026-12", limit_minor: 2_000_000 },
        ctx,
      );
      await saveTransaction(
        {
          wallet_id: walletId,
          to_wallet_id: null,
          category_id: categoryId,
          type: "expense",
          amount_minor: 65_000,
          occurred_at: "2026-12-06T03:30:00.000Z",
          occurred_local_date: "2026-12-06",
          note: "Bún chả",
        },
        ctx,
      );
      await saveTransaction(
        {
          wallet_id: walletId,
          to_wallet_id: secondWalletId,
          category_id: null,
          type: "transfer",
          amount_minor: 200_000,
          occurred_at: "2026-12-06T04:00:00.000Z",
          occurred_local_date: "2026-12-06",
          note: "Chuyển nội bộ",
        },
        ctx,
      );

      const outboxRows = await db.getAllAsync<{
        op_id: string;
        entity: EntityName;
        payload: string;
      }>("SELECT op_id, entity, payload FROM outbox ORDER BY created_at ASC");

      const seenEntities = new Set<EntityName>();
      for (const row of outboxRows) {
        const parsedPayload: unknown = JSON.parse(row.payload);
        expect(() => recordSchemas[row.entity].parse(parsedPayload)).not.toThrow();
        expect(() =>
          outboxOpSchema.parse({
            opId: row.op_id,
            entity: row.entity,
            payload: parsedPayload,
          }),
        ).not.toThrow();
        seenEntities.add(row.entity);
      }

      expect(seenEntities).toEqual(new Set(["wallet", "category", "budget", "transaction"]));
    } finally {
      db.close();
    }
  });

  it("ADR-0008: persists clock drift flag, pauses push while keeping outbox, records min skipped_from_version, and auto-rewinds cursor when clock recovers", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      let deviceNow = BASE_MS;
      const clock = new HybridLogicalClock("01950000-0000-7000-8000-000000000011", () => deviceNow);

      // Tạo 1 mutation local trong outbox để chứng minh push tạm dừng nhưng outbox không bị mất
      const localWalletId = await mutate(
        db,
        clock,
        "wallet",
        { name: "Ví local", currency: "VND", opening_balance_minor: 0, archived: false },
        { origin: "user" },
      );
      expect(localWalletId).toBeTruthy();

      const driftedRemoteWallHigh = BASE_MS + MAX_DRIFT_MS + 10_000;
      const driftedRemoteWallHigher = BASE_MS + MAX_DRIFT_MS + 30_000;
      const driftedHlc1 = formatHlc({
        wall: driftedRemoteWallHigh,
        counter: 0,
        nodeId: "other-device",
      });
      const driftedHlc2 = formatHlc({
        wall: driftedRemoteWallHigher,
        counter: 0,
        nodeId: "other-device",
      });
      const validHlc = formatHlc({
        wall: BASE_MS + 1_000,
        counter: 0,
        nodeId: "other-device",
      });

      const changes: PulledChange[] = [
        {
          entity: "wallet",
          record: {
            id: "01950000-0000-7000-8000-000000000201",
            name: "Drifted v15",
            currency: "VND",
            opening_balance_minor: 0,
            archived: false,
            created_at: "2026-12-06T00:00:00.000Z",
            updated_at: "2026-12-06T00:00:00.000Z",
            deleted_at: null,
            field_clock: { name: driftedHlc2 },
            server_version: 15,
          },
        },
        {
          entity: "wallet",
          record: {
            id: "01950000-0000-7000-8000-000000000202",
            name: "Valid v12",
            currency: "VND",
            opening_balance_minor: 1000,
            archived: false,
            created_at: "2026-12-06T00:00:00.000Z",
            updated_at: "2026-12-06T00:00:00.000Z",
            deleted_at: null,
            field_clock: { name: validHlc },
            server_version: 12,
          },
        },
        {
          entity: "wallet",
          record: {
            id: "01950000-0000-7000-8000-000000000203",
            name: "Drifted v9",
            currency: "VND",
            opening_balance_minor: 0,
            archived: false,
            created_at: "2026-12-06T00:00:00.000Z",
            updated_at: "2026-12-06T00:00:00.000Z",
            deleted_at: null,
            field_clock: { name: driftedHlc1 },
            server_version: 9,
          },
        },
      ];

      const warnings: DriftWarning[] = [];
      const summary = await applyPullBatch(db, clock, changes, 15, (w) => warnings.push(w));

      expect(summary).toEqual({ applied: 1, skippedDrift: 2 });
      expect(warnings).toHaveLength(2);
      expect(await getCursor(db)).toBe(15);
      expect(await readRecord(db, "wallet", "01950000-0000-7000-8000-000000000202")).not.toBeNull();
      expect(await readRecord(db, "wallet", "01950000-0000-7000-8000-000000000203")).toBeNull();

      // Khi máy vẫn chậm giờ: push bị tạm dừng và outbox vẫn còn nguyên
      expect(await isPushAllowed(db, deviceNow)).toBe(false);
      const skippedRow = await db.getFirstAsync<{ value: string }>(
        "SELECT value FROM sync_state WHERE key = 'skipped_from_version'",
      );
      expect(skippedRow?.value).toBe("9");
      const outboxCount = await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM outbox");
      expect(outboxCount?.n).toBe(1);

      // Khi giờ máy trở lại bình thường (vượt qua mốc drift_max_remote_wall - MAX_DRIFT_MS)
      deviceNow = driftedRemoteWallHigher - MAX_DRIFT_MS;
      const recovery = await reconcileClockDriftState(db, deviceNow);
      expect(recovery).toEqual({ pushAllowed: true, rewoundToCursor: 8 });
      expect(await getCursor(db)).toBe(8);
      expect(await isPushAllowed(db, deviceNow)).toBe(true);

      // Lần pull lại từ mốc 8 -> cả v9 và v15 đều áp dụng thành công
      const replay = await applyPullBatch(db, clock, [changes[2]!, changes[0]!], 15, (w) =>
        warnings.push(w),
      );
      expect(replay).toEqual({ applied: 2, skippedDrift: 0 });
      expect(await readRecord(db, "wallet", "01950000-0000-7000-8000-000000000203")).not.toBeNull();
      expect(await readRecord(db, "wallet", "01950000-0000-7000-8000-000000000201")).not.toBeNull();
    } finally {
      db.close();
    }
  });

  it("ADR-0008: fullResync only resets cursor to 0 and preserves all pending outbox items", async () => {
    const db = createInMemoryDb();
    try {
      await migrate(db);
      const clock = createClock("01950000-0000-7000-8000-000000000022", () => BASE_MS);
      await mutate(
        db,
        clock,
        "wallet",
        { name: "Chưa đẩy", currency: "VND", opening_balance_minor: 500, archived: false },
        { origin: "user" },
      );

      await db.runAsync(
        `INSERT INTO sync_state (key, value) VALUES ('cursor', '42'), ('skipped_from_version', '17')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      );

      await fullResync(db);

      expect(await getCursor(db)).toBe(0);
      const skippedAfter = await db.getFirstAsync<{ value: string }>(
        "SELECT value FROM sync_state WHERE key = 'skipped_from_version'",
      );
      expect(skippedAfter).toBeNull();

      const outboxAfter = await db.getAllAsync<{ op_id: string }>("SELECT op_id FROM outbox");
      expect(outboxAfter).toHaveLength(1);
    } finally {
      db.close();
    }
  });
});
