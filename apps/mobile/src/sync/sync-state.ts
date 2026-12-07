import {
  HybridLogicalClock,
  MAX_DRIFT_MS,
  mergeRecord,
  parseHlc,
  tryReceiveRecordClocks,
  type DriftWarning,
  type EntityName,
  type PulledChange,
} from "sync-core";
import { emitDbChanges } from "../db/events";
import {
  TEMP_BUDGET_CONFLICT_TOMBSTONE,
  readRecord,
  restoreSuppressedBudgetIfFree,
  writeRecord,
} from "../db/records";
import type { DbClient, DbExecutor } from "../db/types";

const KEY_CURSOR = "cursor";
const KEY_HLC = "hlc";
const KEY_DRIFT_ACTIVE = "clock_drift_active";
const KEY_DRIFT_MAX_WALL = "drift_max_remote_wall";
const KEY_SKIPPED_FROM_VERSION = "skipped_from_version";

async function readSyncState(db: DbExecutor, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    `SELECT value FROM sync_state WHERE key = ?`,
    key,
  );
  return row ? row.value : null;
}

async function upsertSyncState(db: DbExecutor, key: string, value: string): Promise<void> {
  await db.runAsync(
    `INSERT INTO sync_state (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    key,
    value,
  );
}

export async function getCursor(db: DbExecutor): Promise<number> {
  const raw = await readSyncState(db, KEY_CURSOR);
  return raw ? Number(raw) : 0;
}

/**
 * Áp dụng 1 trang pull vào SQLite trong một exclusive transaction.
 * Tuân thủ ADR-0008 (Accepted): nếu một bản ghi có HLC lệch >24h so với giờ máy nhận,
 * bỏ qua bản ghi đó, log cảnh báo, bật cờ bền tạm dừng push và ghi skipped_from_version nhỏ nhất.
 */
export async function applyPullBatch(
  db: DbClient,
  clock: HybridLogicalClock,
  changes: readonly PulledChange[],
  nextCursor: number,
  onDrift?: (info: DriftWarning) => void,
): Promise<{ applied: number; skippedDrift: number }> {
  let applied = 0;
  let skippedDrift = 0;
  const touchedEntities = new Set<EntityName>();

  await db.withExclusiveTransactionAsync(async (txn) => {
    for (const ch of changes) {
      let driftInfo: DriftWarning | null = null;
      const accepted = tryReceiveRecordClocks(clock, ch.record, (info) => {
        driftInfo = info;
        onDrift?.(info);
      });

      if (!accepted) {
        skippedDrift += 1;
        await recordDriftInTxn(txn, ch.record.server_version, driftInfo);
        continue;
      }

      const rawLocal = await readRecord(txn, ch.entity, ch.record.id);
      const local =
        ch.entity === "budget" && rawLocal?.deleted_at === TEMP_BUDGET_CONFLICT_TOMBSTONE
          ? { ...rawLocal, deleted_at: null }
          : rawLocal;
      const merged = mergeRecord(ch.entity, local, ch.record);

      if (ch.entity === "budget" && merged.deleted_at === null) {
        const conflictRow = await txn.getFirstAsync<{ id: string }>(
          `SELECT id FROM budgets
           WHERE deleted_at IS NULL AND category_id = ? AND period = ? AND id != ?
           LIMIT 1`,
          String(merged.category_id),
          String(merged.period),
          merged.id,
        );
        if (conflictRow) {
          const conflictRec = await readRecord(txn, "budget", conflictRow.id);
          if (conflictRec) {
            // Tạm ẩn bản ghi thua khỏi partial unique index cục bộ mà không bịa updated_at mới
            // hay lấn át tombstone thật từ server (pickDeletedAt luôn ưu tiên mốc sớm hơn).
            if (merged.id < conflictRec.id) {
              await writeRecord(
                txn,
                "budget",
                { ...conflictRec, deleted_at: TEMP_BUDGET_CONFLICT_TOMBSTONE },
                undefined,
              );
            } else {
              merged.deleted_at = TEMP_BUDGET_CONFLICT_TOMBSTONE;
            }
          }
        }
      }

      await writeRecord(txn, ch.entity, merged, ch.record.server_version);
      if (
        ch.entity === "budget" &&
        merged.deleted_at !== null &&
        merged.deleted_at !== TEMP_BUDGET_CONFLICT_TOMBSTONE
      ) {
        await restoreSuppressedBudgetIfFree(txn, String(merged.category_id), String(merged.period));
      }
      touchedEntities.add(ch.entity);
      applied += 1;
    }

    await upsertSyncState(txn, KEY_CURSOR, String(nextCursor));
    await upsertSyncState(txn, KEY_HLC, clock.snapshot());
  });

  if (touchedEntities.size > 0) {
    emitDbChanges(Array.from(touchedEntities));
  }

  return { applied, skippedDrift };
}

async function recordDriftInTxn(
  txn: DbExecutor,
  serverVersion: number,
  driftInfo: DriftWarning | null,
): Promise<void> {
  await upsertSyncState(txn, KEY_DRIFT_ACTIVE, "1");

  const existingSkippedRaw = await readSyncState(txn, KEY_SKIPPED_FROM_VERSION);
  const existingSkipped = existingSkippedRaw ? Number(existingSkippedRaw) : null;
  const minVersion =
    existingSkipped !== null && Number.isFinite(existingSkipped)
      ? Math.min(existingSkipped, serverVersion)
      : serverVersion;
  await upsertSyncState(txn, KEY_SKIPPED_FROM_VERSION, String(minVersion));

  if (driftInfo) {
    const remoteWall = parseHlc(driftInfo.hlc).wall;
    const existingWallRaw = await readSyncState(txn, KEY_DRIFT_MAX_WALL);
    const existingWall = existingWallRaw ? Number(existingWallRaw) : 0;
    const maxWall = Math.max(existingWall, remoteWall);
    await upsertSyncState(txn, KEY_DRIFT_MAX_WALL, String(maxWall));
  }
}

/**
 * Đối chiếu đồng hồ hệ thống với mốc lệch đã ghi.
 * Khi đồng hồ hết lệch (>24h biến mất): tự gỡ cờ tạm dừng push và lùi cursor về skipped_from_version - 1.
 */
export async function reconcileClockDriftState(
  db: DbClient,
  nowMs: number = Date.now(),
): Promise<{ pushAllowed: boolean; rewoundToCursor: number | null }> {
  const active = await readSyncState(db, KEY_DRIFT_ACTIVE);
  if (active !== "1") {
    return { pushAllowed: true, rewoundToCursor: null };
  }

  const maxRemoteWallRaw = await readSyncState(db, KEY_DRIFT_MAX_WALL);
  const maxRemoteWall = maxRemoteWallRaw ? Number(maxRemoteWallRaw) : 0;
  if (maxRemoteWall - nowMs > MAX_DRIFT_MS) {
    return { pushAllowed: false, rewoundToCursor: null };
  }

  let rewoundToCursor: number | null = null;
  await db.withExclusiveTransactionAsync(async (txn) => {
    const skippedRaw = await readSyncState(txn, KEY_SKIPPED_FROM_VERSION);
    if (skippedRaw) {
      const skippedFrom = Number(skippedRaw);
      const currentCursor = await getCursor(txn);
      rewoundToCursor = Math.min(currentCursor, Math.max(0, skippedFrom - 1));
      await upsertSyncState(txn, KEY_CURSOR, String(rewoundToCursor));
    }
    await txn.runAsync(
      `DELETE FROM sync_state WHERE key IN (?, ?, ?)`,
      KEY_DRIFT_ACTIVE,
      KEY_DRIFT_MAX_WALL,
      KEY_SKIPPED_FROM_VERSION,
    );
  });

  return { pushAllowed: true, rewoundToCursor };
}

export async function isPushAllowed(db: DbClient, nowMs: number = Date.now()): Promise<boolean> {
  const { pushAllowed } = await reconcileClockDriftState(db, nowMs);
  return pushAllowed;
}

/**
 * ADR-0008 (Accepted): FULL_RESYNC chỉ đặt cursor = 0 và xóa dấu mốc skip,
 * TUYỆT ĐỐI KHÔNG xóa outbox hay dữ liệu local đang chờ đẩy.
 */
export async function fullResync(db: DbClient): Promise<void> {
  await db.withExclusiveTransactionAsync(async (txn) => {
    await upsertSyncState(txn, KEY_CURSOR, "0");
    await txn.runAsync(`DELETE FROM sync_state WHERE key = ?`, KEY_SKIPPED_FROM_VERSION);
  });
}
