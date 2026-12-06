import { MAX_DRIFT_MS, parseHlc } from "./hlc";
import type { SyncRecord } from "./types";

/**
 * Rejects any record containing an HLC timestamp further than +24h ahead of serverNow.
 */
export function assertClocksSane(
  rec: Pick<SyncRecord, "field_clock">,
  serverNow: number = Date.now(),
): void {
  for (const [field, hlc] of Object.entries(rec.field_clock)) {
    if (parseHlc(hlc).wall - serverNow > MAX_DRIFT_MS) {
      throw new Error(`CLOCK_TOO_FAR_AHEAD:${field}`);
    }
  }
}
