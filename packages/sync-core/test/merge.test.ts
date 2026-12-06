import { describe, expect, it } from "vitest";
import { mergeRecord } from "../src/merge";
import type { SyncRecord } from "../src/types";

function makeTx(overrides: Partial<SyncRecord> = {}): SyncRecord {
  return {
    id: "01950000-0000-7000-8000-000000000001",
    wallet_id: "01950000-0000-7000-8000-000000000010",
    to_wallet_id: null,
    category_id: "01950000-0000-7000-8000-000000000020",
    type: "expense",
    amount_minor: 50_000,
    occurred_at: "2026-12-01T08:00:00.000Z",
    occurred_local_date: "2026-12-01",
    note: "Phở bò",
    created_at: "2026-12-01T08:00:00.000Z",
    updated_at: "2026-12-01T08:00:00.000Z",
    deleted_at: null,
    field_clock: {
      wallet_id: "001764576000000-0000-a",
      to_wallet_id: "001764576000000-0000-a",
      category_id: "001764576000000-0000-a",
      type: "001764576000000-0000-a",
      amount_minor: "001764576000000-0000-a",
      occurred_at: "001764576000000-0000-a",
      occurred_local_date: "001764576000000-0000-a",
      note: "001764576000000-0000-a",
    },
    ...overrides,
  };
}

describe("mergeRecord unit behavior", () => {
  it("clones incoming record when local is null without sharing object references", () => {
    const incoming = makeTx();
    const merged = mergeRecord("transaction", null, incoming);

    expect(merged).toEqual(incoming);
    expect(merged).not.toBe(incoming);
    expect(merged.field_clock).not.toBe(incoming.field_clock);

    merged.note = "mutated";
    merged.field_clock.note = "changed";
    expect(incoming.note).toBe("Phở bò");
    expect(incoming.field_clock.note).toBe("001764576000000-0000-a");
  });

  it("merges independent field edits on two devices and keeps higher HLC on conflict", () => {
    const local = makeTx({
      note: "Cà phê muối",
      amount_minor: 45_000,
      updated_at: "2026-12-01T09:00:00.000Z",
      field_clock: {
        ...makeTx().field_clock,
        note: "001764579600000-0000-devA",
        amount_minor: "001764576500000-0000-devA",
      },
    });
    const incoming = makeTx({
      note: "Cũ hơn",
      amount_minor: 55_000,
      updated_at: "2026-12-01T09:30:00.000Z",
      field_clock: {
        ...makeTx().field_clock,
        note: "001764576100000-0000-devB",
        amount_minor: "001764581400000-0000-devB",
      },
    });

    const ab = mergeRecord("transaction", local, incoming);
    const ba = mergeRecord("transaction", incoming, local);

    expect(ab).toEqual(ba);
    expect(ab.note).toBe("Cà phê muối");
    expect(ab.amount_minor).toBe(55_000);
    expect(ab.field_clock.note).toBe("001764579600000-0000-devA");
    expect(ab.field_clock.amount_minor).toBe("001764581400000-0000-devB");
  });

  it("merges metadata commutatively: created_at=min, updated_at=max, deleted_at=delete-wins earliest", () => {
    const local = makeTx({
      created_at: "2026-12-01T08:05:00.000Z",
      updated_at: "2026-12-01T10:00:00.000Z",
      deleted_at: null,
    });
    const incoming = makeTx({
      created_at: "2026-12-01T08:00:00.000Z",
      updated_at: "2026-12-01T09:00:00.000Z",
      deleted_at: "2026-12-01T09:00:00.000Z",
    });

    const ab = mergeRecord("transaction", local, incoming);
    const ba = mergeRecord("transaction", incoming, local);
    expect(ab).toEqual(ba);
    expect(ab.created_at).toBe("2026-12-01T08:00:00.000Z");
    expect(ab.updated_at).toBe("2026-12-01T10:00:00.000Z");
    expect(ab.deleted_at).toBe("2026-12-01T09:00:00.000Z");

    // Both deleted: keep earliest tombstone timestamp
    const bothDeletedA = makeTx({ deleted_at: "2026-12-02T01:00:00.000Z" });
    const bothDeletedB = makeTx({ deleted_at: "2026-12-01T23:00:00.000Z" });
    expect(mergeRecord("transaction", bothDeletedA, bothDeletedB).deleted_at).toBe(
      "2026-12-01T23:00:00.000Z",
    );
    expect(mergeRecord("transaction", bothDeletedB, bothDeletedA).deleted_at).toBe(
      "2026-12-01T23:00:00.000Z",
    );
  });

  it("does not mutate input objects when merging", () => {
    const local = makeTx({ note: "A" });
    const incoming = makeTx({
      note: "B",
      created_at: "2026-11-30T00:00:00.000Z",
      updated_at: "2026-12-05T00:00:00.000Z",
      field_clock: {
        ...makeTx().field_clock,
        note: "001764999999999-0000-devB",
      },
    });
    const localSnapshot = structuredClone(local);
    const incomingSnapshot = structuredClone(incoming);

    mergeRecord("transaction", local, incoming);

    expect(local).toEqual(localSnapshot);
    expect(incoming).toEqual(incomingSnapshot);
  });

  it("supports wallet, category, and budget fields accurately", () => {
    const wA: SyncRecord = {
      id: "01950000-0000-7000-8000-000000000100",
      name: "Tiền mặt",
      currency: "VND",
      opening_balance_minor: 100_000,
      archived: false,
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-01T01:00:00.000Z",
      deleted_at: null,
      field_clock: {
        name: "001764576000000-0000-a",
        currency: "001764576000000-0000-a",
        opening_balance_minor: "001764579999999-0000-a",
        archived: "001764576000000-0000-a",
      },
    };
    const wB: SyncRecord = {
      ...wA,
      name: "Ví tiền mặt",
      archived: true,
      opening_balance_minor: 200_000,
      updated_at: "2026-12-01T02:00:00.000Z",
      field_clock: {
        ...wA.field_clock,
        name: "001764578000000-0000-b",
        archived: "001764578000000-0000-b",
        opening_balance_minor: "001764577000000-0000-b",
      },
    };

    const merged = mergeRecord("wallet", wA, wB);
    expect(merged.name).toBe("Ví tiền mặt");
    expect(merged.archived).toBe(true);
    expect(merged.opening_balance_minor).toBe(100_000);
    expect(merged.updated_at).toBe("2026-12-01T02:00:00.000Z");
  });
});
