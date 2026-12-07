import {
  ENTITY_NAMES,
  HybridLogicalClock,
  MERGEABLE_FIELDS,
  assertClocksSane,
  mergeRecord,
  recordSchemas,
  type EntityName,
  type PullResponse,
  type PulledChange,
  type PushRequest,
  type PushResponse,
  type PushResultItem,
  type SyncRecord,
} from "sync-core";
import { migrate } from "../../src/db/migrations";
import { TABLE_BY_ENTITY, readRecord } from "../../src/db/records";
import type { DbClient } from "../../src/db/types";
import { SyncEngine, type SyncStatus } from "../../src/sync/engine";
import { RetryableError } from "../../src/sync/httpApi";
import { createSqliteSyncStore } from "../../src/sync/sqliteStore";
import type { SyncApi } from "../../src/sync/types";
import { createInMemoryDb } from "./in-memory-sqlite";

const ENTITY_ORDER: Readonly<Record<EntityName, number>> = {
  wallet: 0,
  category: 1,
  budget: 2,
  transaction: 3,
};

export type NormalizedTableDump = Record<EntityName, Record<string, unknown>[]>;

function normalizeRecordForCompare(
  entity: EntityName,
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: String(raw.id),
    created_at: String(raw.created_at),
    updated_at: String(raw.updated_at),
    deleted_at:
      raw.deleted_at === null || raw.deleted_at === undefined ? null : String(raw.deleted_at),
    field_clock:
      typeof raw.field_clock === "string"
        ? JSON.parse(raw.field_clock)
        : { ...(raw.field_clock as Record<string, string>) },
  };
  for (const field of MERGEABLE_FIELDS[entity]) {
    const val = raw[field];
    if (entity === "wallet" && field === "archived") {
      out[field] = Boolean(val);
    } else if (val === undefined || val === null) {
      out[field] = null;
    } else {
      out[field] = val;
    }
  }
  return out;
}

export async function dumpNormalizedDbState(db: DbClient): Promise<NormalizedTableDump> {
  const dump: Partial<NormalizedTableDump> = {};
  for (const entity of ENTITY_NAMES) {
    const rows = await db.getAllAsync<Record<string, unknown>>(
      `SELECT * FROM ${TABLE_BY_ENTITY[entity]} ORDER BY id ASC`,
    );
    dump[entity] = rows.map((row) => normalizeRecordForCompare(entity, row));
  }
  return dump as NormalizedTableDump;
}

export interface ReferenceSyncServer {
  lastVersion: () => number;
  push: (req: PushRequest) => PushResponse;
  pull: (params: { since: number; limit: number }) => PullResponse;
  dumpNormalizedState: () => NormalizedTableDump;
  getRecord: (entity: EntityName, id: string) => (SyncRecord & { server_version: number }) | null;
}

export function createReferenceSyncServer(
  getServerNow: () => number = Date.now,
): ReferenceSyncServer {
  let version = 0;
  const store: Record<EntityName, Map<string, SyncRecord & { server_version: number }>> = {
    wallet: new Map(),
    category: new Map(),
    budget: new Map(),
    transaction: new Map(),
  };
  const processedOps = new Map<string, PushResultItem>();

  function assertReferencesExist(entity: EntityName, rec: SyncRecord): void {
    if (entity === "budget") {
      const catId = String(rec.category_id);
      if (!store.category.has(catId)) {
        throw new Error("FORBIDDEN_REFERENCE:budget.category_id");
      }
    }
    if (entity === "transaction") {
      if (!store.wallet.has(String(rec.wallet_id))) {
        throw new Error("FORBIDDEN_REFERENCE:transaction.wallet_id");
      }
      if (rec.to_wallet_id && !store.wallet.has(String(rec.to_wallet_id))) {
        throw new Error("FORBIDDEN_REFERENCE:transaction.to_wallet_id");
      }
      if (rec.category_id && !store.category.has(String(rec.category_id))) {
        throw new Error("FORBIDDEN_REFERENCE:transaction.category_id");
      }
    }
  }

  function findConflictingLiveBudget(
    categoryId: string,
    period: string,
    excludeId: string,
  ): (SyncRecord & { server_version: number }) | null {
    for (const rec of store.budget.values()) {
      if (
        rec.deleted_at === null &&
        String(rec.category_id) === categoryId &&
        String(rec.period) === period &&
        rec.id !== excludeId
      ) {
        return rec;
      }
    }
    return null;
  }

  return {
    lastVersion: () => version,

    getRecord(entity, id) {
      return store[entity].get(id) ?? null;
    },

    push(req: PushRequest): PushResponse {
      const ordered = req.ops
        .map((op, index) => ({ op, index }))
        .sort((a, b) => ENTITY_ORDER[a.op.entity] - ENTITY_ORDER[b.op.entity] || a.index - b.index);

      const results = new Array<PushResultItem>(req.ops.length);
      const serverNow = getServerNow();

      for (const { op, index } of ordered) {
        const prev = processedOps.get(op.opId);
        if (prev) {
          results[index] = prev;
          continue;
        }

        let resItem: PushResultItem;
        try {
          const parsed = recordSchemas[op.entity].parse(op.payload);
          assertClocksSane(parsed, serverNow);
          assertReferencesExist(op.entity, parsed);

          const existing = store[op.entity].get(parsed.id) ?? null;
          const merged = mergeRecord(op.entity, existing, parsed);

          if (op.entity === "budget" && merged.deleted_at === null) {
            const conflict = findConflictingLiveBudget(
              String(merged.category_id),
              String(merged.period),
              merged.id,
            );
            if (conflict) {
              const conflictIso =
                merged.updated_at > conflict.updated_at ? merged.updated_at : conflict.updated_at;
              if (merged.id < conflict.id) {
                version += 1;
                store.budget.set(conflict.id, {
                  ...conflict,
                  deleted_at: conflictIso,
                  updated_at: conflictIso,
                  server_version: version,
                });
              } else {
                merged.deleted_at = conflictIso;
                merged.updated_at = conflictIso;
              }
            }
          }

          version += 1;
          store[op.entity].set(merged.id, { ...merged, server_version: version });
          resItem = { opId: op.opId, status: "applied", serverVersion: version };
        } catch (err) {
          resItem = {
            opId: op.opId,
            status: "rejected",
            reason: err instanceof Error ? err.message : String(err),
          };
        }

        processedOps.set(op.opId, resItem);
        results[index] = resItem;
      }

      return { results };
    },

    pull({ since, limit }: { since: number; limit: number }): PullResponse {
      const safeLimit = Math.min(Math.max(1, limit), 500);
      const all: (PulledChange & { server_version: number })[] = [];
      for (const entity of ENTITY_NAMES) {
        for (const rec of store[entity].values()) {
          if (rec.server_version > since) {
            all.push({ entity, record: rec, server_version: rec.server_version });
          }
        }
      }
      all.sort((a, b) => a.server_version - b.server_version);
      const hasMore = all.length > safeLimit;
      const slice = hasMore ? all.slice(0, safeLimit) : all;
      const nextCursor = slice.length > 0 ? slice[slice.length - 1]!.server_version : since;
      return {
        changes: slice.map(({ entity, record }) => ({ entity, record })),
        nextCursor,
        hasMore,
      };
    },

    dumpNormalizedState(): NormalizedTableDump {
      const out: Partial<NormalizedTableDump> = {};
      for (const entity of ENTITY_NAMES) {
        const list = Array.from(store[entity].values())
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
          .map((rec) => normalizeRecordForCompare(entity, rec));
        out[entity] = list;
      }
      return out as NormalizedTableDump;
    },
  };
}

