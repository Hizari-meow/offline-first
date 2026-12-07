import { ENTITY_NAMES, type EntityName, type PullResponse } from "sync-core";
import { uuidv7 } from "uuidv7";
import { emitDbChanges } from "../db/events";
import { TABLE_BY_ENTITY, readRecord } from "../db/records";
import { seedDefaults } from "../db/seed";
import type { DbClient, DbExecutor } from "../db/types";

export type LoginPolicyOutcome = "ready" | "needs_choice";

export interface PullProbeApi {
  pull(params: { since: number; limit: number }): Promise<PullResponse>;
}

async function upsertSyncState(db: DbExecutor, key: string, value: string): Promise<void> {
  await db.runAsync(
    `INSERT INTO sync_state (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    key,
    value,
  );
}

/**
 * ADR-0006 & ADR-0010: Bảo đảm mọi bản ghi chưa đồng bộ (server_version IS NULL, gồm cả ví/danh mục seed UUID v5)
 * đều có mặt trong bảng outbox để đẩy lên server trước khi các giao dịch trỏ vào chúng được gửi đi.
 */
export async function ensureUnpushedRecordsInOutbox(db: DbClient): Promise<number> {
  let added = 0;
  await db.withExclusiveTransactionAsync(async (txn) => {
    const nowMs = Date.now();
    for (const entity of ENTITY_NAMES) {
      const table = TABLE_BY_ENTITY[entity];
      const rows = await txn.getAllAsync<{ id: string }>(
        `SELECT id FROM ${table} WHERE server_version IS NULL`,
      );
      for (const row of rows) {
        const existingOp = await txn.getFirstAsync<{ op_id: string }>(
          `SELECT op_id FROM outbox WHERE entity = ? AND entity_id = ? LIMIT 1`,
          entity,
          row.id,
        );
        if (existingOp) continue;

        const fullRec = await readRecord(txn, entity, row.id);
        if (!fullRec) continue;

        await txn.runAsync(
          `INSERT INTO outbox (op_id, entity, entity_id, payload, created_at, attempts, status)
           VALUES (?, ?, ?, ?, ?, 0, 'pending')`,
          uuidv7(),
          entity,
          row.id,
          JSON.stringify(fullRec),
          nowMs,
        );
        added += 1;
      }
    }
  });
  return added;
}

export async function clearLocalUserData(db: DbClient, reseed = true): Promise<void> {
  await db.withExclusiveTransactionAsync(async (txn) => {
    await txn.runAsync(`DELETE FROM transactions`);
    await txn.runAsync(`DELETE FROM budgets`);
    await txn.runAsync(`DELETE FROM categories`);
    await txn.runAsync(`DELETE FROM wallets`);
    await txn.runAsync(`DELETE FROM outbox`);
    await txn.runAsync(
      `DELETE FROM sync_state
       WHERE key IN (
         'cursor',
         'hlc',
         'owner_user_id',
         'has_user_mutations',
         'seed_v1_done',
         'clock_drift_active',
         'drift_max_remote_wall',
         'skipped_from_version'
       )`,
    );
  });

  if (reseed) {
    await seedDefaults(db);
  }
  emitDbChanges(["wallet", "category", "transaction", "budget"]);
}

export async function countUnsyncedOutboxOps(db: DbExecutor): Promise<number> {
  const row = await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM outbox`);
  return row?.n ?? 0;
}

export async function getOwnerUserId(db: DbExecutor): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    `SELECT value FROM sync_state WHERE key = 'owner_user_id'`,
  );
  return row ? row.value : null;
}

/**
 * ADR-0006: Phân nhánh xử lý dữ liệu local khi người dùng đăng nhập / đăng ký:
 * - Nếu owner_user_id hiện tại thuộc user khác -> dọn sạch trước khi nạp phiên mới.
 * - Nếu local chưa có user mutations -> xóa seed nháp để pull sạch từ server.
 * - Nếu local có user mutations và server còn trống -> tự động Adopt (+ bảo đảm seed vào outbox).
 * - Nếu cả 2 phía đều có dữ liệu -> trả "needs_choice" để UI hỏi Merge hay Discard.
 */
export async function evaluateLoginDataPolicy(
  db: DbClient,
  api: PullProbeApi,
  userId: string,
): Promise<LoginPolicyOutcome> {
  const currentOwner = await getOwnerUserId(db);
  if (currentOwner === userId) {
    await ensureUnpushedRecordsInOutbox(db);
    return "ready";
  }

  if (currentOwner && currentOwner !== userId) {
    await clearLocalUserData(db, false);
    await db.runAsync(
      `INSERT INTO sync_state (key, value) VALUES ('owner_user_id', ?), ('cursor', '0')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      userId,
    );
    return "ready";
  }

  const mutRow = await db.getFirstAsync<{ value: string }>(
    `SELECT value FROM sync_state WHERE key = 'has_user_mutations'`,
  );
  const hasUserMutations = mutRow?.value === "1";

  if (!hasUserMutations) {
    await clearLocalUserData(db, false);
    await db.withExclusiveTransactionAsync(async (txn) => {
      await upsertSyncState(txn, "owner_user_id", userId);
      await upsertSyncState(txn, "cursor", "0");
    });
    return "ready";
  }

  const probe = await api.pull({ since: 0, limit: 1 });
  const serverEmpty = probe.changes.length === 0 && probe.nextCursor === 0;
  if (serverEmpty) {
    await applyMergeChoice(db, userId);
    return "ready";
  }

  return "needs_choice";
}

export async function applyMergeChoice(db: DbClient, userId: string): Promise<void> {
  await ensureUnpushedRecordsInOutbox(db);
  await db.withExclusiveTransactionAsync(async (txn) => {
    await upsertSyncState(txn, "owner_user_id", userId);
  });
}

export async function applyDiscardChoice(db: DbClient, userId: string): Promise<void> {
  await clearLocalUserData(db, false);
  await db.withExclusiveTransactionAsync(async (txn) => {
    await upsertSyncState(txn, "owner_user_id", userId);
    await upsertSyncState(txn, "cursor", "0");
  });
}

export type OutboxEntitySummary = Record<EntityName, number>;
