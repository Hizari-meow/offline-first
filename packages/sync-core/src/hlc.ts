export type Hlc = string; // "<wall 15 digits>-<counter 4 hex>-<nodeId>"

const WALL_PAD = 15;
const COUNTER_PAD = 4;

export const MAX_COUNTER = 0xffff;
export const MAX_DRIFT_MS = 24 * 60 * 60 * 1000;
export const HLC_FORMAT_REGEX = /^\d{15}-[0-9a-f]{4}-.+$/;

export interface ParsedHlc {
  wall: number;
  counter: number;
  nodeId: string;
}

export interface DriftWarning {
  recordId: string;
  field: string;
  hlc: Hlc;
  error: Error;
}

export function parseHlc(s: Hlc): ParsedHlc {
  if (!HLC_FORMAT_REGEX.test(s)) {
    throw new Error(`INVALID_HLC: "${s}"`);
  }
  const firstDash = s.indexOf("-");
  const secondDash = s.indexOf("-", firstDash + 1);
  const wall = Number(s.slice(0, firstDash));
  const counter = parseInt(s.slice(firstDash + 1, secondDash), 16);
  const nodeId = s.slice(secondDash + 1);
  if (!Number.isSafeInteger(wall) || !Number.isInteger(counter) || counter > MAX_COUNTER) {
    throw new Error(`INVALID_HLC: "${s}"`);
  }
  return { wall, counter, nodeId };
}

export function formatHlc(p: ParsedHlc): Hlc {
  if (!Number.isSafeInteger(p.wall) || p.wall < 0) {
    throw new Error(`INVALID_HLC_WALL: ${p.wall}`);
  }
  if (!Number.isInteger(p.counter) || p.counter < 0 || p.counter > MAX_COUNTER) {
    throw new Error(`HLC_COUNTER_OVERFLOW: ${p.counter}`);
  }
  if (!p.nodeId) {
    throw new Error("INVALID_HLC_NODE_ID: nodeId must be non-empty");
  }
  return (
    String(p.wall).padStart(WALL_PAD, "0") +
    "-" +
    p.counter.toString(16).padStart(COUNTER_PAD, "0") +
    "-" +
    p.nodeId
  );
}

export function compareHlc(a: Hlc, b: Hlc): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class HybridLogicalClock {
  private wall = 0;
  private counter = 0;

  constructor(
    private readonly nodeId: string,
    private readonly now: () => number = Date.now,
  ) {
    if (!nodeId) {
      throw new Error("INVALID_HLC_NODE_ID: nodeId must be non-empty");
    }
  }

  restore(saved: Hlc | null): void {
    if (!saved) return;
    const p = parseHlc(saved);
    this.wall = p.wall;
    this.counter = p.counter;
  }

  tick(): Hlc {
    const phys = this.now();
    let nextWall = this.wall;
    let nextCounter: number;

    if (phys > this.wall) {
      nextWall = phys;
      nextCounter = 0;
    } else {
      nextCounter = this.counter + 1;
    }

    const formatted = formatHlc({ wall: nextWall, counter: nextCounter, nodeId: this.nodeId });
    this.wall = nextWall;
    this.counter = nextCounter;
    return formatted;
  }

  receive(remote: Hlc): Hlc {
    const r = parseHlc(remote);
    const phys = this.now();
    if (r.wall - phys > MAX_DRIFT_MS) {
      throw new Error(`HLC_DRIFT: remote timestamp "${remote}" exceeds local clock by >24h`);
    }

    const maxWall = Math.max(phys, this.wall, r.wall);
    let nextCounter: number;
    if (maxWall === this.wall && maxWall === r.wall) {
      nextCounter = Math.max(this.counter, r.counter) + 1;
    } else if (maxWall === this.wall) {
      nextCounter = this.counter + 1;
    } else if (maxWall === r.wall) {
      nextCounter = r.counter + 1;
    } else {
      nextCounter = 0;
    }

    const formatted = formatHlc({ wall: maxWall, counter: nextCounter, nodeId: this.nodeId });
    this.wall = maxWall;
    this.counter = nextCounter;
    return formatted;
  }

  clone(): HybridLogicalClock {
    const copy = new HybridLogicalClock(this.nodeId, this.now);
    copy.wall = this.wall;
    copy.counter = this.counter;
    return copy;
  }

  snapshot(): Hlc {
    return formatHlc({ wall: this.wall, counter: this.counter, nodeId: this.nodeId });
  }
}

/**
 * ADR-0008 (Proposed): Tiếp nhận toàn bộ HLC của một bản ghi pull về một cách nguyên tử.
 * Nếu có trường lệch >24h so với đồng hồ máy, giữ nguyên clock hiện tại, gọi onDrift để log và trả false
 * để applyPull bỏ qua riêng bản ghi đó thay vì làm kẹt cả trang pull.
 */
export function tryReceiveRecordClocks(
  clock: HybridLogicalClock,
  record: { id: string; field_clock: Record<string, Hlc> },
  onDrift?: (info: DriftWarning) => void,
): boolean {
  const staged = clock.clone();
  for (const [field, hlc] of Object.entries(record.field_clock)) {
    try {
      staged.receive(hlc);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      onDrift?.({ recordId: record.id, field, hlc, error });
      return false;
    }
  }
  clock.restore(staged.snapshot());
  return true;
}
