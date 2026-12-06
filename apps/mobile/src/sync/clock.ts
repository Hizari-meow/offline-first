export interface ClockPort {
  tick(): string;
  restore(saved: string | null): void;
  snapshot(): string;
}

const WALL_PAD = 15;
const COUNTER_PAD = 4;

function formatClock(wall: number, counter: number, nodeId: string): string {
  return `${String(wall).padStart(WALL_PAD, "0")}-${counter.toString(16).padStart(COUNTER_PAD, "0")}-${nodeId}`;
}

export function createClock(nodeId: string, now: () => number = Date.now): ClockPort {
  let wall = 0;
  let counter = 0;

  return {
    restore(saved: string | null): void {
      if (!saved) return;
      const [w, c] = saved.split("-");
      const parsedWall = Number(w);
      const parsedCounter = parseInt(c ?? "0", 16);
      if (Number.isFinite(parsedWall) && Number.isFinite(parsedCounter)) {
        wall = parsedWall;
        counter = parsedCounter;
      }
    },
    tick(): string {
      const phys = now();
      if (phys > wall) {
        wall = phys;
        counter = 0;
      } else {
        counter += 1;
      }
      return formatClock(wall, counter, nodeId);
    },
    snapshot(): string {
      return formatClock(wall, counter, nodeId);
    },
  };
}
