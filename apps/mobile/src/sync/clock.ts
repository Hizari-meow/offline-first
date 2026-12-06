import { HybridLogicalClock } from "sync-core";

export interface ClockPort {
  tick(): string;
  restore(saved: string | null): void;
  snapshot(): string;
}

export function createClock(nodeId: string, now: () => number = Date.now): HybridLogicalClock {
  return new HybridLogicalClock(nodeId, now);
}
