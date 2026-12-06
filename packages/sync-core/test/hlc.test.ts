import { describe, expect, it, vi } from "vitest";
import {
  HybridLogicalClock,
  MAX_COUNTER,
  MAX_DRIFT_MS,
  compareHlc,
  formatHlc,
  parseHlc,
  tryReceiveRecordClocks,
  type DriftWarning,
} from "../src/hlc";
import type { SyncRecord } from "../src/types";

describe("HLC parse, format, and lexicographical ordering", () => {
  it("parses and formats HLC round-trip including nodeId containing hyphens", () => {
    const hlc = "001760000000000-000a-01950000-0000-7000-8000-000000000001";
    const parsed = parseHlc(hlc);
    expect(parsed).toEqual({
      wall: 1760000000000,
      counter: 10,
      nodeId: "01950000-0000-7000-8000-000000000001",
    });
    expect(formatHlc(parsed)).toBe(hlc);
  });

  it("rejects malformed HLC strings", () => {
    expect(() => parseHlc("not-an-hlc")).toThrow(/INVALID_HLC/);
    expect(() => parseHlc("123-0000-node")).toThrow(/INVALID_HLC/);
    expect(() => parseHlc("000000000000001-zzzz-node")).toThrow(/INVALID_HLC/);
    expect(() => parseHlc("000000000000001-0000-")).toThrow(/INVALID_HLC/);
  });

  it("compares HLC strings consistently with (wall, counter, nodeId)", () => {
    const olderWall = "001760000000000-ffff-zzz";
    const newerWall = "001760000000001-0000-aaa";
    const sameWallHighCounter = "001760000000001-0001-aaa";
    const sameWallCounterTieBreakB = "001760000000001-0001-bbb";

    expect(compareHlc(olderWall, newerWall)).toBe(-1);
    expect(compareHlc(newerWall, olderWall)).toBe(1);
    expect(compareHlc(newerWall, sameWallHighCounter)).toBe(-1);
    expect(compareHlc(sameWallHighCounter, sameWallCounterTieBreakB)).toBe(-1);
    expect(compareHlc(newerWall, newerWall)).toBe(0);
  });
});

describe("HybridLogicalClock", () => {
  it("generates monotonic ticks even when physical clock stalls or moves backward", () => {
    let nowMs = 1_760_000_000_000;
    const clock = new HybridLogicalClock("dev-1", () => nowMs);

    const t1 = clock.tick();
    expect(t1).toBe("001760000000000-0000-dev-1");

    // Physical clock stalls -> counter increments
    const t2 = clock.tick();
    expect(t2).toBe("001760000000000-0001-dev-1");

    // Physical clock jumps backward -> wall stays at max seen, counter increments
    nowMs = 1_759_999_000_000;
    const t3 = clock.tick();
    expect(t3).toBe("001760000000000-0002-dev-1");

    // Physical clock advances past wall -> resets counter to 0
    nowMs = 1_760_000_000_050;
    const t4 = clock.tick();
    expect(t4).toBe("001760000000050-0000-dev-1");

    expect(compareHlc(t1, t2)).toBe(-1);
    expect(compareHlc(t2, t3)).toBe(-1);
    expect(compareHlc(t3, t4)).toBe(-1);
  });

  it("restores saved HLC state and ignores null", () => {
    const clock = new HybridLogicalClock("dev-2", () => 1_760_000_000_000);
    clock.restore(null);
    expect(clock.snapshot()).toBe("000000000000000-0000-dev-2");

    clock.restore("001760000005000-0004-dev-2");
    expect(clock.tick()).toBe("001760000005000-0005-dev-2");
  });

  it("advances past remote HLC across equal-wall, remote-ahead, local-ahead, and phys-ahead cases", () => {
    let nowMs = 1_760_000_000_000;
    const clock = new HybridLogicalClock("local", () => nowMs);
    clock.restore("001760000000100-0002-local");

    // 1. maxWall === local === remote
    const r1 = clock.receive("001760000000100-0005-remote");
    expect(r1).toBe("001760000000100-0006-local");

    // 2. maxWall === remote
    const r2 = clock.receive("001760000000500-0003-remote");
    expect(r2).toBe("001760000000500-0004-local");

    // 3. maxWall === local (remote is behind)
    const r3 = clock.receive("001760000000200-00ff-remote");
    expect(r3).toBe("001760000000500-0005-local");

    // 4. maxWall === phys
    nowMs = 1_760_000_001_000;
    const r4 = clock.receive("001760000000600-0009-remote");
    expect(r4).toBe("001760000001000-0000-local");
  });

  it("throws HLC_DRIFT when remote wall exceeds now() by more than MAX_DRIFT_MS without mutating clock", () => {
    const nowMs = 1_760_000_000_000;
    const clock = new HybridLogicalClock("local", () => nowMs);
    clock.tick();
    const before = clock.snapshot();

    const exactLimit = formatHlc({
      wall: nowMs + MAX_DRIFT_MS,
      counter: 0,
      nodeId: "remote",
    });
    expect(() => clock.receive(exactLimit)).not.toThrow();

    const snapshotBeforeDrift = clock.snapshot();
    const tooFar = formatHlc({
      wall: nowMs + MAX_DRIFT_MS + 1,
      counter: 0,
      nodeId: "remote",
    });
    expect(before).not.toBe(snapshotBeforeDrift);
    expect(() => clock.receive(tooFar)).toThrow(/HLC_DRIFT/);
    expect(clock.snapshot()).toBe(snapshotBeforeDrift);
  });

  it("throws HLC_COUNTER_OVERFLOW if logical counter exceeds 16-bit hex range", () => {
    const nowMs = 1_760_000_000_000;
    const clock = new HybridLogicalClock("local", () => nowMs);
    clock.restore(formatHlc({ wall: nowMs, counter: MAX_COUNTER, nodeId: "local" }));
    expect(() => clock.tick()).toThrow(/HLC_COUNTER_OVERFLOW/);
  });
});

