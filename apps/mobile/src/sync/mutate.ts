import { MERGEABLE_FIELDS, type EntityName, type SyncRecord } from "sync-core";
import { uuidv7 } from "uuidv7";
import { emitDbChanges } from "../db/events";
import { readRecord, restoreSuppressedBudgetIfFree, writeRecord } from "../db/records";
import type { DbClient, DbExecutor } from "../db/types";
import { SEED_CREATED_AT, SEED_HLC } from "../domain";
import type { ClockPort } from "./clock";

export type MutationOrigin = "user" | "seed" | "cascade";

type LocalMutationListener = () => void;
const mutationListeners = new Set<LocalMutationListener>();

export function subscribeLocalMutations(listener: LocalMutationListener): () => void {
  mutationListeners.add(listener);
  return () => {
    mutationListeners.delete(listener);
  };
}

export interface MutateBatchItem {
  entity: EntityName;
  patch: Record<string, unknown> & { id?: string };
  remove?: boolean;
  origin?: MutationOrigin;
}

const DEFAULT_FIELDS: Record<EntityName, Record<string, unknown>> = {
  wallet: {
    name: "",
    currency: "VND",
    opening_balance_minor: 0,
    archived: false,
  },
  category: {
    name: "",
    type: "expense",
    icon: null,
    color: null,
    parent_id: null,
  },
  transaction: {
    wallet_id: "",
    to_wallet_id: null,
    category_id: null,
    type: "expense",
    amount_minor: 0,
    occurred_at: "",
    occurred_local_date: "",
    note: null,
  },
  budget: {
    category_id: "",
    period: "",
    limit_minor: 0,
  },
};

async function applyMutationInTxn(
  txn: DbExecutor,
  clock: ClockPort,
  item: MutateBatchItem,
  nowMs: number,
  nowIso: string,
): Promise<{ id: string; touchedUserMutation: boolean; touchedClock: boolean }> {
  const origin = item.origin ?? "user";
  const id = item.patch.id ?? uuidv7();
  const existing = await readRecord(txn, item.entity, id);

  // ADR-0006: seed mặc định giữ nguyên bản nếu đã tồn tại (kể cả khi user đã sửa/xóa)
  if (origin === "seed" && existing) {
    return { id, touchedUserMutation: false, touchedClock: false };
  }

  const ts = origin === "seed" ? SEED_HLC : clock.tick();
  const stampIso = origin === "seed" ? SEED_CREATED_AT : nowIso;

  const next: SyncRecord = existing
    ? { ...existing, field_clock: { ...existing.field_clock } }
    : {
        id,
        deleted_at: null,
        field_clock: {},
        created_at: stampIso,
        updated_at: stampIso,
      };

  const defaults = DEFAULT_FIELDS[item.entity];
  for (const field of MERGEABLE_FIELDS[item.entity]) {
    if (!existing) {
      const value =
        field in item.patch && item.patch[field] !== undefined
          ? item.patch[field]
          : defaults[field];
      next[field] = value ?? null;
      next.field_clock[field] = ts;
    } else if (
      field in item.patch &&
      item.patch[field] !== undefined &&
      item.patch[field] !== next[field]
    ) {
      next[field] = item.patch[field];
      next.field_clock[field] = ts;
    }
  }

  if (item.remove) {
    next.deleted_at = stampIso;
  }
  next.updated_at = stampIso;

  await writeRecord(txn, item.entity, next);
  if (item.entity === "budget" && next.deleted_at !== null) {
    await restoreSuppressedBudgetIfFree(txn, String(next.category_id), String(next.period));
  }

  // ADR-0004: giữ nguyên created_at nếu đã có dòng 'pending'; tuyệt đối không đụng dòng 'sending'
  const pending = await txn.getFirstAsync<{ op_id: string }>(
    `SELECT op_id FROM outbox WHERE entity = ? AND entity_id = ? AND status = 'pending' LIMIT 1`,
    item.entity,
    id,
  );
  const newOpId = uuidv7();
  const serializedPayload = JSON.stringify(next);

  if (pending) {
    await txn.runAsync(
      `UPDATE outbox SET op_id = ?, payload = ? WHERE op_id = ?`,
      newOpId,
      serializedPayload,
      pending.op_id,
    );
  } else {
    await txn.runAsync(
      `INSERT INTO outbox (op_id, entity, entity_id, payload, created_at, attempts, status)
       VALUES (?, ?, ?, ?, ?, 0, 'pending')`,
      newOpId,
      item.entity,
      id,
      serializedPayload,
      nowMs,
    );
  }

  return {
    id,
    touchedUserMutation: origin === "user",
    touchedClock: origin !== "seed",
  };
}

export async function mutateBatch(
  db: DbClient,
  clock: ClockPort,
  items: readonly MutateBatchItem[],
): Promise<string[]> {
  if (items.length === 0) return [];
  const ids: string[] = [];
  const touchedEntities = new Set<EntityName>();
  let anyClockTouched = false;

  await db.withExclusiveTransactionAsync(async (txn) => {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    let anyUserMutation = false;

    for (const item of items) {
      const res = await applyMutationInTxn(txn, clock, item, nowMs, nowIso);
      ids.push(res.id);
      touchedEntities.add(item.entity);
      if (res.touchedUserMutation) anyUserMutation = true;
      if (res.touchedClock) anyClockTouched = true;
    }

    if (anyClockTouched) {
      await txn.runAsync(
        `INSERT INTO sync_state (key, value) VALUES ('hlc', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
        clock.snapshot(),
      );
    }

    if (anyUserMutation) {
      await txn.runAsync(
        `INSERT INTO sync_state (key, value) VALUES ('has_user_mutations', '1')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      );
    }
  });

  emitDbChanges(Array.from(touchedEntities));
  if (anyClockTouched) {
    for (const listener of mutationListeners) {
      listener();
    }
  }
  return ids;
}

export async function mutate(
  db: DbClient,
  clock: ClockPort,
  entity: EntityName,
  patch: Record<string, unknown> & { id?: string },
  opts: { remove?: boolean; origin?: MutationOrigin } = {},
): Promise<string> {
  const [id] = await mutateBatch(db, clock, [
    {
      entity,
      patch,
      remove: opts.remove,
      origin: opts.origin,
    },
  ]);
  if (!id) {
    throw new Error("Không tạo được bản ghi");
  }
  return id;
}
