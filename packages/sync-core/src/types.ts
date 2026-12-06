import type { Hlc } from "./hlc";

export const SYNC_CORE_VERSION = "0.1.0";

export const MERGEABLE_FIELDS = {
  transaction: [
    "wallet_id",
    "to_wallet_id",
    "category_id",
    "type",
    "amount_minor",
    "occurred_at",
    "occurred_local_date",
    "note",
  ],
  wallet: ["name", "currency", "opening_balance_minor", "archived"],
  category: ["name", "type", "icon", "color", "parent_id"],
  budget: ["category_id", "period", "limit_minor"],
} as const;

export type EntityName = keyof typeof MERGEABLE_FIELDS;

export const ENTITY_NAMES = Object.keys(MERGEABLE_FIELDS) as EntityName[];

export interface SyncRecord {
  id: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  field_clock: Record<string, Hlc>;
  [field: string]: unknown;
}

export interface OutboxOp {
  opId: string;
  entity: EntityName;
  payload: SyncRecord;
}

export interface PushRequest {
  deviceId: string;
  ops: OutboxOp[];
}

export type PushResultItem =
  | { opId: string; status: "applied"; serverVersion: number }
  | { opId: string; status: "rejected"; reason: string };

export interface PushResponse {
  results: PushResultItem[];
}

export interface PulledChange {
  entity: EntityName;
  record: SyncRecord & { server_version: number };
}

export interface PullResponse {
  changes: PulledChange[];
  nextCursor: number;
  hasMore: boolean;
}

export function isEntityName(value: string): value is EntityName {
  return Object.prototype.hasOwnProperty.call(MERGEABLE_FIELDS, value);
}
