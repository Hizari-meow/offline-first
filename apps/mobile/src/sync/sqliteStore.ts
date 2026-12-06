import {
  HybridLogicalClock,
  MERGEABLE_FIELDS,
  type EntityName,
  type OutboxOp,
  type PulledChange,
  type SyncRecord,
} from "sync-core";
import { uuidv7 } from "uuidv7";
import { emitDbChanges } from "../db/events";
import { readRecord, writeRecord } from "../db/records";
import type { DbClient } from "../db/types";
import { applyPullBatch, getCursor, isPushAllowed } from "./sync-state";
import type { FailedOutboxItem, SyncStore } from "./types";

function summarizeFailedRecord(entity: EntityName, payload: Record<string, unknown>): string {
  if (entity === "wallet") return `Ví: ${String(payload.name ?? payload.id)}`;
  if (entity === "category") return `Danh mục: ${String(payload.name ?? payload.id)}`;
  if (entity === "budget") return `Ngân sách: ${String(payload.period ?? payload.id)}`;
  return `Giao dịch: ${String(payload.amount_minor ?? "")} (${String(payload.occurred_local_date ?? "")})`;
}

export function createSqliteSyncStore(
  db: DbClient,
  clock: HybridLogicalClock,
  now: () => number = Date.now,
): SyncStore {
  return {
    async takePendingOps(limit: number): Promise<OutboxOp[]> {
      let result: OutboxOp[] = [];
      await db.withExclusiveTransactionAsync(async (txn) => {
        const rows = await txn.getAllAsync<{
          op_id: string;
          entity: EntityName;
          payload: string;
        }>(
          `SELECT op_id, entity, payload
           FROM outbox
           WHERE status = 'pending'
           ORDER BY
             CASE entity
               WHEN 'wallet' THEN 0
               WHEN 'category' THEN 1
               WHEN 'budget' THEN 2
               ELSE 3
             END ASC,
             created_at ASC
           LIMIT ?`,
          limit,
        );

        for (const r of rows) {
          await txn.runAsync(
            `UPDATE outbox SET status = 'sending', attempts = attempts + 1 WHERE op_id = ?`,
            r.op_id,
          );
        }

        result = rows.map((r) => ({
          opId: r.op_id,
          entity: r.entity,
          payload: JSON.parse(r.payload) as SyncRecord,
        }));
      });
      return result;
    },

    async markApplied(opIds: string[]): Promise<void> {
      if (opIds.length === 0) return;
      await db.withExclusiveTransactionAsync(async (txn) => {
        for (const id of opIds) {
          await txn.runAsync(`DELETE FROM outbox WHERE op_id = ?`, id);
        }
      });
    },

    async markFailed(opId: string, reason: string): Promise<void> {
      await db.runAsync(
        `UPDATE outbox SET status = 'failed', last_error = ? WHERE op_id = ?`,
        reason,
        opId,
      );
      emitDbChanges(["wallet", "category", "transaction", "budget"]);
    },

    async releaseSending(): Promise<void> {
      await db.withExclusiveTransactionAsync(async (txn) => {
        // ADR-0004: nếu cùng (entity, entity_id) có cả 'sending' và 'pending' mới tạo trong lúc gửi,
        // giữ dòng 'pending' (payload + op_id mới hơn) nhưng bảo toàn created_at nhỏ nhất.
        const sendingRows = await txn.getAllAsync<{
          op_id: string;
          entity: EntityName;
          entity_id: string;
          created_at: number;
        }>(`SELECT op_id, entity, entity_id, created_at FROM outbox WHERE status = 'sending'`);

        for (const sending of sendingRows) {
          const newerPending = await txn.getFirstAsync<{
            op_id: string;
            created_at: number;
          }>(
            `SELECT op_id, created_at
             FROM outbox
             WHERE entity = ? AND entity_id = ? AND status = 'pending'
             LIMIT 1`,
            sending.entity,
            sending.entity_id,
          );

          if (newerPending) {
            const minCreatedAt = Math.min(sending.created_at, newerPending.created_at);
            await txn.runAsync(
              `UPDATE outbox SET created_at = ? WHERE op_id = ?`,
              minCreatedAt,
              newerPending.op_id,
            );
            await txn.runAsync(`DELETE FROM outbox WHERE op_id = ?`, sending.op_id);
          } else {
            await txn.runAsync(
              `UPDATE outbox SET status = 'pending' WHERE op_id = ?`,
              sending.op_id,
            );
          }
        }
      });
    },

    getCursor(): Promise<number> {
      return getCursor(db);
    },

    isPushAllowed(): Promise<boolean> {
      return isPushAllowed(db, now());
    },

    async applyPull(changes: PulledChange[], nextCursor: number): Promise<void> {
      await applyPullBatch(db, clock, changes, nextCursor, (drift) => {
        console.warn("[sync] Skipped record with HLC >24h ahead during pull", {
          recordId: drift.recordId,
          field: drift.field,
          hlc: drift.hlc,
        });
      });
    },

    async listFailedOutboxItems(): Promise<FailedOutboxItem[]> {
      const rows = await db.getAllAsync<{
        op_id: string;
        entity: EntityName;
        entity_id: string;
        payload: string;
        last_error: string | null;
        attempts: number;
        created_at: number;
      }>(
        `SELECT op_id, entity, entity_id, payload, last_error, attempts, created_at
         FROM outbox
         WHERE status = 'failed'
         ORDER BY created_at DESC`,
      );
      return rows.map((r) => ({
        opId: r.op_id,
        entity: r.entity,
        entityId: r.entity_id,
        lastError: r.last_error ?? "REJECTED",
        attempts: r.attempts,
        createdAt: r.created_at,
        summary: summarizeFailedRecord(r.entity, JSON.parse(r.payload) as Record<string, unknown>),
      }));
    },

    async retryFailedOp(opId: string): Promise<string> {
      const newOpId = uuidv7();
      let retriedEntity: EntityName | null = null;
      await db.withExclusiveTransactionAsync(async (txn) => {
        const row = await txn.getFirstAsync<{
          op_id: string;
          entity: EntityName;
          entity_id: string;
          payload: string;
        }>(
          `SELECT op_id, entity, entity_id, payload FROM outbox WHERE op_id = ? AND status = 'failed'`,
          opId,
        );
        if (!row) {
          throw new Error("Không tìm thấy mục lỗi để thử lại");
        }
        retriedEntity = row.entity;

        const baseRec =
          (await readRecord(txn, row.entity, row.entity_id)) ??
          (JSON.parse(row.payload) as SyncRecord);
        const ts = clock.tick();
        const nextFieldClock = { ...baseRec.field_clock };
        for (const f of MERGEABLE_FIELDS[row.entity]) {
          nextFieldClock[f] = ts;
        }
        const refreshed: SyncRecord = {
          ...baseRec,
          updated_at: new Date(now()).toISOString(),
          field_clock: nextFieldClock,
        };

        await writeRecord(txn, row.entity, refreshed);
        await txn.runAsync(`UPDATE sync_state SET value = ? WHERE key = 'hlc'`, clock.snapshot());
        await txn.runAsync(
          `UPDATE outbox
           SET op_id = ?, payload = ?, status = 'pending', last_error = NULL
           WHERE op_id = ?`,
          newOpId,
          JSON.stringify(refreshed),
          opId,
        );
      });

      if (retriedEntity) emitDbChanges([retriedEntity]);
      return newOpId;
    },

    async discardFailedOp(opId: string): Promise<void> {
      await db.runAsync(`DELETE FROM outbox WHERE op_id = ? AND status = 'failed'`, opId);
      emitDbChanges(["wallet", "category", "transaction", "budget"]);
    },
  };
}
