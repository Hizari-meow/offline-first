import type {
  EntityName,
  OutboxOp,
  PullResponse,
  PulledChange,
  PushRequest,
  PushResponse,
} from "sync-core";

export type SyncStatus =
  "idle" | "syncing" | "offline" | "paused_clock_drift" | "auth_required" | "error";

export interface FailedOutboxItem {
  opId: string;
  entity: EntityName;
  entityId: string;
  lastError: string;
  attempts: number;
  createdAt: number;
  summary: string;
}

export interface SyncStore {
  takePendingOps(limit: number): Promise<OutboxOp[]>;
  markApplied(opIds: string[]): Promise<void>;
  markFailed(opId: string, reason: string): Promise<void>;
  releaseSending(): Promise<void>;
  getCursor(): Promise<number>;
  isPushAllowed(): Promise<boolean>;
  applyPull(changes: PulledChange[], nextCursor: number): Promise<void>;
  listFailedOutboxItems(): Promise<FailedOutboxItem[]>;
  retryFailedOp(opId: string): Promise<string>;
  discardFailedOp(opId: string): Promise<void>;
}

export interface SyncApi {
  push(req: PushRequest): Promise<PushResponse>;
  pull(params: { since: number; limit: number }): Promise<PullResponse>;
}
