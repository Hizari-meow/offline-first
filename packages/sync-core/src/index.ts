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
  deleted_at: string | null;
  field_clock: Record<string, string>;
  created_at?: string;
  updated_at?: string;
  [field: string]: unknown;
}

export function isEntityName(value: string): value is EntityName {
  return Object.prototype.hasOwnProperty.call(MERGEABLE_FIELDS, value);
}