describe("tryReceiveRecordClocks (ADR-0008 pull drift skip)", () => {
  it("atomically skips a record whose field_clock drifts > 24h, logs warning, and keeps valid records moving", () => {
    const nowMs = 1_760_000_000_000;
    const clock = new HybridLogicalClock("dev-local", () => nowMs);
    const baseline = clock.tick();

    const driftedHlc = formatHlc({
      wall: nowMs + MAX_DRIFT_MS + 60_000,
      counter: 0,
      nodeId: "bad-clock-device",
    });
    const safeLaterHlc = formatHlc({
      wall: nowMs + 10_000,
      counter: 1,
      nodeId: "good-device",
    });

    const driftedRecord: Pick<SyncRecord, "id" | "field_clock"> = {
      id: "rec-drifted",
      field_clock: {
        // First field is valid and ahead of baseline; second field exceeds MAX_DRIFT_MS.
        // Atomicity guarantees the clock does NOT absorb safeLaterHlc from this skipped record.
        note: safeLaterHlc,
        amount_minor: driftedHlc,
      },
    };

    const validNextRecord: Pick<SyncRecord, "id" | "field_clock"> = {
      id: "rec-valid",
      field_clock: {
        note: safeLaterHlc,
      },
    };

    const warnings: DriftWarning[] = [];
    const onDrift = vi.fn((info: DriftWarning) => {
      warnings.push(info);
    });

    const acceptedDrifted = tryReceiveRecordClocks(clock, driftedRecord, onDrift);
    expect(acceptedDrifted).toBe(false);
    expect(onDrift).toHaveBeenCalledTimes(1);
    expect(warnings[0]).toMatchObject({
      recordId: "rec-drifted",
      field: "amount_minor",
      hlc: driftedHlc,
    });
    expect(clock.snapshot()).toBe(baseline);

    // Subsequent valid record in the same pull page is still applied cleanly
    const acceptedValid = tryReceiveRecordClocks(clock, validNextRecord, onDrift);
    expect(acceptedValid).toBe(true);
    expect(clock.snapshot()).toBe(
      formatHlc({ wall: nowMs + 10_000, counter: 2, nodeId: "dev-local" }),
    );
  });
});