export interface SimulatedDevice {
  deviceId: string;
  db: DbClient & { close(): void };
  clock: HybridLogicalClock;
  store: ReturnType<typeof createSqliteSyncStore>;
  engine: SyncEngine;
  statuses: SyncStatus[];
  setOnline: (online: boolean) => void;
  setNowOffsetMs: (offsetMs: number) => void;
  setBaseNowMs: (baseMs: number) => void;
  failNextPushBeforeServer: () => void;
  dropNextPushResponseAfterCommit: () => void;
  clearFaults: () => void;
  readLocal: (entity: EntityName, id: string) => Promise<SyncRecord | null>;
  dumpNormalizedState: () => Promise<NormalizedTableDump>;
  close: () => void;
}

export async function createSimulatedDevice(
  server: ReferenceSyncServer,
  opts: {
    deviceId: string;
    baseNowMs: number;
    offsetMs?: number;
    pushBatchSize?: number;
    pullPageSize?: number;
  },
): Promise<SimulatedDevice> {
  const db = createInMemoryDb();
  await migrate(db);

  let baseNowMs = opts.baseNowMs;
  let offsetMs = opts.offsetMs ?? 0;
  const now = () => baseNowMs + offsetMs;
  const clock = new HybridLogicalClock(opts.deviceId, now);

  let online = true;
  let failBeforeServer = false;
  let dropAfterCommit = false;
  const statuses: SyncStatus[] = [];

  const api: SyncApi = {
    async push(req) {
      if (failBeforeServer) {
        failBeforeServer = false;
        throw new RetryableError("Simulated network outage before /sync/push reached server");
      }
      const res = server.push(req);
      if (dropAfterCommit) {
        dropAfterCommit = false;
        throw new RetryableError("Simulated response drop after server committed /sync/push");
      }
      return res;
    },
    async pull(params) {
      return server.pull(params);
    },
  };

  const store = createSqliteSyncStore(db, clock, now);
  const engine = new SyncEngine({
    api,
    store,
    deviceId: opts.deviceId,
    isOnline: async () => online,
    onStatus: (s) => statuses.push(s),
    pushBatchSize: opts.pushBatchSize ?? 10,
    pullPageSize: opts.pullPageSize ?? 10,
  });
  await engine.init();

  return {
    deviceId: opts.deviceId,
    db,
    clock,
    store,
    engine,
    statuses,
    setOnline: (v) => {
      online = v;
    },
    setNowOffsetMs: (v) => {
      offsetMs = v;
    },
    setBaseNowMs: (v) => {
      baseNowMs = v;
    },
    failNextPushBeforeServer: () => {
      failBeforeServer = true;
    },
    dropNextPushResponseAfterCommit: () => {
      dropAfterCommit = true;
    },
    clearFaults: () => {
      failBeforeServer = false;
      dropAfterCommit = false;
    },
    readLocal: (entity, id) => readRecord(db, entity, id),
    dumpNormalizedState: () => dumpNormalizedDbState(db),
    close: () => {
      engine.dispose();
      db.close();
    },
  };
}
