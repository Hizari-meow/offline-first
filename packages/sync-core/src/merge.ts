import { compareHlc } from "./hlc";
import { MERGEABLE_FIELDS, type EntityName, type SyncRecord } from "./types";

function pickMinIso(a: string, b: string): string {
  return a <= b ? a : b;
}

function pickMaxIso(a: string, b: string): string {
  return a >= b ? a : b;
}

function pickDeletedAt(a: string | null, b: string | null): string | null {
  if (a && b) return a < b ? a : b;
  return a ?? b ?? null;
}

function cloneRecord(r: SyncRecord): SyncRecord {
  return { ...r, field_clock: { ...r.field_clock } };
}

/**
 * Field-level Last-Write-Wins merge across all entity fields and record metadata.
 * Preserves commutativity, associativity, and idempotence on full SyncRecord objects.
 */
export function mergeRecord(
  entity: EntityName,
  local: SyncRecord | null,
  incoming: SyncRecord,
): SyncRecord {
  if (!local) return cloneRecord(incoming);

  const merged = cloneRecord(local);

  for (const field of MERGEABLE_FIELDS[entity]) {
    const localClock = local.field_clock[field];
    const incomingClock = incoming.field_clock[field];
    if (!incomingClock) continue;
    if (!localClock || compareHlc(incomingClock, localClock) > 0) {
      merged[field] = incoming[field];
      merged.field_clock[field] = incomingClock;
    }
  }

  merged.created_at = pickMinIso(local.created_at, incoming.created_at);
  merged.updated_at = pickMaxIso(local.updated_at, incoming.updated_at);
  merged.deleted_at = pickDeletedAt(local.deleted_at, incoming.deleted_at);
  return merged;
}
