import { getDb, getSecureStore } from "../db/client";
import { migrate } from "../db/migrations";
import { seedDefaults } from "../db/seed";
import type { DbClient } from "../db/types";
import { createClock, type ClockPort } from "./clock";
import { initDeviceId } from "./device";

export interface SyncRuntime {
  db: DbClient;
  clock: ClockPort;
  deviceId: string;
}

let activeRuntime: SyncRuntime | null = null;
let bootPromise: Promise<SyncRuntime> | null = null;

export async function bootstrapLocalApp(): Promise<SyncRuntime> {
  if (activeRuntime) return activeRuntime;
  if (bootPromise) return bootPromise;

  bootPromise = (async () => {
    const db = getDb();
    await migrate(db);
    const deviceId = await initDeviceId(db, getSecureStore());
    const clock = createClock(deviceId);
    const savedHlc = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM sync_state WHERE key = 'hlc'",
    );
    clock.restore(savedHlc?.value ?? null);
    await seedDefaults(db);

    activeRuntime = { db, clock, deviceId };
    return activeRuntime;
  })().finally(() => {
    bootPromise = null;
  });

  return bootPromise;
}

export function getRuntime(): SyncRuntime {
  if (!activeRuntime) {
    throw new Error("Cơ sở dữ liệu chưa được khởi tạo. Hãy gọi bootstrapLocalApp() trước.");
  }
  return activeRuntime;
}
