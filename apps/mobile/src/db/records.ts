import { MERGEABLE_FIELDS, type EntityName, type SyncRecord } from "sync-core";
import { z } from "zod";
import type { DbExecutor, SqlParam } from "./types";

export const TABLE_BY_ENTITY: Readonly<Record<EntityName, string>> = {
  transaction: "transactions",
  wallet: "wallets",
  category: "categories",
  budget: "budgets",
};

const META_COLUMNS = ["id", "deleted_at", "field_clock", "created_at", "updated_at"] as const;

const fieldClockSchema = z.record(z.string(), z.string());

function columnsOf(entity: EntityName): readonly string[] {
  return [...META_COLUMNS, ...MERGEABLE_FIELDS[entity]];
}

function parseFieldClock(raw: unknown): Record<string, string> {
  const text = typeof raw === "string" ? raw : "{}";
  return fieldClockSchema.parse(JSON.parse(text));
}

function fromRow(entity: EntityName, row: Record<string, unknown>): SyncRecord {
  const parsed: SyncRecord = {
    ...(row as SyncRecord),
    id: String(row.id),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    deleted_at:
      row.deleted_at === null || row.deleted_at === undefined ? null : String(row.deleted_at),
    field_clock: parseFieldClock(row.field_clock),
  };

  if (entity === "wallet") {
    parsed.archived = Boolean(row.archived);
  }

  return parsed;
}

function toDbParam(entity: EntityName, column: string, value: unknown): SqlParam {
  if (column === "field_clock") {
    return JSON.stringify(value ?? {});
  }
  if (entity === "wallet" && column === "archived") {
    return value ? 1 : 0;
  }
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (typeof value === "string" || typeof value === "number") {
    return value;
  }
  return String(value);
}

export async function readRecord(
  db: DbExecutor,
  entity: EntityName,
  id: string,
): Promise<SyncRecord | null> {
  const table = TABLE_BY_ENTITY[entity];
  const row = await db.getFirstAsync<Record<string, unknown>>(
    `SELECT * FROM ${table} WHERE id = ?`,
    id,
  );
  return row ? fromRow(entity, row) : null;
}

export async function writeRecord(
  db: DbExecutor,
  entity: EntityName,
  record: SyncRecord,
  serverVersion?: number,
): Promise<void> {
  const table = TABLE_BY_ENTITY[entity];
  const cols = columnsOf(entity);
  const values = cols.map((c) => toDbParam(entity, c, record[c]));
  const assignments = cols.filter((c) => c !== "id").map((c) => `${c} = excluded.${c}`);

  const placeholders = cols.map(() => "?").join(", ");
  if (serverVersion !== undefined) {
    assignments.push("server_version = ?");
    values.push(serverVersion);
  }

  await db.runAsync(
    `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders})
     ON CONFLICT(id) DO UPDATE SET ${assignments.join(", ")}`,
    ...values,
  );
}

export const TEMP_BUDGET_CONFLICT_TOMBSTONE = "9999-12-31T23:59:59.999Z";

export async function restoreSuppressedBudgetIfFree(
  txn: DbExecutor,
  categoryId: string,
  period: string,
): Promise<void> {
  const existingLive = await txn.getFirstAsync<{ id: string }>(
    `SELECT id FROM budgets WHERE deleted_at IS NULL AND category_id = ? AND period = ? LIMIT 1`,
    categoryId,
    period,
  );
  if (existingLive) return;

  const suppressed = await txn.getFirstAsync<{ id: string }>(
    `SELECT id FROM budgets WHERE deleted_at = ? AND category_id = ? AND period = ? ORDER BY id ASC LIMIT 1`,
    TEMP_BUDGET_CONFLICT_TOMBSTONE,
    categoryId,
    period,
  );
  if (suppressed) {
    await txn.runAsync(`UPDATE budgets SET deleted_at = NULL WHERE id = ?`, suppressed.id);
  }
}
