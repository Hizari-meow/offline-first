import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mergeRecord } from "../src/merge";
import { ENTITY_NAMES, MERGEABLE_FIELDS, type EntityName, type SyncRecord } from "../src/types";

const hlcArb = fc
  .tuple(
    fc.integer({ min: 1_700_000_000_000, max: 1_760_000_005_000 }),
    fc.integer({ min: 0, max: 4 }),
    fc.constantFrom("dev-a", "dev-b", "dev-c"),
  )
  .map(([w, c, n]) => `${String(w).padStart(15, "0")}-${c.toString(16).padStart(4, "0")}-${n}`);

const isoArb = fc.constantFrom(
  "2026-11-30T23:59:59.000Z",
  "2026-12-01T08:00:00.000Z",
  "2026-12-01T15:30:00.000Z",
  "2026-12-05T12:00:00.000Z",
);

const idArb = fc.constant("01950000-0000-7000-8000-000000000999");

function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Derives field value deterministically from (entity, field, hlc) so equal HLCs always match. */
function valueForHlc(entity: EntityName, field: string, hlc: string): unknown {
  const n = hashString(`${entity}:${field}:${hlc}`);
  if (field === "wallet_id" || field === "category_id") {
    return `01950000-0000-7000-8000-${String(n % 1000).padStart(12, "0")}`;
  }
  if (field === "to_wallet_id" || field === "parent_id") {
    return n % 2 === 0 ? null : `01950000-0000-7000-9000-${String(n % 1000).padStart(12, "0")}`;
  }
  if (field === "type") {
    if (entity === "transaction") return (["income", "expense", "transfer"] as const)[n % 3];
    return n % 2 === 0 ? "expense" : "income";
  }
  if (field === "amount_minor" || field === "limit_minor") {
    return (n % 500_000) + 1;
  }
  if (field === "opening_balance_minor") {
    return (n % 1_000_000) - 200_000;
  }
  if (field === "archived") {
    return n % 2 === 0;
  }
  if (field === "occurred_at") {
    const day = String((n % 28) + 1).padStart(2, "0");
    return `2026-12-${day}T10:00:00.000Z`;
  }
  if (field === "occurred_local_date") {
    const day = String((n % 28) + 1).padStart(2, "0");
    return `2026-12-${day}`;
  }
  if (field === "period") {
    const month = String((n % 12) + 1).padStart(2, "0");
    return `2026-${month}`;
  }
  if (field === "currency") {
    return (["VND", "USD", "EUR"] as const)[n % 3];
  }
  if (field === "note" || field === "icon" || field === "color") {
    return n % 3 === 0 ? null : `${field}-${n % 99}`;
  }
  return `${field}-${n % 999}`;
}

function fullRecordArb(entity: EntityName): fc.Arbitrary<SyncRecord> {
  const fields = MERGEABLE_FIELDS[entity];
  const clockEntries = Object.fromEntries(
    fields.map((f) => [f, fc.option(hlcArb, { nil: undefined })]),
  ) as Record<string, fc.Arbitrary<string | undefined>>;

  return fc
    .record({
      id: idArb,
      created_at: isoArb,
      updated_at: isoArb,
      deleted_at: fc.option(isoArb, { nil: null }),
      clocks: fc.record(clockEntries),
    })
    .map(({ id, created_at, updated_at, deleted_at, clocks }) => {
      const field_clock: Record<string, string> = {};
      const record: SyncRecord = {
        id,
        created_at,
        updated_at,
        deleted_at,
        field_clock,
      };
      for (const f of fields) {
        const clk = clocks[f];
        if (clk !== undefined) {
          field_clock[f] = clk;
          record[f] = valueForHlc(entity, f, clk);
        } else {
          record[f] = null;
        }
      }
      return record;
    });
}

describe("mergeRecord algebraic laws on full records with metadata", () => {
  for (const entity of ENTITY_NAMES) {
    const arb = fullRecordArb(entity);

    it(`${entity}: satisfies commutativity merge(a, b) === merge(b, a)`, () => {
      fc.assert(
        fc.property(arb, arb, (a, b) => {
          expect(mergeRecord(entity, a, b)).toEqual(mergeRecord(entity, b, a));
        }),
        { numRuns: 300 },
      );
    });

    it(`${entity}: satisfies idempotence merge(a, a) === a`, () => {
      fc.assert(
        fc.property(arb, (a) => {
          expect(mergeRecord(entity, a, a)).toEqual(a);
        }),
        { numRuns: 300 },
      );
    });

    it(`${entity}: satisfies associativity merge(merge(a, b), c) === merge(a, merge(b, c))`, () => {
      fc.assert(
        fc.property(arb, arb, arb, (a, b, c) => {
          const left = mergeRecord(entity, mergeRecord(entity, a, b), c);
          const right = mergeRecord(entity, a, mergeRecord(entity, b, c));
          expect(left).toEqual(right);
        }),
        { numRuns: 300 },
      );
    });

    it(`${entity}: treats null as identity element merge(null, a) === a`, () => {
      fc.assert(
        fc.property(arb, (a) => {
          expect(mergeRecord(entity, null, a)).toEqual(a);
        }),
        { numRuns: 100 },
      );
    });
  }
});
