import { SessionExpiredError } from "../auth/session";
import { RetryableError } from "./httpApi";
import type { SyncApi, SyncStatus, SyncStore } from "./types";

export type { SyncStatus };

export function backoffDelay(attempt: number, baseMs = 1000, maxMs = 5 * 60_000): number {
  const ceiling = Math.min(maxMs, baseMs * 2 ** Math.min(attempt, 10));
  return Math.random() * ceiling;
}

export interface SyncEngineDeps {
  api: SyncApi;
  store: SyncStore;
  deviceId: string;
  isOnline: () => Promise<boolean>;
  onStatus?: (status: SyncStatus) => void;
  pushBatchSize?: number;
  pullPageSize?: number;
}

export class SyncEngine {
  private runningPromise: Promise<void> | null = null;
  private rerun = false;
  private failures = 0;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private debounceTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly deps: SyncEngineDeps) {}

  async init(): Promise<void> {
    await this.deps.store.releaseSending();
  }

  requestSyncDebounced(ms = 1500): void {
    clearTimeout(this.debounceTimer);
    this.debounceTimer = setTimeout(() => {
      this.requestSync();
    }, ms);
  }

  requestSync(): void {
    void this.syncNow().catch(() => {
      // Lỗi đã được xử lý và báo qua onStatus trong executeLoop()
    });
  }

  async syncNow(): Promise<void> {
    if (this.runningPromise) {
      this.rerun = true;
      await this.runningPromise;
      return;
    }

    do {
      this.rerun = false;
      this.runningPromise = this.executeLoop().finally(() => {
        this.runningPromise = null;
      });
      await this.runningPromise;
    } while (this.rerun);
  }

  dispose(): void {
    clearTimeout(this.retryTimer);
    clearTimeout(this.debounceTimer);
  }

  private async executeLoop(): Promise<void> {
    clearTimeout(this.retryTimer);
    try {
      let pushPausedByDrift = false;
      do {
        this.rerun = false;
        if (!(await this.deps.isOnline())) {
          this.deps.onStatus?.("offline");
          return;
        }
        this.deps.onStatus?.("syncing");

        // ADR-0008: nếu đang lệch đồng hồ >24h thì tạm dừng push (giữ outbox) và vẫn pull
        const pushAllowed = await this.deps.store.isPushAllowed();
        pushPausedByDrift = !pushAllowed;
        if (pushAllowed) {
          await this.pushAll();
        }
        await this.pullAll();

        // Kiểm tra lại sau pull (nếu đồng hồ mới được phát hiện lệch trong pullAll)
        pushPausedByDrift = !(await this.deps.store.isPushAllowed());
        this.failures = 0;
      } while (this.rerun);

      this.deps.onStatus?.(pushPausedByDrift ? "paused_clock_drift" : "idle");
    } catch (err) {
      this.failures += 1;
      await this.deps.store.releaseSending();
      if (err instanceof SessionExpiredError) {
        // ADR-0012: Hết phiên / reuse detection -> giữ nguyên SQLite & outbox, chuyển sang "cần đăng nhập".
        this.deps.onStatus?.("auth_required");
      } else if (err instanceof RetryableError) {
        this.deps.onStatus?.("offline");
        this.retryTimer = setTimeout(() => {
          this.requestSync();
        }, backoffDelay(this.failures));
      } else {
        this.deps.onStatus?.("error");
        console.error("[sync] fatal", err);
      }
      throw err;
    }
  }

  private async pushAll(): Promise<void> {
    const size = this.deps.pushBatchSize ?? 100;
    for (;;) {
      const ops = await this.deps.store.takePendingOps(size);
      if (ops.length === 0) return;

      const res = await this.deps.api.push({
        deviceId: this.deps.deviceId,
        ops,
      });

      const applied: string[] = [];
      for (const item of res.results) {
        if (item.status === "applied") {
          applied.push(item.opId);
        } else {
          await this.deps.store.markFailed(item.opId, item.reason);
        }
      }
      await this.deps.store.markApplied(applied);
      await this.deps.store.releaseSending();
    }
  }

  private async pullAll(): Promise<void> {
    const limit = this.deps.pullPageSize ?? 500;
    for (;;) {
      const since = await this.deps.store.getCursor();
      const page = await this.deps.api.pull({ since, limit });
      await this.deps.store.applyPull(page.changes, page.nextCursor);
      if (!page.hasMore) return;
    }
  }
}
